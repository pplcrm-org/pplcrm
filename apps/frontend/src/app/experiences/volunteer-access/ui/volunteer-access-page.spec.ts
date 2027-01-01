import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';

import type { CompanionVolunteerRow } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';

import { JoinCodesService } from '../services/join-codes-service';
import { VolunteerAccessService } from '../services/volunteer-access-service';
import { VolunteerAccessPage } from './volunteer-access-page';

function approvedRow(canRoam: boolean | null): CompanionVolunteerRow {
  return {
    id: 'v1',
    person_id: 'p1',
    first_name: 'Ada',
    last_name: 'Byron',
    email: 'ada@example.com',
    mobile: null,
    status: 'approved',
    verify_channel: 'email',
    verified_at: new Date('2026-07-29T12:00:00Z').toISOString(),
    approved_at: new Date('2026-07-29T12:05:00Z').toISOString(),
    can_roam: canRoam,
    approved_by_name: 'Sam Organizer',
    created_at: new Date('2026-07-29T11:00:00Z').toISOString(),
  };
}

/** Shared with the service: goes up when a toast asks the open page to read its list again. */
const reloadRequests = signal(0);

describe('VolunteerAccessPage — turf access select', () => {
  let fixture: ComponentFixture<VolunteerAccessPage>;
  const setRoam = vi.fn().mockResolvedValue(undefined);
  const approve = vi.fn();
  const revoke = vi.fn();
  const getAll = vi.fn();
  const confirm = vi.fn();
  const alerts = { showError: vi.fn(), showSuccess: vi.fn() };

  async function render(canRoam: boolean | null, others: CompanionVolunteerRow[] = []): Promise<HTMLSelectElement> {
    getAll.mockResolvedValue([approvedRow(canRoam), ...others]);
    await TestBed.configureTestingModule({
      imports: [VolunteerAccessPage],
      providers: [
        // The volunteer names now link to /people/:id, so the template needs a router.
        provideRouter([]),
        {
          provide: VolunteerAccessService,
          useValue: { reloadRequests, getAll, setRoam, approve, revoke },
        },
        { provide: JoinCodesService, useValue: { getForCampaign: vi.fn().mockResolvedValue([]) } },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(VolunteerAccessPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const select: HTMLSelectElement | null = fixture.nativeElement.querySelector('select');
    if (!select) throw new Error('expected the turf access select to render');
    return select;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.resetTestingModule();
  });

  /**
   * The regression this file exists for: the stored override has to be the option the
   * organizer actually sees on a fresh load. A `[value]` binding on the <select> looks
   * right and silently isn't — it runs before @for has created any option, so the
   * browser falls back to the first one and every volunteer reads as "Workspace default".
   */
  it('shows the stored override on first render, not the first option', async () => {
    expect((await render(true)).value).toBe('roam');
    TestBed.resetTestingModule();
    expect((await render(false)).value).toBe('assigned');
    TestBed.resetTestingModule();
    expect((await render(null)).value).toBe('default');
  });

  it('sends null for the workspace default and a boolean for an explicit choice', async () => {
    const select = await render(null);
    select.value = 'assigned';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(setRoam).toHaveBeenCalledWith('v1', false);
  });

  it('reads its list again when a toast about a waiting volunteer asks for it, and not before', async () => {
    await render(null);
    expect(getAll).toHaveBeenCalledTimes(1);
    reloadRequests.update((n) => n + 1);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(getAll).toHaveBeenCalledTimes(2);
  });

  // UX-39
  it('finds a volunteer by status or name, sorts by a clicked heading, and names a filter with no match', async () => {
    await render(null, [
      { ...approvedRow(null), id: 'v2', first_name: 'Zed', last_name: 'Amos', status: 'verified', verified_at: null },
      { ...approvedRow(null), id: 'v3', first_name: 'Al', last_name: 'Baker', verified_at: '2026-08-02T12:00:00.000Z' },
    ]);
    const page = fixture.nativeElement as HTMLElement;
    const names = () => [...page.querySelectorAll('tbody td:first-child a')].map((link) => link.textContent?.trim());
    const type = (text: string) => {
      const box = page.querySelector<HTMLInputElement>('input[aria-label="Filter volunteers"]')!;
      box.value = text;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };

    const verified = [...page.querySelectorAll('th button')].find((b) => b.textContent?.trim() === 'Verified');
    verified?.dispatchEvent(new Event('click'));
    verified?.dispatchEvent(new Event('click'));
    fixture.detectChanges();
    expect(names()).toEqual(['Al Baker', 'Ada Byron', 'Zed Amos']);

    type('awaiting');
    expect(names()).toEqual(['Zed Amos']);
    type('byron');
    expect(names()).toEqual(['Ada Byron']);
    type('nobody');
    expect(page.textContent).toContain('No volunteers match “nobody”');
  });

  it('shows the stored turf access again when a change is refused', async () => {
    const select = await render(true);
    setRoam.mockRejectedValue(new Error('offline'));
    select.value = 'assigned';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(alerts.showError).toHaveBeenCalledTimes(1));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(select.value).toBe('roam');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });

  describe('who may see the turfs', () => {
    const waiting: CompanionVolunteerRow = { ...approvedRow(null), id: 'v2', first_name: 'Zed', status: 'verified' };
    const revoked: CompanionVolunteerRow = { ...approvedRow(null), id: 'v3', first_name: 'Al', status: 'revoked' };

    const press = async (name: string, label: string): Promise<void> => {
      const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')];
      const row = rows.find((r) => r.textContent?.includes(name));
      const button = [...(row?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label);
      if (!button) throw new Error(`no button "${label}" for ${name}`);
      button.click();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };

    beforeEach(async () => {
      await render(null, [waiting, revoked]);
      getAll.mockClear();
    });

    it.each([
      ['Zed', 'Approve', 'v2'],
      ['Al', 'Approve again', 'v3'],
    ])('lets %s in with "%s", and reads the list again', async (name, label, id) => {
      await press(name, label);
      expect(approve.mock.calls).toEqual([[id]]);
      expect(revoke).not.toHaveBeenCalled();
      expect(getAll).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['Zed', 'Decline', 'v2'],
      ['Ada', 'Revoke', 'v1'],
    ])('keeps %s out with "%s" after a question that names them', async (name, label, id) => {
      confirm.mockResolvedValueOnce(false);
      await press(name, label);
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining(name) }));
      expect(revoke, 'the question was refused').not.toHaveBeenCalled();
      confirm.mockResolvedValueOnce(true);
      await press(name, label);
      expect(revoke.mock.calls).toEqual([[id]]);
      expect(approve).not.toHaveBeenCalled();
      expect(getAll).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['Zed', 'Approve'],
      ['Zed', 'Decline'],
      ['Ada', 'Revoke'],
    ])('claims nothing about %s when "%s" is refused', async (name, label) => {
      confirm.mockResolvedValue(true);
      approve.mockRejectedValue(new Error('offline'));
      revoke.mockRejectedValue(new Error('offline'));
      await press(name, label);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledTimes(1);
    });
  });
});

describe('VolunteerAccessPage when the volunteers cannot be loaded', () => {
  it('says so instead of an empty table, and loads them on Try again', async () => {
    TestBed.resetTestingModule();
    const getAll = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([approvedRow(null)]);
    const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    TestBed.configureTestingModule({
      imports: [VolunteerAccessPage],
      providers: [
        provideRouter([]),
        { provide: VolunteerAccessService, useValue: { reloadRequests, getAll } },
        { provide: JoinCodesService, useValue: { getForCampaign: vi.fn().mockResolvedValue([]) } },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(VolunteerAccessPage);
    const page = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.textContent).toContain('We couldn’t load the volunteers.');
    expect(page.textContent).not.toContain('No volunteers yet');
    expect(alerts.showError).not.toHaveBeenCalled();

    [...page.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Try again')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.textContent).toContain('Ada Byron');
  });
});
