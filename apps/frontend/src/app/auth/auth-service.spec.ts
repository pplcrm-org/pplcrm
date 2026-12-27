import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { TRPCError } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth-service';
import { AreaColumnsService } from '../services/area-columns.service';
import { TokenService } from '../services/api/token-service';
import { ErrorService, discardSignedInUser } from '../services/error.service';
import { leaveForSignIn, replaceDocument, takeSessionEndReason } from '../routing/session-end';

vi.mock('../routing/session-end', () => ({
  leaveForSignIn: vi.fn(),
  replaceDocument: vi.fn(),
  takeSessionEndReason: vi.fn(() => null),
}));

vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}));

// The real module opens a network connection to mint an access token from the refresh cookie.
// `refreshLink` is read inside the TRPCService constructor — most tests here never run that
// constructor (they build a bare instance instead), but the "session discard registration" tests
// below do, via TestBed, so this stub must still satisfy the TRPCLink shape
// (`() => (ctx) => Observable`) rather than being a bare `vi.fn()`.
vi.mock('../services/api/trpc-refreshlink', () => ({
  silentRefresh: vi.fn(() => Promise.resolve(null)),
  refreshLink: vi.fn(
    () =>
      () =>
      ({ op, next }: any) =>
        next(op),
  ),
}));

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { silentRefresh } from '../services/api/trpc-refreshlink';

/**
 * A tRPC error that reached the server and came back: it carries a server-authored `data`
 * payload.
 */
function serverAnsweredError(code = 'INTERNAL_SERVER_ERROR'): TRPCClientError<never> {
  const err = new TRPCClientError('boom');
  (err as unknown as { data: unknown }).data = { code, httpStatus: 500 };
  return err;
}

/** A tRPC error that never got an answer: no `data` anywhere in the chain. */
function transportError(): TRPCClientError<never> {
  return new TRPCClientError('Failed to fetch');
}

