import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { UserService } from '../../../services/user.service';
import { UserAdminService } from '../services/useradmin-service';
import { UsersPageComponent } from './users-page';

const USER = {
  id: '2',
  email: 'bee@example.com',
  first_name: 'Bee',
  last_name: 'Person',
  role: 'user',
  verified: true,
};
const OWNER = { id: '1', role: 'owner' };

describe('UsersPageComponent, password reset', () => {
  let fixture: ComponentFixture<UsersPageComponent>;
  const reset = vi.fn();
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };

  const resetButton = (): HTMLButtonElement => {
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    const found = buttons.find((b) => b.textContent?.includes('Send password reset'));
    if (!found) throw new Error('no password reset button');
    return found;
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    // The test browser has no popovers; the row menu closes itself after a click.
    HTMLElement.prototype.hidePopover = vi.fn();
    TestBed.configureTestingModule({
      imports: [UsersPageComponent],
      providers: [
        provideRouter([]),
        {
          provide: UserAdminService,
          useValue: {
            refreshCount: signal(0),
            getAll: () => Promise.resolve({ rows: [USER], count: 1 }),
            getSeatUsage: () => Promise.resolve({ seatLimit: 10, seatsUsed: 1 }),
            adminTriggerPasswordReset: reset,
          },
        },
        { provide: AuthService, useValue: { getUser: () => OWNER, getUserSignal: () => signal(OWNER) } },
        { provide: AlertService, useValue: alerts },
        { provide: UserService, useValue: { resolveAvatarUrl: () => null } },
        { provide: CampaignContextService, useValue: { ensureLoaded: () => Promise.resolve(), campaigns: signal([]) } },
      ],
    });
    fixture = TestBed.createComponent(UsersPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      resetButton();
    });
  });

  // UX-44. The button stayed enabled without any progress, so a double-click sent two emails.
  it('sends one password reset email for a double-click', async () => {
    let answer = (): void => undefined;
    reset.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    resetButton().click();
    resetButton().click();
    fixture.detectChanges();
    expect(reset).toHaveBeenCalledExactlyOnceWith('2');
    expect(resetButton().disabled).toBe(true);

    answer();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(resetButton().disabled).toBe(false);
    });
    expect(alerts.showSuccess).toHaveBeenCalledWith('Password reset email sent to bee@example.com');
  });
});
