import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, expect, it, vi } from 'vitest';

import { SettingsService } from '../services/settings-service';
import { PhoneVerification } from './phone-verification';

describe('PhoneVerification when its status cannot be read', () => {
  it('does not offer to verify a number that may be verified already, and can check again', async () => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    const getPhoneVerificationStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ verified: true, phone: '+1 ••• 4567', pendingPhone: null, required: true });
    TestBed.configureTestingModule({
      providers: [
        { provide: SettingsService, useValue: { getPhoneVerificationStatus } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(PhoneVerification);
    const page = fixture.nativeElement as HTMLElement;
    fixture.autoDetectChanges();
    await vi.waitFor(() => expect(page.textContent).toContain('We couldn’t check whether your number is verified.'));
    expect(page.querySelector('input')).toBeNull();

    page.querySelector<HTMLButtonElement>('pc-load-failed button')!.click();
    await vi.waitFor(() => expect(page.textContent).toContain('+1 ••• 4567 verified'));
  });
});