describe('AuthService', () => {
  let service: AuthService;
  let mockApi: any;
  let mockTokenService: {
    set: ReturnType<typeof vi.fn>;
    clearAll: ReturnType<typeof vi.fn>;
    markSignOutPending: ReturnType<typeof vi.fn>;
    clearSignOutPending: ReturnType<typeof vi.fn>;
    isSignOutPending: ReturnType<typeof vi.fn>;
  };
  let mockRouter: { navigate: ReturnType<typeof vi.fn> };
  let mockDialog: { choose: ReturnType<typeof vi.fn>; isOpenSignal: () => boolean };
  let mockAreaColumns: { invalidate: ReturnType<typeof vi.fn> };
  /** Backing store for the mocked TokenService pending-sign-out flag. */
  let signOutPending: boolean;

  const mockUser = { id: '1', email: 'a@b.com', role: 'admin' };

  beforeEach(() => {
    mockApi = {
      auth: {
        currentUser: { query: vi.fn() },
        uploadAvatar: { mutate: vi.fn() },
        deleteAvatar: { mutate: vi.fn() },
        cancelEmailChange: { mutate: vi.fn() },
        resetPassword: { mutate: vi.fn() },
        sendPasswordResetEmail: { mutate: vi.fn() },
        signIn: { mutate: vi.fn() },
        verify2FA: { mutate: vi.fn() },
        signOut: { mutate: vi.fn() },
        signUp: { mutate: vi.fn() },
        verifyEmail: { mutate: vi.fn() },
        resendVerificationEmail: { mutate: vi.fn() },
        checkEmail: { query: vi.fn() },
        passkeyAuthenticationOptions: { query: vi.fn() },
        verifyPasskeyAuthentication: { mutate: vi.fn() },
        passkeyRegistrationOptions: { mutate: vi.fn() },
        reauthPasskeyOptions: { mutate: vi.fn() },
        verifyPasskeyRegistration: { mutate: vi.fn() },
      },
    };
    signOutPending = false;
    mockTokenService = {
      set: vi.fn(),
      clearAll: vi.fn(),
      markSignOutPending: vi.fn(() => {
        signOutPending = true;
      }),
      clearSignOutPending: vi.fn(() => {
        signOutPending = false;
      }),
      isSignOutPending: vi.fn(() => signOutPending),
    };
    mockRouter = { navigate: vi.fn() };
    mockDialog = { choose: vi.fn(), isOpenSignal: () => false };
    mockAreaColumns = { invalidate: vi.fn() };

    // Create a bare instance without invoking Angular inject()s
    service = Object.create(AuthService.prototype) as AuthService;
    (service as any).api = mockApi;
    (service as any).tokenService = mockTokenService;
    (service as any).router = mockRouter;
    (service as any).dialog = mockDialog;
    (service as any).areaColumns = mockAreaColumns;
    (service as any).user = signal(null);
    (service as any).signOutInFlight = null;

    vi.clearAllMocks();
    vi.mocked(silentRefresh).mockResolvedValue(null);
    vi.mocked(takeSessionEndReason).mockReturnValue(null);
  });

  describe('getCurrentUser / getUser / getUserSignal', () => {
    it('stores and returns the user fetched from the api', async () => {
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      const result = await service.getCurrentUser();

      expect(result).toEqual(mockUser);
      expect(service.getUser()).toEqual(mockUser);
      expect(service.getUserSignal()()).toEqual(mockUser);
    });

    it('resolves to null and clears the user if the api call fails', async () => {
      mockApi.auth.currentUser.query.mockRejectedValue(new Error('network error'));

      const result = await service.getCurrentUser();

      expect(result).toBeNull();
      expect(service.getUser()).toBeNull();
    });
  });

  describe('signIn', () => {
    it('returns requires2FA without updating tokens when the server asks for a second factor', async () => {
      mockApi.auth.signIn.mutate.mockResolvedValue({ requires2FA: true, email: 'a@b.com' });

      const result = await service.signIn({ email: 'a@b.com', password: 'pw' } as any);

      expect(result).toEqual({ requires2FA: true, email: 'a@b.com' });
      expect(mockTokenService.set).not.toHaveBeenCalled();
    });

    it('stores the token and loads the current user on a normal sign-in', async () => {
      mockApi.auth.signIn.mutate.mockResolvedValue({ auth_token: 'a1', refresh_token: 'r1' });
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      const result = await service.signIn({ email: 'a@b.com', password: 'pw' } as any);

      expect(mockTokenService.set).toHaveBeenCalledWith({ auth_token: 'a1', refresh_token: 'r1' });
      expect(result).toEqual({ requires2FA: false, user: mockUser });
    });

    it('redirects to /cancel-deletion when the account is scheduled for deletion', async () => {
      mockApi.auth.signIn.mutate.mockResolvedValue({ auth_token: 'a1', refresh_token: 'r1' });
      mockApi.auth.currentUser.query.mockResolvedValue({ ...mockUser, tenant_deletion_scheduled_at: '2030-01-01' });

      await service.signIn({ email: 'a@b.com', password: 'pw' } as any);

      expect(mockRouter.navigate).toHaveBeenCalledWith(['/cancel-deletion']);
    });

    it('redirects to /resume-account when the tenant is paused', async () => {
      mockApi.auth.signIn.mutate.mockResolvedValue({ auth_token: 'a1', refresh_token: 'r1' });
      mockApi.auth.currentUser.query.mockResolvedValue({ ...mockUser, tenant_paused_at: '2030-01-01' });

      await service.signIn({ email: 'a@b.com', password: 'pw' } as any);

      expect(mockRouter.navigate).toHaveBeenCalledWith(['/resume-account']);
    });
  });

  describe.each([
    ['a second factor', (): Promise<unknown> => service.verify2FA({ email: 'a@b.com', code: '123456' })],
    ['a passkey', (): Promise<unknown> => service.signInWithPasskey()],
  ])('signing in with %s', (_way, signIn) => {
    beforeEach(() => {
      mockApi.auth.verify2FA.mutate.mockResolvedValue({ auth_token: 'a1' });
      mockApi.auth.passkeyAuthenticationOptions.query.mockResolvedValue({ options: {}, nonce: 'nonce-1' });
      vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred-1' } as any);
      mockApi.auth.verifyPasskeyAuthentication.mutate.mockResolvedValue({ auth_token: 'a1' });
    });

    it.each([
      [{ tenant_deletion_scheduled_at: '2030-01-01' }, '/cancel-deletion'],
      [{ tenant_paused_at: '2030-01-01' }, '/resume-account'],
    ])('for a workspace with %o goes to %s', async (state, address) => {
      mockApi.auth.currentUser.query.mockResolvedValue({ ...mockUser, ...state });
      await signIn();
      expect(mockRouter.navigate.mock.calls).toEqual([[[address]]]);
    });

    it('leaves the choice of page to the sign-in page for an active workspace', async () => {
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);
      await signIn();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
    });
  });

  describe('signUp', () => {
    const input = { email: 'new@example.com', password: 'secret-word' } as any;

    it('starts no session for a workspace that waits for approval', async () => {
      mockApi.auth.signUp.mutate.mockResolvedValue({ approval_pending: true });

      await expect(service.signUp(input)).resolves.toEqual({ user: null, approvalPending: true });

      expect(mockTokenService.set).not.toHaveBeenCalled();
      expect(mockApi.auth.currentUser.query).not.toHaveBeenCalled();
    });

    it('signs in to a workspace that needs no approval', async () => {
      mockApi.auth.signUp.mutate.mockResolvedValue({ auth_token: 'a1' });
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      await expect(service.signUp(input)).resolves.toEqual({ user: mockUser, approvalPending: false });

      expect(mockTokenService.set).toHaveBeenCalledWith({ auth_token: 'a1' });
    });
  });

  it('drops the saved list filters of the previous account when somebody else signs in on this browser', async () => {
    const saved = (): unknown => JSON.parse(localStorage.getItem('pcdg:/people') ?? 'null');
    localStorage.setItem('pc-storage-owner', mockUser.id);
    localStorage.setItem('pcdg:/people', JSON.stringify({ pageSize: 50, filters: { last_name: 'Doe' } }));
    mockApi.auth.currentUser.query.mockResolvedValue(mockUser);
    await service.getCurrentUser();
    expect(saved()).toEqual({ pageSize: 50, filters: { last_name: 'Doe' } });

    mockApi.auth.currentUser.query.mockResolvedValue({ ...mockUser, id: '2' });
    await service.getCurrentUser();

    expect(saved()).toEqual({ pageSize: 50, filters: {} });
    localStorage.clear();
  });

  describe('verify2FA / updateTokensAndGetCurrentUser', () => {
    it('stores the returned token and resolves the current user', async () => {
      mockApi.auth.verify2FA.mutate.mockResolvedValue({ auth_token: 'a1', refresh_token: 'r1' });
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      const result = await service.verify2FA({ email: 'a@b.com', code: '123456' });

      expect(mockTokenService.set).toHaveBeenCalledWith({ auth_token: 'a1', refresh_token: 'r1' });
      expect(result).toEqual(mockUser);
    });

    it('throws when the api resolves a TRPCError', async () => {
      const error = new TRPCError({ code: 'UNAUTHORIZED', message: 'bad code' });
      mockApi.auth.verify2FA.mutate.mockResolvedValue(error);

      await expect(service.verify2FA({ email: 'a@b.com', code: 'bad' })).rejects.toBe(error);
      expect(mockTokenService.set).not.toHaveBeenCalled();
    });

    it('throws when the api resolves a falsy token', async () => {
      mockApi.auth.verify2FA.mutate.mockResolvedValue(null);

      await expect(service.verify2FA({ email: 'a@b.com', code: 'bad' })).rejects.toBeNull();
    });
  });

  describe('signOut', () => {
    it('clears the user, clears tokens, and navigates to /signin when the server answers', async () => {
      mockApi.auth.signOut.mutate.mockResolvedValue({ success: true });
      (service as any).user.set(mockUser);

      const result = await service.signOut();

      expect(result).toEqual({ status: 'signed-out' });
      expect(service.getUser()).toBeNull();
      expect(mockTokenService.clearAll).toHaveBeenCalled();
      expect(mockTokenService.clearSignOutPending).toHaveBeenCalled();
      expect(leaveForSignIn).toHaveBeenCalledWith('signed-out');
      expect(mockDialog.choose).not.toHaveBeenCalled();
      // The boundary-map columns memo is keyed by campaign, not tenant, so a sign-out has to
      // drop it or the next sign-in in this tab can read the outgoing tenant's map labels.
      expect(mockAreaColumns.invalidate).toHaveBeenCalled();
    });

    it('marks a sign-out as pending before the request leaves, so a closed tab cannot resume it', async () => {
      let pendingWhenRequestWasMade = false;
      mockApi.auth.signOut.mutate.mockImplementation(() => {
        pendingWhenRequestWasMade = mockTokenService.isSignOutPending();
        return Promise.resolve({ success: true });
      });

      await service.signOut();

      expect(pendingWhenRequestWasMade).toBe(true);
    });

    it('does NOT navigate or clear tokens when the request never reached the server', async () => {
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());
      mockDialog.choose.mockResolvedValue(null); // "Stay signed in"
      (service as any).user.set(mockUser);

      const result = await service.signOut();

      expect(result).toEqual({ status: 'still-signed-in' });
      expect(leaveForSignIn).not.toHaveBeenCalled();
      expect(mockTokenService.clearAll).not.toHaveBeenCalled();
      expect(service.getUser()).toEqual(mockUser);
    });

    it('tells the user the sign-out did not happen instead of failing silently', async () => {
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());
      mockDialog.choose.mockResolvedValue(null);

      await service.signOut();

      expect(mockDialog.choose).toHaveBeenCalledTimes(1);
      const opts = mockDialog.choose.mock.calls[0][0];
      expect(opts.title).toBe('You are still signed in');
      expect(opts.choices.map((c: { value: string }) => c.value)).toEqual(['retry', 'this-device']);
    });

    it('keeps the marker until the user has answered, so a tab closed at the question still signs out', async () => {
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());
      mockDialog.choose.mockReturnValue(new Promise(() => undefined));

      void service.signOut();
      await vi.waitFor(() => expect(mockDialog.choose).toHaveBeenCalledTimes(1));

      expect(mockTokenService.isSignOutPending()).toBe(true);
      expect(mockTokenService.clearSignOutPending).not.toHaveBeenCalled();
    });

    // F4:SHR-4. The marker stayed set, so the next page load signed the user out after all.
    it.each([
      ['at once', [null]],
      ['after another failed try', ['retry', null]],
    ])('"Stay signed in" %s cancels the sign-out, so the next page load keeps the session', async (_when, answers) => {
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());
      for (const answer of answers) mockDialog.choose.mockResolvedValueOnce(answer);
      vi.mocked(silentRefresh).mockResolvedValue('fresh-access-token');
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      expect(await service.signOut()).toEqual({ status: 'still-signed-in' });
      expect(mockTokenService.isSignOutPending()).toBe(false);

      expect(await service.init()).toEqual(mockUser);
      expect(mockApi.auth.signOut.mutate).toHaveBeenCalledTimes(answers.length);
    });

    it('"Stay signed in" does not cancel a sign-out that another tab had already left unfinished', async () => {
      mockTokenService.markSignOutPending();
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());
      mockDialog.choose.mockResolvedValue(null);

      await service.signOut();

      expect(mockTokenService.isSignOutPending()).toBe(true);
    });

    it('keeps the marker when another dialog replaces the question before the user answers', async () => {
      const dialog = new ConfirmDialogService();
      (service as any).dialog = dialog;
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());

      const result = service.signOut();
      await vi.waitFor(() => expect(dialog.stateSignal()?.title).toBe('You are still signed in'));
      void dialog.confirm({ title: 'Discard changes?' });

      expect(await result).toEqual({ status: 'still-signed-in' });
      expect(mockTokenService.isSignOutPending()).toBe(true);
    });

    it('cancels the sign-out when the user presses "Stay signed in" in the real dialog', async () => {
      const dialog = new ConfirmDialogService();
      (service as any).dialog = dialog;
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());

      const result = service.signOut();
      await vi.waitFor(() => expect(dialog.stateSignal()?.cancelText).toBe('Stay signed in'));
      dialog.cancel();

      expect(await result).toEqual({ status: 'still-signed-in' });
      expect(mockTokenService.isSignOutPending()).toBe(false);
    });

    it('retries the request when the user picks "Try again", and completes on success', async () => {
      mockApi.auth.signOut.mutate.mockRejectedValueOnce(transportError()).mockResolvedValueOnce({ success: true });
      mockDialog.choose.mockResolvedValueOnce('retry');

      const result = await service.signOut();

      expect(mockApi.auth.signOut.mutate).toHaveBeenCalledTimes(2);
      expect(mockDialog.choose).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ status: 'signed-out' });
      expect(leaveForSignIn).toHaveBeenCalledWith('signed-out');
    });

    it('keeps offering the choice while retries keep failing', async () => {
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());
      mockDialog.choose.mockResolvedValueOnce('retry').mockResolvedValueOnce(null);

      const result = await service.signOut();

      expect(mockApi.auth.signOut.mutate).toHaveBeenCalledTimes(2);
      expect(mockDialog.choose).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ status: 'still-signed-in' });
    });

    it('lets the user leave the device, warns that the session is still open, and keeps the marker', async () => {
      mockApi.auth.signOut.mutate.mockRejectedValue(transportError());
      mockDialog.choose.mockResolvedValue('this-device');
      (service as any).user.set(mockUser);

      const result = await service.signOut();

      expect(result).toEqual({ status: 'signed-out-locally' });
      expect(service.getUser()).toBeNull();
      expect(mockTokenService.clearAll).toHaveBeenCalled();
      // The sign-in page gives the warning: a toast raised here would go with the page.
      expect(leaveForSignIn).toHaveBeenCalledWith('signed-out-on-device');
      // Only the server can clear the refresh cookie, so the marker has to survive to stop the
      // next cold load resuming the session.
      expect(mockTokenService.isSignOutPending()).toBe(true);
    });

    // G1-6: the refresh cookie and the session survive such an answer, and a later page load signed the
    // user in again after they had been told that they were signed out.
    it.each(['INTERNAL_SERVER_ERROR', 'TOO_MANY_REQUESTS'])(
      'does not call it a sign-out when the server answers %s',
      async (code) => {
        mockApi.auth.signOut.mutate.mockRejectedValue(serverAnsweredError(code));
        mockDialog.choose.mockResolvedValue('this-device');

        const result = await service.signOut();

        expect(result).toEqual({ status: 'signed-out-locally' });
        expect(mockTokenService.isSignOutPending()).toBe(true);
        const { message } = mockDialog.choose.mock.calls[0]?.[0] as { message: string };
        expect(message).toContain('The server had a problem');
        expect(message).not.toContain('online');
      },
    );

    it('counts an already-dead session (UNAUTHORIZED) as signed out', async () => {
      mockApi.auth.signOut.mutate.mockRejectedValue(serverAnsweredError('UNAUTHORIZED'));

      const result = await service.signOut();

      expect(result).toEqual({ status: 'signed-out' });
      expect(leaveForSignIn).toHaveBeenCalledWith('signed-out');
    });

    it('skips the request entirely when the browser says it is offline', async () => {
      const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      mockDialog.choose.mockResolvedValue(null);

      const result = await service.signOut();

      expect(mockApi.auth.signOut.mutate).not.toHaveBeenCalled();
      expect(mockDialog.choose).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ status: 'still-signed-in' });
      onLine.mockRestore();
    });

    it('joins a sign-out that is already in flight instead of starting a second one', async () => {
      let release: (value: unknown) => void = () => undefined;
      mockApi.auth.signOut.mutate.mockReturnValue(
        new Promise((resolve) => {
          release = resolve;
        }),
      );

      const first = service.signOut();
      const second = service.signOut();
      release({ success: true });

      expect(await first).toEqual({ status: 'signed-out' });
      expect(await second).toEqual({ status: 'signed-out' });
      expect(mockApi.auth.signOut.mutate).toHaveBeenCalledTimes(1);
    });

    it('allows a fresh attempt once the previous one has finished', async () => {
      mockApi.auth.signOut.mutate.mockResolvedValue({ success: true });

      await service.signOut();
      await service.signOut();

      expect(mockApi.auth.signOut.mutate).toHaveBeenCalledTimes(2);
    });
  });

  describe('session discard registration (REVIEW5 T1-4)', () => {
    // The bare-instance construction used by every other test in this file
    // (`Object.create(AuthService.prototype)`) skips the real constructor, so it never runs
    // `registerSessionDiscard`. These tests build a real instance through Angular DI instead, to
    // pin the actual wiring: AuthService registers a hook that nulls its own `user` signal, and
    // the 401 handlers (ErrorService, trpc-refreshlink) call it through `discardSignedInUser()`
    // because they sit below AuthService in the dependency graph and cannot reach the signal
    // directly.
    it('registers a hook at construction that nulls the in-memory user signal when invoked', () => {
      TestBed.configureTestingModule({
        providers: [
          AuthService,
          { provide: ConfirmDialogService, useValue: { choose: vi.fn() } },
          { provide: ErrorService, useValue: {} },
          { provide: Router, useValue: { navigate: vi.fn() } },
          { provide: TokenService, useValue: { getAuthToken: vi.fn(), clearAll: vi.fn() } },
        ],
      });

      const realService = TestBed.inject(AuthService);
      (realService as any).user.set(mockUser);
      expect(realService.getUser()).toEqual(mockUser);

      const areaColumns = TestBed.inject(AreaColumnsService);
      const invalidateSpy = vi.spyOn(areaColumns, 'invalidate');

      discardSignedInUser();

      expect(realService.getUser()).toBeNull();
      // Same tenant-leak risk as an explicit sign-out: the 401 path must drop the cached
      // boundary-map columns too, or a sign-in right after can read the outgoing tenant's.
      expect(invalidateSpy).toHaveBeenCalled();
    });
  });

  // Every "Viewers may not change this" on the pages reads canWrite. The bare instances above have no canWrite.
  it.each([
    [null, false],
    [{ ...mockUser, role: 'viewer' }, false],
    [{ ...mockUser, role: 'user' }, true],
    [{ ...mockUser, role: 'admin' }, true],
    [{ ...mockUser, role: 'owner' }, true],
  ])('canWrite for %o is %s', (user, allowed) => {
    TestBed.configureTestingModule({
      providers: [
        { provide: ErrorService, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn() } },
      ],
    });
    const realService = TestBed.inject(AuthService);
    (realService as any).user.set(user);

    expect(realService.canWrite()).toBe(allowed);
  });

  describe('discardSession', () => {
    it('drops local session state and navigates without asking the server', () => {
      (service as any).user.set(mockUser);

      service.discardSession();

      expect(service.getUser()).toBeNull();
      expect(mockTokenService.clearAll).toHaveBeenCalled();
      expect(leaveForSignIn).toHaveBeenCalledWith('signed-out');
      expect(mockApi.auth.signOut.mutate).not.toHaveBeenCalled();
      expect(mockAreaColumns.invalidate).toHaveBeenCalled();
    });
  });

  describe('starting clean after a session ended (ARCH-1)', () => {
    it('init() shows sign-in instead of resuming, so a 401 that keeps coming cannot reload forever', async () => {
      vi.mocked(takeSessionEndReason).mockReturnValue('expired');

      await expect(service.init()).resolves.toBeNull();

      expect(silentRefresh).not.toHaveBeenCalled();
      expect(mockApi.auth.currentUser.query).not.toHaveBeenCalled();
      expect(service.takeSessionEndReason()).toBe('expired');
      expect(service.takeSessionEndReason()).toBeNull();
    });

    it('a second sign-in in a document that already held a session starts a new document', async () => {
      mockApi.auth.signIn.mutate.mockResolvedValue({ auth_token: 'a1' });
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);
      await service.signIn({ email: 'a@b.com', password: 'pw' });
      expect(replaceDocument).not.toHaveBeenCalled();

      // The session ends without a page load, as it does when a token dies on a public page.
      (service as any).user.set(null);
      mockApi.auth.signIn.mutate.mockResolvedValue({ auth_token: 'b1' });
      void service.signIn({ email: 'b@b.com', password: 'pw' });

      await vi.waitFor(() => expect(replaceDocument).toHaveBeenCalledWith('/dashboard'));
      expect(mockTokenService.set).toHaveBeenLastCalledWith({ auth_token: 'b1' });
      expect(mockApi.auth.currentUser.query).toHaveBeenCalledTimes(1);
      expect(service.getUser()).toBeNull();
    });

    it.each([
      ['sign-in', (): Promise<unknown> => service.signIn({ email: 'b@b.com', password: 'pw' })],
      ['sign-up', (): Promise<unknown> => service.signUp({ email: 'b@b.com', password: 'pw' } as any)],
      ['a passkey sign-in', (): Promise<unknown> => service.signInWithPasskey()],
    ])('%s waits for the start-up retry of an unfinished sign-out', async (_way, start) => {
      mockTokenService.markSignOutPending();
      let finishRefresh: (token: string | null) => void = () => undefined;
      vi.mocked(silentRefresh).mockReturnValue(new Promise((resolve) => (finishRefresh = resolve)));
      mockApi.auth.signOut.mutate.mockResolvedValue({ success: true });
      const request = vi.fn().mockResolvedValue({ auth_token: 'b1' });
      mockApi.auth.signIn.mutate = mockApi.auth.signUp.mutate = request;
      mockApi.auth.verifyPasskeyAuthentication.mutate = request;
      mockApi.auth.passkeyAuthenticationOptions.query.mockResolvedValue({ options: {}, nonce: 'nonce-1' });
      vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred-1' } as any);
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      await service.init();
      const signingIn = start();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(request).not.toHaveBeenCalled();

      finishRefresh('old-account-token');
      await signingIn;

      expect(service.getUser()).toEqual(mockUser);
      expect(mockTokenService.clearAll.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[0]);
    });
  });

  describe('a start-up the server did not answer', () => {
    const failure = (code: string, httpStatus: number): TRPCClientError<any> =>
      new TRPCClientError('failed', { result: { error: { data: { code, httpStatus } } } as any });

    it('leaves the session unknown when the server refuses more requests', async () => {
      mockApi.auth.currentUser.query.mockRejectedValue(failure('TOO_MANY_REQUESTS', 429));
      expect(await service.init()).toBeNull();
      expect(service.isSessionUnknown()).toBe(true);
    });

    it('treats a refused session as signed out', async () => {
      mockApi.auth.currentUser.query.mockRejectedValue(failure('UNAUTHORIZED', 401));
      expect(await service.init()).toBeNull();
      expect(service.isSessionUnknown()).toBe(false);
    });
  });

  describe('init with an unfinished sign-out', () => {
    it('does not resume the session from the surviving refresh cookie', async () => {
      mockTokenService.markSignOutPending();
      vi.mocked(silentRefresh).mockResolvedValue(null);

      const result = await service.init();

      expect(result).toBeNull();
      expect(mockApi.auth.currentUser.query).not.toHaveBeenCalled();
    });

    it('retries the revoke in the background and clears the marker once the session has ended', async () => {
      mockTokenService.markSignOutPending();
      vi.mocked(silentRefresh).mockResolvedValue('fresh-access-token');
      mockApi.auth.signOut.mutate.mockResolvedValue({ success: true });

      await service.init();
      // The retry is deliberately not awaited by init(); let its microtasks drain.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(mockApi.auth.signOut.mutate).toHaveBeenCalledTimes(1);
      expect(mockTokenService.isSignOutPending()).toBe(false);
      expect(mockTokenService.clearAll).toHaveBeenCalled();
      expect(mockAreaColumns.invalidate).toHaveBeenCalled();
    });

    it.each([
      ['keeps the marker when the background retry still cannot reach the server', transportError(), true],
      ['keeps the marker when the server answers with a fault of its own', serverAnsweredError(), true],
      ['clears the marker when there is no session left', serverAnsweredError('UNAUTHORIZED'), false],
    ])('%s', async (_name, error, pending) => {
      mockTokenService.markSignOutPending();
      vi.mocked(silentRefresh).mockResolvedValue('fresh-access-token');
      mockApi.auth.signOut.mutate.mockRejectedValue(error);

      await service.init();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(mockTokenService.isSignOutPending()).toBe(pending);
    });
  });

  describe('avatar management', () => {
    it('uploadAvatar refuses a file the server does not accept, without sending it', async () => {
      const file = new File(['x'], 'photo.bmp', { type: 'image/bmp' });

      await expect(service.uploadAvatar(file)).rejects.toThrow('Choose a JPEG, PNG, GIF or WebP image.');
      expect(mockApi.auth.uploadAvatar.mutate).not.toHaveBeenCalled();
    });

    it('uploadAvatar strips the data-url prefix before sending, and updates the cached user', async () => {
      (service as any).user.set(mockUser);
      mockApi.auth.uploadAvatar.mutate.mockResolvedValue({ avatar_url: 'https://cdn/avatar.png' });
      const file = new File(['hello'], 'avatar.png', { type: 'image/png' });

      const result = await service.uploadAvatar(file);

      expect(mockApi.auth.uploadAvatar.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ mimeType: 'image/png', filename: 'avatar.png' }),
      );
      expect(result).toEqual({ avatar_url: 'https://cdn/avatar.png' });
      expect(service.getUser()).toEqual({ ...mockUser, avatar_url: 'https://cdn/avatar.png' });
    });

    it('deleteAvatar clears the cached avatar_url', async () => {
      (service as any).user.set({ ...mockUser, avatar_url: 'https://cdn/avatar.png' });
      mockApi.auth.deleteAvatar.mutate.mockResolvedValue({ success: true });

      const result = await service.deleteAvatar();

      expect(result).toEqual({ success: true });
      expect(service.getUser()).toEqual({ ...mockUser, avatar_url: null });
    });
  });

  describe('email/password flows', () => {
    it('cancelEmailChange refreshes the current user after the mutation', async () => {
      mockApi.auth.cancelEmailChange.mutate.mockResolvedValue({ success: true });
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      const result = await service.cancelEmailChange();

      expect(result).toEqual({ success: true });
      expect(mockApi.auth.currentUser.query).toHaveBeenCalled();
    });

    it('resetPassword forwards the code and password, opting out of the global error handler', async () => {
      mockApi.auth.resetPassword.mutate.mockResolvedValue({ success: true });

      await service.resetPassword({ code: 'abc', password: 'newpw' });

      expect(mockApi.auth.resetPassword.mutate).toHaveBeenCalledWith(
        { code: 'abc', password: 'newpw' },
        { context: { skipErrorHandler: true } },
      );
    });

    it('sendPasswordResetEmail forwards the email, opting out of the global error handler', async () => {
      mockApi.auth.sendPasswordResetEmail.mutate.mockResolvedValue({ success: true });

      await service.sendPasswordResetEmail({ email: 'a@b.com' });

      expect(mockApi.auth.sendPasswordResetEmail.mutate).toHaveBeenCalledWith(
        { email: 'a@b.com' },
        { context: { skipErrorHandler: true } },
      );
    });

    it('resendVerificationEmail forwards the email, opting out of the global error handler', async () => {
      mockApi.auth.resendVerificationEmail.mutate.mockResolvedValue({ success: true });

      await service.resendVerificationEmail('a@b.com');

      expect(mockApi.auth.resendVerificationEmail.mutate).toHaveBeenCalledWith(
        { email: 'a@b.com' },
        { context: { skipErrorHandler: true } },
      );
    });

    it('checkEmail queries passkey availability for the given email, opting out of the global error handler', async () => {
      mockApi.auth.checkEmail.query.mockResolvedValue({ hasPasskeys: true });

      const result = await service.checkEmail('a@b.com');

      expect(mockApi.auth.checkEmail.query).toHaveBeenCalledWith(
        { email: 'a@b.com' },
        { context: { skipErrorHandler: true } },
      );
      expect(result).toEqual({ hasPasskeys: true });
    });
  });

  describe('passkeys', () => {
    it('signInWithPasskey resolves the user on success', async () => {
      mockApi.auth.passkeyAuthenticationOptions.query.mockResolvedValue({ options: {}, nonce: 'nonce-1' });
      vi.mocked(startAuthentication).mockResolvedValue({ id: 'cred-1' } as any);
      mockApi.auth.verifyPasskeyAuthentication.mutate.mockResolvedValue({ auth_token: 'a1', refresh_token: 'r1' });
      mockApi.auth.currentUser.query.mockResolvedValue(mockUser);

      const result = await service.signInWithPasskey(true);

      expect(result).toEqual({ user: mockUser, cancelled: false });
    });

    it('signInWithPasskey reports cancellation when the browser prompt is dismissed', async () => {
      mockApi.auth.passkeyAuthenticationOptions.query.mockResolvedValue({ options: {}, nonce: 'nonce-1' });
      const notAllowed = new DOMException('cancelled', 'NotAllowedError');
      vi.mocked(startAuthentication).mockRejectedValue(notAllowed);

      const result = await service.signInWithPasskey();

      expect(result).toEqual({ user: null, cancelled: true });
      expect(mockApi.auth.verifyPasskeyAuthentication.mutate).not.toHaveBeenCalled();
    });

    it('signInWithPasskey rethrows unexpected errors from the browser prompt', async () => {
      mockApi.auth.passkeyAuthenticationOptions.query.mockResolvedValue({ options: {}, nonce: 'nonce-1' });
      const unexpected = new Error('boom');
      vi.mocked(startAuthentication).mockRejectedValue(unexpected);

      await expect(service.signInWithPasskey()).rejects.toBe(unexpected);
    });

    it('registerPasskey completes the registration ceremony', async () => {
      mockApi.auth.passkeyRegistrationOptions.mutate.mockResolvedValue({ challenge: 'c1' });
      vi.mocked(startRegistration).mockResolvedValue({ id: 'cred-1' } as any);
      mockApi.auth.verifyPasskeyRegistration.mutate.mockResolvedValue({ verified: true });

      const reauth = { method: 'password', password: 'pw' } as const;
      const result = await service.registerPasskey(reauth, 'My phone');

      expect(mockApi.auth.passkeyRegistrationOptions.mutate).toHaveBeenCalledWith(
        { reauth },
        { context: { skipErrorHandler: true } },
      );
      expect(mockApi.auth.verifyPasskeyRegistration.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ friendlyName: 'My phone' }),
        { context: { skipErrorHandler: true } },
      );
      expect(result).toEqual({ verified: true });
    });

    it('getPasskeyProof answers a challenge issued for that one change', async () => {
      mockApi.auth.reauthPasskeyOptions.mutate.mockResolvedValue({ challenge: 'c1' });
      const answer = { id: 'cred-1', response: { signature: 's' }, clientExtensionResults: {} };
      vi.mocked(startAuthentication).mockResolvedValue(answer as any);

      await expect(service.getPasskeyProof('change-email')).resolves.toEqual({ method: 'passkey', response: answer });

      expect(mockApi.auth.reauthPasskeyOptions.mutate).toHaveBeenCalledWith(
        { purpose: 'change-email' },
        { context: { skipErrorHandler: true } },
      );
      expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: 'c1' } });
    });
  });
});
