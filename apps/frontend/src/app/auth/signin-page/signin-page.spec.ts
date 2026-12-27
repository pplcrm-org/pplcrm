import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { SignInPage } from './signin-page';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { ReauthService } from 'apps/frontend/src/app/auth/reauth/reauth.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { TokenService } from '../../services/api/token-service';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { signal } from '@angular/core';
import { TRPCClientError } from '@trpc/client';
import { GENERIC_SIGNIN_ERROR, TENANT_PENDING_APPROVAL_MESSAGE, TENANT_PENDING_APPROVAL_REASON } from '@common';
import { SERVER_UNREACHABLE_MESSAGE } from '../../services/api/user-message';

describe('SignInPage', () => {
  let component: SignInPage;
  let fixture: ComponentFixture<SignInPage>;

  let mockAuthSvc: any;
  let mockAlertSvc: any;
  let mockTokenSvc: any;
  let mockRouter: any;

  beforeEach(async () => {
    mockAuthSvc = {
      getUserSignal: vi.fn().mockReturnValue(signal(null)),
      takeSessionEndReason: vi.fn().mockReturnValue(null),
      checkEmail: vi.fn().mockResolvedValue({ hasPasskeys: false }),
      signIn: vi.fn().mockResolvedValue({ requires2FA: false, user: null }),
      signInWithPasskey: vi.fn().mockResolvedValue({ cancelled: true }),
      verify2FA: vi.fn().mockResolvedValue(undefined),
      listPasskeys: vi.fn().mockResolvedValue([{ id: 'pk1' }]),
      registerPasskey: vi.fn().mockResolvedValue({ verified: true }),
      resendVerificationEmail: vi.fn().mockResolvedValue(undefined),
      // Passkey-setup prompt already dismissed by default, so signIn tests that don't care
      // about the prompt never wander into the passkey-setup step.
      getUser: vi.fn().mockReturnValue({ id: '123', passkey_setup_dismissed_at: '2026-01-01T00:00:00Z' }),
      dismissPasskeyPrompt: vi.fn().mockResolvedValue(undefined),
    };

    mockAlertSvc = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
      showInfo: vi.fn(),
      showWarn: vi.fn(),
      alertList: vi.fn().mockReturnValue([]),
    };

    mockTokenSvc = {
      getPersistence: vi.fn().mockReturnValue(true),
      setPersistence: vi.fn(),
      clearAll: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [SignInPage],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: TokenService, useValue: mockTokenSvc },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
      ],
    }).compileComponents();

    mockRouter = TestBed.inject(Router);
    vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true as any);

    fixture = TestBed.createComponent(SignInPage);
    component = fixture.componentInstance;
  });

  it.each([
    ['expired', 'showInfo', 'Your session has expired. Please sign in again.'],
    [
      'signed-out-on-device',
      'showWarn',
      'Signed out on this device. The session stays open on the server until the app can finish the sign-out.',
    ],
  ])('explains why the last session ended: %s', (reason, method, text) => {
    mockAuthSvc.takeSessionEndReason.mockReturnValue(reason);

    component.ngOnInit();

    expect(mockAlertSvc[method]).toHaveBeenCalledWith(text);
  });

  it('says nothing after an ordinary sign-out', () => {
    mockAuthSvc.takeSessionEndReason.mockReturnValue('signed-out');

    component.ngOnInit();

    expect(mockAlertSvc.showInfo).not.toHaveBeenCalled();
    expect(mockAlertSvc.showWarn).not.toHaveBeenCalled();
  });

  it('should redirect to summary if user is already logged in and verified', () => {
    mockAuthSvc.getUserSignal.mockReturnValue(signal({ id: '123', email_verified: true }));

    const fixture2 = TestBed.createComponent(SignInPage);
    fixture2.detectChanges();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['dashboard']);
  });

  it('should NOT redirect a signed-in user whose email is not verified — avoids the authGuard redirect loop', () => {
    // Regression guard (REVIEW5 T1-5): navigating an unverified user to /dashboard bounces off
    // authGuard (which sends unverified users back to /signin) into an infinite redirect loop
    // that hangs the page.
    mockAuthSvc.getUserSignal.mockReturnValue(signal({ id: '123', email_verified: false }));

    const fixture2 = TestBed.createComponent(SignInPage);
    fixture2.detectChanges();

    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  // G1-2: authGuard lets this user in, so the sign-in page must not hold them back.
  it('forwards a signed-in user whose changed email waits for confirmation', () => {
    mockAuthSvc.getUserSignal.mockReturnValue(
      signal({ id: '123', email_verified: false, previous_email: 'before@example.com' }),
    );

    TestBed.createComponent(SignInPage).detectChanges();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['dashboard']);
  });

  it('should toggle token persistence', () => {
    const mockEvent = { checked: false } as any;
    component.togglePersistence(mockEvent);
    expect(mockTokenSvc.setPersistence).toHaveBeenCalledWith(false);
  });

  it('should block sign in and show alert if password is empty', async () => {
    component['emailData'].update((e) => ({ ...e, email: 'test@example.com' }));

    await component.signIn();

    expect(mockTokenSvc.clearAll).toHaveBeenCalled();
    expect(component.passwordForm().invalid()).toBe(true);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Enter your password.');
    expect(mockAuthSvc.signIn).not.toHaveBeenCalled();
  });

  it('should block sign in and show alert if password is too short', async () => {
    component['emailData'].update((e) => ({ ...e, email: 'test@example.com' }));
    component.password.value.set('short');

    await component.signIn();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      'Check your password. Every pplCRM password has at least 8 characters.',
    );
    expect(mockAuthSvc.signIn).not.toHaveBeenCalled();
  });

  it('should block continueWithEmail and show alert if email is empty', async () => {
    await component.continueWithEmail();

    expect(component.emailForm().invalid()).toBe(true);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Email is required.');
    expect(mockAuthSvc.checkEmail).not.toHaveBeenCalled();
  });

  it('should block continueWithEmail and show alert if email is invalid format', async () => {
    component.emailField.value.set('invalid-email');

    await component.continueWithEmail();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Enter a valid email address.');
    expect(mockAuthSvc.checkEmail).not.toHaveBeenCalled();
  });

  it('should normalize email before signing in', async () => {
    component['emailData'].update((e) => ({ ...e, email: ' Test@Example.com ' }));
    component.password.value.set('validPassword123');

    await component.signIn();

    expect(mockAuthSvc.signIn).toHaveBeenCalledWith({
      email: 'test@example.com',
      password: 'validPassword123',
      rememberMe: true,
    });
  });

  it('should handle sign in errors gracefully', async () => {
    const errorMsg = 'Invalid credentials';
    mockAuthSvc.signIn.mockRejectedValue(new Error(errorMsg));

    component['emailData'].update((e) => ({ ...e, email: 'test@example.com' }));
    component.password.value.set('validPassword123');

    await component.signIn();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(errorMsg);
  });

  describe('a sign-in the server refuses', () => {
    const refuse = (message: string, data: object): Error => Object.assign(new TRPCClientError(message), { data });
    const button = (words: RegExp): HTMLButtonElement | undefined =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
        words.test(b.textContent?.trim() ?? ''),
      );

    async function signIn(): Promise<void> {
      component['emailData'].set({ email: 'test@example.com' });
      component['step'].set('password');
      component.password.value.set('validPassword123');
      await component.signIn();
      fixture.detectChanges();
    }

    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    // Which addresses have an account must not be told to a stranger.
    it.each([
      ['UNAUTHORIZED', 'The password is wrong.'],
      ['NOT_FOUND', 'No such user.'],
    ])('for %s gives the same answer for a wrong password and an unknown address', async (code, message) => {
      mockAuthSvc.signIn.mockRejectedValue(refuse(message, { code }));
      await signIn();
      expect(mockAlertSvc.showError.mock.calls).toEqual([[GENERIC_SIGNIN_ERROR]]);
      expect(button(/^Sign in/)?.disabled).toBe(false);
    });

    it('for an unverified address offers a new email, sends it there, and then once a minute at most', async () => {
      mockAuthSvc.signIn.mockRejectedValue(refuse('Your email is not verified.', { code: 'FORBIDDEN' }));
      await signIn();

      button(/^Resend verification email/)?.click();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(mockAuthSvc.resendVerificationEmail.mock.calls).toEqual([['test@example.com']]);
      expect(button(/^Resend in/)?.disabled).toBe(true);
      await component.resendVerification();
      expect(mockAuthSvc.resendVerificationEmail).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(59_000);
      fixture.detectChanges();
      expect(button(/^Resend in/)?.disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      fixture.detectChanges();
      expect(button(/^Resend verification email/)?.disabled).toBe(false);
    });

    it('after too many attempts can be tried again when the wait the server named is over', async () => {
      mockAuthSvc.signIn.mockRejectedValue(
        refuse('Too many attempts.', { code: 'TOO_MANY_REQUESTS', retryAfterSec: 90 }),
      );
      await signIn();
      expect(button(/^Sign in/)?.disabled).toBe(true);

      await vi.advanceTimersByTimeAsync(89_000);
      fixture.detectChanges();
      expect(button(/^Sign in/)?.disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      fixture.detectChanges();
      expect(button(/^Sign in/)?.disabled).toBe(false);
    });
  });

  it('should switch to 2FA step when signIn requires 2FA', async () => {
    mockAuthSvc.signIn.mockResolvedValue({ requires2FA: true, email: 'test@example.com' });

    component['emailData'].update((e) => ({ ...e, email: 'test@example.com' }));
    component.password.value.set('validPassword123');

    await component.signIn();

    expect(component['step']()).toBe('2fa');
    expect(component.emailFor2FA()).toBe('test@example.com');
  });

  it('should verify 2FA successfully', async () => {
    component['step'].set('2fa');
    component['emailFor2FA'].set('test@example.com');
    component.code.value.set('123456');

    await component.verify2FA();

    expect(mockAuthSvc.verify2FA).toHaveBeenCalledWith({
      email: 'test@example.com',
      code: '123456',
      rememberMe: true,
    });
  });

  it('should block 2FA verification if code is invalid pattern', async () => {
    component['step'].set('2fa');
    component['emailFor2FA'].set('test@example.com');
    component.code.value.set('abc');

    await component.verify2FA();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Enter the 6-digit code.');
    expect(mockAuthSvc.verify2FA).not.toHaveBeenCalled();
  });

  it('should go back to email step when canceling 2FA', () => {
    component['step'].set('2fa');
    component['emailFor2FA'].set('test@example.com');
    component.code.value.set('123456');

    component.goBackToEmail();

    expect(component['step']()).toBe('email');
    expect(component.code.value()).toBe('');
  });

  describe('passkey step', () => {
    it('enters the passkey step when the email has passkeys, and a cancelled passkey falls back to password', async () => {
      mockAuthSvc.checkEmail.mockResolvedValue({ hasPasskeys: true });
      // Capture the step at the moment the passkey ceremony starts — continueWithEmail
      // sets it and immediately awaits the (mocked) ceremony.
      let stepWhenPasskeyCalled: string | null = null;
      mockAuthSvc.signInWithPasskey.mockImplementation((): Promise<any> => {
        stepWhenPasskeyCalled = component['step']();
        return Promise.resolve({ cancelled: true });
      });
      component.emailField.value.set('test@example.com');

      await component.continueWithEmail();

      expect(mockAuthSvc.checkEmail).toHaveBeenCalledWith('test@example.com');
      expect(stepWhenPasskeyCalled).toBe('passkey');
      expect(mockAuthSvc.signInWithPasskey).toHaveBeenCalledWith(true); // persistence flag
      // Cancelling the browser prompt lands on the password step, not a dead end.
      expect(component['step']()).toBe('password');
    });

    it('shows the waiting-for-approval panel when a passkey sign-in is refused for that reason', async () => {
      mockAuthSvc.signInWithPasskey.mockRejectedValue({ data: { reason: TENANT_PENDING_APPROVAL_REASON } });
      component['step'].set('passkey');

      await component.signInWithPasskey();
      fixture.detectChanges();

      expect((fixture.nativeElement as HTMLElement).textContent).toContain(TENANT_PENDING_APPROVAL_MESSAGE);
    });

    it('renders the passkey step with its password fallback', () => {
      component['step'].set('passkey');
      fixture.detectChanges();

      const text: string = fixture.nativeElement.textContent;
      expect(text).toContain('Sign in with passkey');
      expect(text).toContain('Use password instead');
    });

    it('"Use password instead" falls back to the password step', () => {
      component['step'].set('passkey');
      fixture.detectChanges();

      const buttons: HTMLButtonElement[] = Array.from(fixture.nativeElement.querySelectorAll('button'));
      const fallback = buttons.find((b) => (b.textContent ?? '').includes('Use password instead'));
      if (!fallback) throw new Error('No "Use password instead" button rendered');
      fallback.click();
      fixture.detectChanges();

      expect(component['step']()).toBe('password');
    });

    it('a successful passkey authentication proceeds like a sign-in (navigates once the user lands)', async () => {
      // The shared beforeEach fixture would also see the re-mocked user signal on a
      // scheduler tick and navigate on its own — remove it so the call is attributable.
      fixture.destroy();
      const userSig = signal<any>(null);
      mockAuthSvc.getUserSignal.mockReturnValue(userSig);
      mockAuthSvc.signInWithPasskey.mockImplementation((): Promise<any> => {
        // The real auth service sets the user signal as part of the passkey sign-in.
        userSig.set({ id: 'u1', email_verified: true });
        return Promise.resolve({ cancelled: false, user: { id: 'u1' } });
      });

      const fixture2 = TestBed.createComponent(SignInPage);
      const component2 = fixture2.componentInstance;
      component2['step'].set('passkey');

      await component2.signInWithPasskey();
      fixture2.detectChanges();

      expect(mockRouter.navigate).toHaveBeenCalledWith(['dashboard']);
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    });

    it('a browser-level cancel (NotAllowedError) falls back to password without an error toast', async () => {
      const err = new Error('The operation either timed out or was not allowed.');
      err.name = 'NotAllowedError';
      mockAuthSvc.signInWithPasskey.mockRejectedValue(err);
      component['step'].set('passkey');

      await component.signInWithPasskey();

      expect(component['step']()).toBe('password');
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    });

    it('a passkey that authenticates but returns no user surfaces the error and stays usable', async () => {
      mockAuthSvc.signInWithPasskey.mockResolvedValue({ cancelled: false, user: null });
      component['step'].set('passkey');

      await component.signInWithPasskey();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith(
        'We couldn’t sign you in with that passkey. Try again, or enter your password.',
      );
      // Still on the passkey step, where "Use password instead" remains available.
      expect(component['step']()).toBe('passkey');
    });

    it('a checkEmail transport failure keeps the user on the email step and says the server is unreachable', async () => {
      // A TRPCClientError with no server-authored data payload is exactly what a
      // fetch-level failure produces — see isServerUnreachable in user-message.ts.
      mockAuthSvc.checkEmail.mockRejectedValue(new TRPCClientError('Failed to fetch'));
      component.emailField.value.set('test@example.com');

      await component.continueWithEmail();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith(SERVER_UNREACHABLE_MESSAGE);
      expect(component['step']()).toBe('email');
      expect(mockAuthSvc.signInWithPasskey).not.toHaveBeenCalled();
    });

    it('any other checkEmail failure falls through to the password step', async () => {
      mockAuthSvc.checkEmail.mockRejectedValue(new Error('boom'));
      component.emailField.value.set('test@example.com');

      await component.continueWithEmail();

      expect(component['step']()).toBe('password');
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    });
  });

  describe('passkey-setup step', () => {
    it('offers passkey setup after a password sign-in when the user has none and never dismissed the prompt', async () => {
      mockAuthSvc.getUser.mockReturnValue({ id: 'u1', passkey_setup_dismissed_at: null });
      mockAuthSvc.listPasskeys.mockResolvedValue([]);
      mockAuthSvc.signIn.mockResolvedValue({ requires2FA: false });
      component['emailData'].update((e) => ({ ...e, email: 'test@example.com' }));
      component.password.value.set('validPassword123');

      await component.signIn();

      expect(component['step']()).toBe('passkey-setup');
    });

    it('skips the prompt when the user already has a passkey', async () => {
      mockAuthSvc.getUser.mockReturnValue({ id: 'u1', passkey_setup_dismissed_at: null });
      mockAuthSvc.listPasskeys.mockResolvedValue([{ id: 'pk1' }]);
      mockAuthSvc.signIn.mockResolvedValue({ requires2FA: false });
      component['emailData'].update((e) => ({ ...e, email: 'test@example.com' }));
      component.password.value.set('validPassword123');

      await component.signIn();

      expect(component['step']()).not.toBe('passkey-setup');
    });

    it('setting up the passkey registers it and confirms', async () => {
      mockAuthSvc.registerPasskey.mockResolvedValue({ verified: true });

      const proof = { method: 'password', password: 'validPassword123' } as const;
      const setup = component.setupPasskey();
      expect(mockAuthSvc.registerPasskey).not.toHaveBeenCalled();
      await TestBed.inject(ReauthService).request()?.attempt(proof);
      await setup;

      expect(mockAuthSvc.registerPasskey).toHaveBeenCalledWith(proof);
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Passkey added.');
    });

    it('closing the password dialog stays on the step and adds nothing', async () => {
      component['step'].set('passkey-setup');
      component['suppressNavigation'].set(true);
      const setup = component.setupPasskey();
      TestBed.inject(ReauthService).request()?.cancel();
      await setup;

      expect(mockAuthSvc.registerPasskey).not.toHaveBeenCalled();
      expect(component['suppressNavigation']()).toBe(true);
      expect(component['settingUpPasskey']()).toBe(false);
    });

    it('skipping the prompt dismisses it and releases navigation into the app', async () => {
      // Same as above: the shared fixture's own navigation effect must not muddy the pin.
      fixture.destroy();
      const userSig = signal<any>(null);
      mockAuthSvc.getUserSignal.mockReturnValue(userSig);
      mockAuthSvc.getUser.mockReturnValue({ id: 'u1', passkey_setup_dismissed_at: null });
      mockAuthSvc.listPasskeys.mockResolvedValue([]);
      mockAuthSvc.signIn.mockImplementation((): Promise<any> => {
        // The real service lands the signed-in user before signIn resolves.
        userSig.set({ id: 'u1', email_verified: true });
        return Promise.resolve({ requires2FA: false });
      });

      const fixture2 = TestBed.createComponent(SignInPage);
      const component2 = fixture2.componentInstance;
      component2['emailData'].update((e: any) => ({ ...e, email: 'test@example.com' }));
      component2.password.value.set('validPassword123');

      await component2.signIn();
      fixture2.detectChanges();

      // On the setup prompt, navigation is suppressed even though the user is signed in.
      expect(component2['step']()).toBe('passkey-setup');
      expect(mockRouter.navigate).not.toHaveBeenCalled();

      await component2.skipPasskeySetup();
      fixture2.detectChanges();

      expect(mockAuthSvc.dismissPasskeyPrompt).toHaveBeenCalled();
      expect(mockRouter.navigate).toHaveBeenCalledWith(['dashboard']);
    });
  });
});
