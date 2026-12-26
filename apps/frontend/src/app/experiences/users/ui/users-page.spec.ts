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
  const getAll = vi.fn();
  const showError = vi.fn();
  let seats = { plan: 'movement', seatLimit: 10, seatsUsed: 5 };

  const cell = (id: string): HTMLTableRowElement => {
    const rows: HTMLTableRowElement[] = Array.from(fixture.nativeElement.querySelectorAll('tbody tr'));
    const row = rows.find((r) => r.textContent?.includes(`${id}@example.com`));
    if (!row) throw new Error(`No row for ${id}`);
    return row;
  };
  const select = (id: string, name: string): HTMLSelectElement | null =>
    cell(id).querySelector(`select[aria-label^="${name}"]`);

  beforeEach(async () => {
    update.mockReset().mockResolvedValue({});
    const waiting = { role: 'viewer', verified: false, previous_email: 'before@example.com' };
    const rows = [
      person('ada', { role: 'admin' }),
      person('election', { role: 'user', campaign_id: '7' }),
      person('invited', { role: 'user', verified: false }),
      person('owner', { ...waiting, previous_role: 'owner' }),
      person('member', { ...waiting, previous_role: 'user' }),
      person('gone', { role: 'user', deactivated_at: '2026-07-01T12:00:00Z' }),
    ];
    getAll.mockReset().mockResolvedValue({ rows, count: rows.length });
    showError.mockReset();
    seats = { plan: 'movement', seatLimit: 10, seatsUsed: 5 };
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
            getAll,
            getSeatUsage: () => Promise.resolve(seats),
            refreshCount: () => 0,
            update,
          },
        },
        {
          provide: AuthService,
          useValue: { getUser: () => ({ id: 'ada', role: 'admin' }), getUserSignal: () => signal(null) },
        },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError } },
        { provide: UserService, useValue: { resolveAvatarUrl: () => null } },
        {
          provide: CampaignContextService,
          useValue: { campaigns: () => campaigns, ensureLoaded: () => Promise.resolve() },
        },
      ],
    });
    fixture = TestBed.createComponent(UsersPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      cell('ada');
    });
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

  const button = (scope: HTMLElement, name: string): HTMLButtonElement => {
    const found = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
    if (!found) throw new Error(`No button "${name}"`);
    return found;
  };

  it('offers a password reset only to users it can be sent to, and says why not to the others', () => {
    expect(button(cell('election'), 'Send password reset').disabled).toBe(false);

    const refused = [
      ['owner', 'Only an owner can send an owner a password reset'],
      ['gone', 'Reactivate this user before you send a password reset'],
      ['invited', 'Resend the invite instead'],
    ] as const;
    for (const [id, reason] of refused) {
      expect(button(cell(id), 'Send password reset').disabled).toBe(true);
      expect(cell(id).textContent).toContain(reason);
    }
  });

  it('says why nobody can be invited when every seat is taken', async () => {
    seats = { plan: 'movement', seatLimit: 5, seatsUsed: 5 };
    fixture = TestBed.createComponent(UsersPageComponent);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(button(fixture.nativeElement, 'Invite user').disabled).toBe(true);
    });
    expect(fixture.nativeElement.textContent).toContain('All 5 seats on the Movement plan are in use.');
  });

  it('says when the users could not be loaded, and loads them on Try again', async () => {
    getAll.mockRejectedValueOnce(new Error('offline'));
    fixture = TestBed.createComponent(UsersPageComponent);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('We couldn’t load the users.');
    });
    expect(showError).not.toHaveBeenCalled();

    button(fixture.nativeElement, 'Try again').click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      cell('ada');
    });
  });
});
