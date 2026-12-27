import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsService } from '../services/settings-service';
import { PhoneVerification } from './phone-verification';

const NOT_VERIFIED = { verified: false, verifiedAt: null, phone: null, pendingPhone: null, required: true };
const VERIFIED = { ...NOT_VERIFIED, verified: true, phone: '•••• 4567' };

describe('PhoneVerification', () => {
  let fixture: ComponentFixture<PhoneVerification>;
  const service = {
    getPhoneVerificationStatus: vi.fn(),
    requestPhoneVerification: vi.fn(),
    confirmPhoneVerification: vi.fn(),
  };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const verified = vi.fn();

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  const field = (label: string): HTMLInputElement | null => page().querySelector(`input[aria-label="${label}"]`);
  const enter = async (label: string, value: string): Promise<void> => {
    const input = field(label);
    if (!input) throw new Error(`no field "${label}"`);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const button = (label: string): HTMLButtonElement => {
    const found = [...page().querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
    if (!found) throw new Error(`no button "${label}"`);
    return found;
  };
  const press = async (label: string): Promise<void> => {
    button(label).click();
    await settle();
  };
  const askForCode = async (): Promise<void> => {
    await enter('Phone number', ' +1 555 123 4567 ');
    await press('Send code');
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    service.getPhoneVerificationStatus.mockResolvedValue(NOT_VERIFIED);
    service.requestPhoneVerification.mockResolvedValue({ phone: '•••• 4567' });
    service.confirmPhoneVerification.mockResolvedValue({ phone: '•••• 4567' });
    TestBed.configureTestingModule({
      imports: [PhoneVerification],
      providers: [
        { provide: SettingsService, useValue: service },
        { provide: AlertService, useValue: alerts },
      ],
    });
    fixture = TestBed.createComponent(PhoneVerification);
    fixture.componentInstance.verified.subscribe(verified);
    await settle();
  });

  it('sends a code to the number, then checks the code, then tells the page that the number is verified', async () => {
    expect(button('Send code').disabled, 'without a number').toBe(true);
    await askForCode();
    expect(service.requestPhoneVerification.mock.calls).toEqual([['+1 555 123 4567']]);
    expect(page().textContent).toContain('We texted a code to');

    await enter('6-digit code', '12345');
    expect(button('Verify').disabled, 'with five digits').toBe(true);
    await enter('6-digit code', '123456');
    service.getPhoneVerificationStatus.mockResolvedValue(VERIFIED);
    await press('Verify');
    expect(service.confirmPhoneVerification.mock.calls).toEqual([['123456']]);
    expect(verified).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.isVerified()).toBe(true);
    expect(page().textContent).toContain('•••• 4567 verified');
    expect(field('Phone number')).toBeNull();
  });

  it('keeps the number and asks for no code when the text message could not be sent', async () => {
    service.requestPhoneVerification.mockRejectedValue(new Error('offline'));
    await askForCode();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(field('Phone number')?.value).toContain('555 123 4567');
    expect(field('6-digit code')).toBeNull();
    expect(button('Send code').disabled).toBe(false);
  });

  it('is not verified by a wrong code, and the code can be corrected or sent again', async () => {
    service.confirmPhoneVerification.mockRejectedValue(new Error('offline'));
    await askForCode();
    await enter('6-digit code', '000000');
    await press('Verify');
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(verified).not.toHaveBeenCalled();
    expect(fixture.componentInstance.isVerified()).toBe(false);
    expect(button('Verify').disabled).toBe(false);

    await press('Resend code');
    expect(service.requestPhoneVerification).toHaveBeenCalledTimes(2);
    expect(field('6-digit code')?.value).toBe('');
  });

  it.each([
    [true, 'before sending your first newsletter'],
    [false, 'not required on your plan'],
  ])('says whether sending needs it (%s)', async (required, text) => {
    service.getPhoneVerificationStatus.mockResolvedValue({ ...NOT_VERIFIED, required });
    await fixture.componentInstance.load();
    await settle();
    expect(page().textContent).toContain(text);
  });
});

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
