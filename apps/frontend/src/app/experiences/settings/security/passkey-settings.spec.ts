import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ReauthService } from '../../../auth/reauth/reauth.service';
import { PasskeySettingsComponent } from './passkey-settings';

const key = (id: string, friendly_name: string | null) => ({
  id,
  friendly_name,
  device_type: 'singleDevice',
  backed_up: false,
  created_at: '2026-05-01T12:00:00Z',
});

describe('PasskeySettingsComponent', () => {
  let fixture: ComponentFixture<PasskeySettingsComponent>;
  const auth = {
    listPasskeys: vi.fn(),
    registerPasskey: vi.fn(),
    deletePasskey: vi.fn(),
    updatePasskeyName: vi.fn(),
  };
  const reauth = { confirmAddPasskey: vi.fn() };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn() };
  const dialogs = { confirm: vi.fn() };

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  const press = async (label: string, position = 0): Promise<void> => {
    const found = [...page().querySelectorAll('button')].filter(
      (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
    );
    if (!found[position]) throw new Error(`no button "${label}"`);
    found[position].click();
    await settle();
  };
  const names = (): (string | undefined)[] =>
    [...page().querySelectorAll('li span.truncate')].map((name) => name.textContent?.trim());
  const rename = async (name: string): Promise<void> => {
    await press('Rename passkey', 1);
    const input = page().querySelector<HTMLInputElement>('input[aria-label="Passkey name"]');
    if (!input) throw new Error('no name field');
    input.value = name;
    input.dispatchEvent(new Event('input'));
    await settle();
    await press('Save');
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    auth.listPasskeys.mockResolvedValue([key('1', 'Laptop'), key('2', 'Phone')]);
    dialogs.confirm.mockResolvedValue(true);
    TestBed.configureTestingModule({
      imports: [PasskeySettingsComponent],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: ReauthService, useValue: reauth },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
      ],
    });
    fixture = TestBed.createComponent(PasskeySettingsComponent);
    await settle();
  });

  it('removes the chosen passkey after a question that names it, and no other', async () => {
    await press('Remove passkey', 1);
    expect(dialogs.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('"Phone"') }),
    );
    expect(auth.deletePasskey.mock.calls).toEqual([['2']]);
    expect(names()).toEqual(['Laptop']);
  });

  it('keeps the passkey when the question is refused, and when the server refuses', async () => {
    dialogs.confirm.mockResolvedValueOnce(false);
    await press('Remove passkey');
    expect(auth.deletePasskey).not.toHaveBeenCalled();
    auth.deletePasskey.mockRejectedValue(new Error('offline'));
    await press('Remove passkey');
    expect(names()).toEqual(['Laptop', 'Phone']);
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
  });

  it('adds a passkey only with the proof of who is asking, and shows it', async () => {
    const proof = { password: 'correct horse' };
    reauth.confirmAddPasskey.mockImplementation((add: (proof: unknown) => unknown) => add(proof));
    auth.registerPasskey.mockResolvedValue({ verified: true });
    auth.listPasskeys.mockResolvedValue([key('1', 'Laptop'), key('2', 'Phone'), key('3', 'Key')]);
    await press('Add passkey');
    expect(auth.registerPasskey.mock.calls).toEqual([[proof]]);
    expect(names()).toEqual(['Laptop', 'Phone', 'Key']);
  });

  it.each([
    ['the person closes the browser window', Object.assign(new Error('closed'), { name: 'NotAllowedError' }), 0],
    ['the server refuses', new Error('offline'), 1],
  ])('adds nothing when %s, and says so only for a failure', async (_case, error, messages) => {
    reauth.confirmAddPasskey.mockRejectedValue(error);
    await press('Add passkey');
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(alerts.showError).toHaveBeenCalledTimes(messages);
  });

  it('renames the chosen passkey', async () => {
    await rename(' Work phone ');
    expect(auth.updatePasskeyName.mock.calls).toEqual([['2', 'Work phone']]);
    expect(names()).toEqual(['Laptop', 'Work phone']);
  });

  it('keeps the typed name in its field when the server refuses it', async () => {
    auth.updatePasskeyName.mockRejectedValue(new Error('offline'));
    await rename('Work phone');
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(page().querySelector<HTMLInputElement>('input[aria-label="Passkey name"]')?.value).toBe('Work phone');
  });

  it('says that there are no passkeys when the account has none', async () => {
    auth.listPasskeys.mockResolvedValue([]);
    fixture = TestBed.createComponent(PasskeySettingsComponent);
    await settle();
    expect(page().textContent).toContain('No passkeys registered');
  });

  // KNOWN DEFECT TR-A7-5: a failed read of the list is shown as an account without passkeys.
  it.fails('does not say that there are none when the list could not be read', async () => {
    auth.listPasskeys.mockRejectedValue(new Error('offline'));
    fixture = TestBed.createComponent(PasskeySettingsComponent);
    await settle();
    expect(alerts.showError).toHaveBeenCalledTimes(1);
    expect(page().textContent).not.toContain('No passkeys registered');
  });
});
