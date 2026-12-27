import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { TRPCClientError } from '@trpc/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { REAUTH_FAILED_REASON } from '../../../../../../libs/common/src';
import { ApiError } from '../../services/api/api-error';
import { AuthService } from '../auth-service';
import { ReauthDialog } from './reauth-dialog';
import { ReauthService } from './reauth.service';

const PROMPT = { purpose: 'add-passkey', title: 'Confirm', message: 'Adding a passkey.', confirmText: 'Add' } as const;

/** A server error in the shape callers receive it: wrapped by the error link, then by tRPC. */
function serverError(message: string, reason?: string): Error {
  const error = { message, code: -32000, data: { code: 'FORBIDDEN', reason } };
  return TRPCClientError.from(new ApiError(message, TRPCClientError.from({ error })));
}

describe('ReauthDialog', () => {
  let fixture: ComponentFixture<ReauthDialog>;
  let reauth: ReauthService;
  const auth = { canUsePasskey: vi.fn(), getPasskeyProof: vi.fn() };

  const element = (): HTMLElement => fixture.nativeElement;
  const button = (label: string): HTMLButtonElement | undefined =>
    Array.from(element().querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
  const password = (): HTMLInputElement | null => element().querySelector('input[type="password"]');

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    // The answer passes through several promises before the dialog shows it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }
  async function submitPassword(value: string): Promise<void> {
    const input = password();
    if (!input) throw new Error('no password field');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    element().querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle();
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    auth.canUsePasskey.mockResolvedValue(true);
    await TestBed.configureTestingModule({
      imports: [ReauthDialog],
      providers: [{ provide: AuthService, useValue: auth }],
    }).compileComponents();
    reauth = TestBed.inject(ReauthService);
    fixture = TestBed.createComponent(ReauthDialog);
    await settle();
  });

  it('passes the password on and returns what the change returned', async () => {
    const action = vi.fn().mockResolvedValue('done');
    const result = reauth.confirm(PROMPT, action);
    await settle();
    await submitPassword('secret');

    await expect(result).resolves.toBe('done');
    expect(action).toHaveBeenCalledWith({ method: 'password', password: 'secret' });
    expect(reauth.request()).toBeNull();
    // The field exists only while the dialog is open.
    expect(password()).toBeFalsy();
  });

  it('does not send an empty password', async () => {
    const action = vi.fn();
    void reauth.confirm(PROMPT, action);
    await settle();
    await submitPassword('');

    expect(action).not.toHaveBeenCalled();
    expect(element().textContent).toContain('Enter your password.');
  });

  it('stays open after a refused proof, says why, and accepts a second try', async () => {
    const action = vi
      .fn()
      .mockRejectedValueOnce(serverError('That password is not correct. Try again.', REAUTH_FAILED_REASON))
      .mockResolvedValueOnce('done');
    const result = reauth.confirm(PROMPT, action);
    await settle();
    await submitPassword('wrong');

    expect(element().textContent).toContain('That password is not correct. Try again.');
    expect(password()?.value).toBe('');
    await submitPassword('right');
    await expect(result).resolves.toBe('done');
  });

  it('closes and hands any other failure to the caller', async () => {
    const failure = serverError('That email address is already in use.');
    const result = reauth.confirm(PROMPT, () => Promise.reject(failure));
    const outcome = expect(result).rejects.toBe(failure);
    await settle();
    await submitPassword('secret');
    await outcome;
    expect(reauth.request()).toBeNull();
  });

  it('offers a passkey only when the account has one', async () => {
    auth.canUsePasskey.mockResolvedValue(false);
    const first = reauth.confirm(PROMPT, vi.fn());
    await settle();
    expect(button('Use a passkey')).toBeUndefined();

    auth.canUsePasskey.mockResolvedValue(true);
    void reauth.confirm(PROMPT, vi.fn());
    await expect(first).resolves.toBeNull();
    await settle();
    expect(button('Use a passkey')).toBeDefined();
  });

  it('a cancelled passkey prompt leaves the dialog open; a completed one makes the change', async () => {
    const proof = { method: 'passkey', response: {} };
    auth.getPasskeyProof.mockRejectedValueOnce(new DOMException('cancelled', 'NotAllowedError'));
    auth.getPasskeyProof.mockResolvedValueOnce(proof);
    const action = vi.fn().mockResolvedValue('done');
    const result = reauth.confirm(PROMPT, action);
    await settle();

    button('Use a passkey')?.click();
    await settle();
    expect(action).not.toHaveBeenCalled();
    expect(element().textContent).toContain('The passkey check was cancelled.');

    button('Use a passkey')?.click();
    await settle();
    await expect(result).resolves.toBe('done');
    expect(auth.getPasskeyProof).toHaveBeenCalledWith('add-passkey');
    expect(action).toHaveBeenCalledWith(proof);
  });

  it('cancelling makes no change', async () => {
    const action = vi.fn();
    const result = reauth.confirm(PROMPT, action);
    await settle();
    button('Cancel')?.click();
    await expect(result).resolves.toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  it('makes the change once when the form is sent twice', async () => {
    let finish: (value: string) => void = () => undefined;
    const action = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const result = reauth.confirm(PROMPT, action);
    await settle();
    await submitPassword('secret');
    element().querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle();
    expect(action).toHaveBeenCalledTimes(1);
    finish('done');
    await expect(result).resolves.toBe('done');
  });

  it('makes no change when the dialog is closed while the browser still asks for the passkey', async () => {
    let answer: (value: unknown) => void = () => undefined;
    auth.getPasskeyProof.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const action = vi.fn();
    const result = reauth.confirm(PROMPT, action);
    await settle();
    button('Use a passkey')?.click();
    await settle();
    element().querySelector('dialog')?.dispatchEvent(new Event('close'));
    await settle();
    answer({ method: 'passkey', response: {} });
    await settle();
    await expect(result).resolves.toBeNull();
    expect(action).not.toHaveBeenCalled();
  });
});
