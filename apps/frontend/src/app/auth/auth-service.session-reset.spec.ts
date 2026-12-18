import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { TRPCClientError } from '@trpc/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEndReason } from '../routing/session-end';
import { leaveForSignIn } from '../routing/session-end';
import { TokenService } from '../services/api/token-service';
import { ErrorService } from '../services/error.service';
import { AuthService } from './auth-service';

vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: vi.fn(), startRegistration: vi.fn() }));
vi.mock('../routing/session-end', () => ({
  leaveForSignIn: vi.fn(),
  replaceDocument: vi.fn(),
  takeSessionEndReason: vi.fn(() => null),
}));

// ARCH-1 (REVIEW10.md): the inbox, settings and campaign services keep what they loaded for the life
// of the document, so every way a session ends must replace the document rather than navigate inside
// it. session-end.spec.ts covers the page load itself.
describe('every way a session ends leaves the document (ARCH-1)', () => {
  const navigate = vi.fn();
  const choose = vi.fn();
  const signOutMutate = vi.fn();
  const router = { navigate, navigateByUrl: navigate, url: '/people/jane-doe' };
  let auth: AuthService;

  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    router.url = '/people/jane-doe';
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: AlertService, useValue: { showError: vi.fn(), muteErrorsFor: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { choose } },
        { provide: Router, useValue: router },
      ],
    });
    auth = TestBed.inject(AuthService);
    const currentUser = { query: vi.fn().mockResolvedValue({ id: 'u-old', email: 'old@example.com' }) };
    Object.assign(auth, { api: { auth: { signOut: { mutate: signOutMutate }, currentUser } } });
    await auth.getCurrentUser();
    TestBed.inject(TokenService).setAuthToken('old-token');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  function expectLeft(reason: SessionEndReason): void {
    expect(leaveForSignIn).toHaveBeenCalledExactlyOnceWith(reason);
    // A router navigation would keep the document, and an unsaved-changes guard could refuse it.
    expect(navigate).not.toHaveBeenCalled();
    expect(auth.getUser()).toBeNull();
    expect(TestBed.inject(TokenService).getAuthToken()).toBeNull();
  }

  it('sign-out: only after the server has answered', async () => {
    let answer: (value: unknown) => void = () => undefined;
    signOutMutate.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    const result = auth.signOut();
    await vi.waitFor(() => expect(signOutMutate).toHaveBeenCalledTimes(1));
    expect(leaveForSignIn).not.toHaveBeenCalled();

    answer({ success: true });
    await expect(result).resolves.toEqual({ status: 'signed-out' });
    expectLeft('signed-out');
  });

  it('sign-out on this device only, when the server cannot be reached', async () => {
    signOutMutate.mockRejectedValue(new TRPCClientError('Failed to fetch'));
    choose.mockResolvedValue('this-device');

    await auth.signOut();

    expectLeft('signed-out-on-device');
    expect(TestBed.inject(TokenService).isSignOutPending()).toBe(true);
  });

  it('discardSession(), used when the account is deleted under the user', () => {
    auth.discardSession();

    expectLeft('signed-out');
  });

  it('a 401 on a page that needs a session', () => {
    TestBed.inject(ErrorService).redirectToSignIn();

    expectLeft('expired');
  });

  it.each(['/f/survey', '/e/rally', '/v/shift', '/confirm-subscription', '/signup', '/new-password', '/signin'])(
    'a 401 on the public page %s stays there',
    (url) => {
      router.url = url;

      TestBed.inject(ErrorService).redirectToSignIn();

      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
    },
  );
});
