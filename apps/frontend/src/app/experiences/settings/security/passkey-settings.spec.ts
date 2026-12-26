import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ReauthService } from '../../../auth/reauth/reauth.service';
import { PasskeySettingsComponent } from './passkey-settings';

const LAPTOP = {
  id: '1',
  friendly_name: 'Laptop',
  device_type: 'multiDevice',
  backed_up: true,
  created_at: '2026-07-01T00:00:00.000Z',
};

describe('PasskeySettingsComponent', () => {
  it('does not claim that there are no passkeys when they cannot be read, and reads them on Try again', async () => {
    const listPasskeys = vi.fn().mockResolvedValue([LAPTOP]);
    listPasskeys.mockRejectedValueOnce(new Error('offline'));
    const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    TestBed.configureTestingModule({
      imports: [PasskeySettingsComponent],
      providers: [
        { provide: AuthService, useValue: { listPasskeys } },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: {} },
        { provide: ReauthService, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(PasskeySettingsComponent);
    const page: HTMLElement = fixture.nativeElement;
    fixture.autoDetectChanges();
    await vi.waitFor(() => expect(page.textContent).toContain('We couldn’t load your passkeys.'));
    expect(page.textContent).not.toContain('No passkeys registered');
    expect(alerts.showError).not.toHaveBeenCalled();

    [...page.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Try again')?.click();
    await vi.waitFor(() => expect(page.textContent).toContain('Laptop'));
  });
});
