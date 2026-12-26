import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { UserService } from '../../../services/user.service';
import { UserAdminService } from '../services/useradmin-service';
import { UsersPageComponent } from './users-page';

const person = (id: string, more: Record<string, unknown>) => ({
  id,
  email: `${id}@example.com`,
  first_name: id,
  last_name: '',
  verified: true,
  campaign_id: null,
  created_at: '2026-06-25T12:00:00Z',
  ...more,
});

describe('UsersPageComponent', () => {
  let fixture: ComponentFixture<UsersPageComponent>;
  const update = vi.fn();
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  let seatsUsed: number;

  const cell = (id: string): HTMLTableRowElement => {
    const rows: HTMLTableRowElement[] = Array.from(fixture.nativeElement.querySelectorAll('tbody tr'));
    const row = rows.find((r) => r.textContent?.includes(`${id}@example.com`));
    if (!row) throw new Error(`No row for ${id}`);
    return row;
  };
  const select = (id: string, name: string): HTMLSelectElement | null =>
    cell(id).querySelector(`select[aria-label^="${name}"]`);

  const openPage = async (): Promise<void> => {
    fixture = TestBed.createComponent(UsersPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      cell('ada');
    });
  };
  const choose = async (menu: HTMLSelectElement | null, value: string): Promise<void> => {
    if (!menu) throw new Error('no menu');
    menu.value = value;
    menu.dispatchEvent(new Event('change'));
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };

  beforeEach(async () => {
    update.mockReset().mockResolvedValue({});
    vi.clearAllMocks();
    seatsUsed = 5;
    const waiting = { role: 'viewer', verified: false, previous_email: 'before@example.com' };
    const rows = [
      person('ada', { role: 'admin' }),
      person('election', { role: 'user', campaign_id: '7' }),
      person('invited', { role: 'user', verified: false }),
      person('owner', { ...waiting, previous_role: 'owner' }),
      person('member', { ...waiting, previous_role: 'user' }),
    ];
    const campaigns = [
      { id: '1', name: 'Office', kind: 'office', status: 'active' },
      { id: '7', name: 'Election', kind: 'election', status: 'active' },
    ];
    TestBed.configureTestingModule({
      imports: [UsersPageComponent],
      providers: [
        provideRouter([]),
        {
          provide: UserAdminService,
          useValue: {
            getAll: () => Promise.resolve({ rows, count: rows.length }),
            getSeatUsage: () => Promise.resolve({ plan: 'movement', seatLimit: 10, seatsUsed }),
            refreshCount: () => 0,
            update,
          },
        },
        {
          provide: AuthService,
          useValue: { getUser: () => ({ id: 'ada', role: 'admin' }), getUserSignal: () => signal(null) },
        },
        { provide: AlertService, useValue: alerts },
        { provide: UserService, useValue: { resolveAvatarUrl: () => null } },
        {
          provide: CampaignContextService,
          useValue: { campaigns: () => campaigns, ensureLoaded: () => Promise.resolve() },
        },
      ],
    });
    await openPage();
  });

  // G1-3
  it('shows the campaign each editor works in, and can move them back to the office', async () => {
    const campaign = select('election', 'Campaign');
    if (!campaign) throw new Error('No campaign menu');
    expect(campaign.selectedOptions[0]?.textContent?.trim()).toBe('Election');

    campaign.value = '';
    campaign.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith('election', { campaign_id: null }));
  });

  // G1-1, G1-4
  it('shows somebody who confirms a new email address with their real role, not as invited', () => {
    expect(cell('invited').textContent).toContain('Invited');
    for (const id of ['owner', 'member']) {
      expect(cell(id).textContent).toContain('Confirming new email');
      expect(cell(id).textContent).not.toContain('Invite sent');
    }
    expect(cell('member').querySelector('select')?.value).toBe('user');
    expect(cell('owner').querySelector('select')?.disabled).toBe(true);
    expect(cell('owner').querySelector('select')?.textContent?.trim()).toBe('Owner');
    expect(fixture.nativeElement.textContent).toContain('4 active, 1 invited');
  });

  describe('changing a role in the list', () => {
    it('stores it once for that user, and shows it', async () => {
      await choose(select('election', 'Role'), 'viewer');
      expect(update.mock.calls).toEqual([['election', { role: 'viewer' }]]);
      expect(select('election', 'Role')?.value).toBe('viewer');
      expect(select('invited', 'Role')?.value).toBe('user');
      expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['Role', 'viewer', 'user'],
      ['Campaign', '', '7'],
    ])('shows the old %s again when the change is refused', async (menu, wanted, old) => {
      update.mockRejectedValue(new Error('offline'));
      await choose(select('election', menu), wanted);
      expect(select('election', menu)?.value).toBe(old);
      expect(alerts.showError).toHaveBeenCalledTimes(1);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
    });

    it('is not offered for your own account', () => {
      expect(select('ada', 'Role')?.disabled).toBe(true);
      expect(select('election', 'Role')?.disabled).toBe(false);
    });
  });

  it.each([
    [9, false],
    [10, true],
  ])('with %i of 10 seats taken, inviting is closed: %s', async (taken, closed) => {
    seatsUsed = taken;
    await openPage();
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    expect(buttons.find((b) => b.textContent?.includes('Invite user'))?.disabled).toBe(closed);
  });
});
