import { computed, inject, signal, Service } from '@angular/core';
import {
  IAuthUser,
  ReauthProofType,
  ReauthPurpose,
  WorkspaceAddressCheck,
  isAvatarImageType,
  signInInputType,
  signUpInputType,
} from '../../../../../libs/common/src';
import { AreaColumnsService } from '../services/area-columns.service';
import { TRPCService } from '../services/api/trpc-service';
import { silentRefresh } from '../services/api/trpc-refreshlink';
import { TRPCError } from '@trpc/server';
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { AuthenticationResponseJSON } from '@simplewebauthn/browser';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { claimStorageForUser } from '../services/account-scoped-storage';
import { registerSessionDiscard } from '../services/error.service';
import { getServerErrorCode, isBrowserOffline, isTemporaryFailure } from '../services/api/user-message';
import { leaveForSignIn, replaceDocument, takeSessionEndReason } from '../routing/session-end';
import type { SessionEndReason } from '../routing/session-end';

/**
 * How long to wait for the sign-out request before calling it a transport failure. The browser's
 * own timeout runs into minutes, which would leave the user looking at a menu item that appears
 * to have done nothing.
 */
const SIGN_OUT_TIMEOUT_MS = 8000;

/** What the user picked when they were told the sign-out did not reach the server. */
type FailedSignOutChoice = 'retry' | 'this-device';

/** What actually happened when the user asked to sign out. */
export type SignOutResult =
  /** The server ended the session or said that it had ended, so this browser cannot resume it. */
  | { status: 'signed-out' }
  /** The server did not end the session and the user chose to leave anyway. This browser has stopped
   *  using the session, but it stays open server-side until a later page load can finish the sign-out. */
  | { status: 'signed-out-locally' }
  /** The server did not end the session and the user chose to stay signed in. Nothing changed. */
  | { status: 'still-signed-in' };

@Service()
export class AuthService extends TRPCService {
  private readonly dialog = inject(ConfirmDialogService);
  private readonly areaColumns = inject(AreaColumnsService);
  private user = signal<IAuthUser | null>(null);
  /**
   * True for the roles that may change the workspace's records: Editors, Admins and Owners. The pages
   * hide or turn off what a Viewer may not do. The server refuses it in any case.
   */
  public readonly canWrite = computed(() => {
    const user = this.user();
    return user !== null && user.role !== 'viewer';
  });
  private signOutInFlight: Promise<SignOutResult> | null = null;
  /** The start-up retry of a sign-out an earlier visit could not finish, while it is running. */
  private pendingSignOut: Promise<void> | null = null;
  /**
   * True once any user has been loaded in this document. Stays true after the session ends, because
   * the services that loaded data for that user still hold it.
   */
  private documentHeldSession = false;
  private startupUnanswered = false;
  private sessionEndReason: SessionEndReason | null = null;

  constructor() {
    super();
    // The two places that react to a 401 (ErrorService and the tRPC refresh link) clear the tokens
    // and leave for /signin, but neither can reach this signal — they sit below this service in
    // the dependency graph. Hand them a way to null it, or the login guard reads a user who is no
    // longer signed in and bounces them straight back into the app.
    //
    // The boundary-map columns memo is cleared here too: it is keyed by campaign id (or '' when
    // none), not by tenant, so without this a sign-in that follows a session discard could build a
    // grid from the previous tenant's map labels.
    registerSessionDiscard(() => {
      this.user.set(null);
      this.areaColumns.invalidate();
    });
  }

  public async getCurrentUser(opts?: { silent?: boolean }) {
    return (await this.requestCurrentUser(opts).catch(() => null)) as IAuthUser;
  }

  /** As {@link getCurrentUser}, but a failed request is thrown rather than returned as "no user". */
  private async requestCurrentUser(opts?: { silent?: boolean }): Promise<IAuthUser> {
    // The startup probe (init) passes silent: it swallows failures into `null` and lets the route
    // guards decide who gets in. A guest's UNAUTHORIZED here is a normal answer, not a toast-worthy
    // error — without this, every cold load of a public page (e.g. a password-reset link) flashes an
    // "unauthorized" toast.
    const request = opts?.silent
      ? (
          this.api.auth.currentUser.query as unknown as (
            input: undefined,
            o: { context: { skipErrorHandler: boolean } },
          ) => Promise<IAuthUser>
        )(undefined, { context: { skipErrorHandler: true } })
      : this.api.auth.currentUser.query();
    const user = (await request) as IAuthUser;
    if (user) {
      claimStorageForUser(user.id);
      this.documentHeldSession = true;
      this.user.set(user);
    }
    return user;
  }

  /**
   * Asks the server whether this session has ended. False when no answer came: a dropped connection
   * says nothing about the session.
   */
  public async hasSessionEnded(): Promise<boolean> {
    try {
      return !(await this.requestCurrentUser());
    } catch (err) {
      return !isTemporaryFailure(err);
    }
  }

  public getUser(): IAuthUser | null {
    return this.user();
  }

  public getUserSignal() {
    return this.user;
  }

  /**
   * True when the page loaded without an answer about the session: the server was unreachable, broken
   * or refusing more requests. The visitor may well be signed in, so they must not be sent to sign in.
   */
  public isSessionUnknown(): boolean {
    return this.startupUnanswered && !this.user();
  }

  public async init(): Promise<IAuthUser | null> {
    this.sessionEndReason = takeSessionEndReason();

    // A sign-out this browser started never reached the server, so the refresh cookie is still
    // here. Minting an access token from it would silently put the user back in the application
    // they believed they had left. Finish the sign-out instead, in the background so a device
    // that is still offline does not hold up start-up.
    if (this.tokenService.isSignOutPending()) {
      this.pendingSignOut = this.completePendingSignOut();
      return null;
    }

    // This document exists because the previous one ended its session. Show the sign-in page and
    // do not try the refresh cookie: if it still worked while some request kept answering 401,
    // resuming here would load the app, end the session again and reload without end.
    if (this.sessionEndReason) return null;

    // Cold load: the in-memory access token is gone. Re-mint one from the HttpOnly refresh cookie
    // before asking who the user is, so a page reload doesn't look like a sign-out (SECURITY-REVIEW 2.1).
    let unanswered = false;
    const note = (err: unknown): void => {
      if (isTemporaryFailure(err)) unanswered = true;
    };
    await silentRefresh(this.tokenService, note);
    const user = await this.requestCurrentUser({ silent: true }).catch((err: unknown) => {
      note(err);
      return null;
    });
    this.startupUnanswered = !user && unanswered;
    return user;
  }

  /** Why the previous page load ended, for the sign-in page to explain. Answers once. */
  public takeSessionEndReason(): SessionEndReason | null {
    const reason = this.sessionEndReason;
    this.sessionEndReason = null;
    return reason;
  }

  public async uploadAvatar(file: File): Promise<{ avatar_url: string }> {
    const mimeType = file.type;
    if (!isAvatarImageType(mimeType)) throw new Error('Choose a JPEG, PNG, GIF or WebP image.');
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        // Strip the data URL prefix (e.g. "data:image/jpeg;base64,")
        resolve(result.split(',')[1]!);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

    const res = (await this.api.auth.uploadAvatar.mutate({
      dataBase64,
      mimeType,
      filename: file.name,
    })) as { avatar_url: string };

    const current = this.user();
    if (current) {
      this.user.set({
        ...current,
        avatar_url: res.avatar_url,
      });
    }

    return res;
  }

  public async deleteAvatar(): Promise<{ success: boolean }> {
    const res = (await this.api.auth.deleteAvatar.mutate()) as { success: boolean };

    const current = this.user();
    if (current) {
      this.user.set({
        ...current,
        avatar_url: null,
      });
    }

    return res;
  }

  public async cancelEmailChange() {
    const response = await this.api.auth.cancelEmailChange.mutate();
    await this.getCurrentUser();
    return response;
  }

  public resetPassword(input: { code: string; password: string }) {
    // The new-password page owns the error UX for this call.
    return this.api.auth.resetPassword.mutate(input, {
      context: { skipErrorHandler: true },
    });
  }

  public sendPasswordResetEmail(input: { email: string }) {
    // The reset-password page owns the error UX for this call.
    return this.api.auth.sendPasswordResetEmail.mutate(input, {
      context: { skipErrorHandler: true },
    });
  }

  public async signIn(
    input: signInInputType & { rememberMe?: boolean },
  ): Promise<{ requires2FA: boolean; email?: string; user?: IAuthUser | null }> {
    await this.pendingSignOut;
    const response = await this.api.auth.signIn.mutate(input, {
      context: { skipErrorHandler: true },
    });

    if ('requires2FA' in response) {
      return { requires2FA: true, email: response.email };
    }

    const user = await this.updateTokensAndGetCurrentUser(response);
    if (user?.tenant_deletion_scheduled_at) {
      void this.router.navigate(['/cancel-deletion']);
    } else if (user?.tenant_paused_at) {
      void this.router.navigate(['/resume-account']);
    }
    return { requires2FA: false, user };
  }

  public async verify2FA(input: { email: string; code: string; rememberMe?: boolean }) {
    const token = await this.api.auth.verify2FA.mutate(input, {
      context: { skipErrorHandler: true },
    });
    const user = await this.updateTokensAndGetCurrentUser(token);
    if ((user as IAuthUser | null)?.tenant_deletion_scheduled_at) {
      void this.router.navigate(['/cancel-deletion']);
    } else if ((user as IAuthUser | null)?.tenant_paused_at) {
      void this.router.navigate(['/resume-account']);
    }
    return user;
  }

  /**
   * Sign out, and only tell the user they are signed out if the server ended the session.
   *
   * The refresh cookie is HttpOnly, so this one request is the only thing that can clear it and
   * revoke the session row. If it never arrives (offline, DNS failure, timeout, CORS rejection, an
   * edge error short of the application) then dropping the in-memory access token and navigating
   * to /signin would be a lie: the next cold load mints a fresh access token from the surviving
   * cookie with no user action at all. So a request that never got an answer is treated as a
   * failure — no navigation, and the user is asked what they want to do.
   *
   * An error answer is a failure too: the server clears the cookie only after it has ended the
   * session. The exception is UNAUTHORIZED, which says that there is no session left to end.
   */
  public signOut(): Promise<SignOutResult> {
    // One attempt at a time. An unreachable server keeps this pending until it times out, and a
    // user clicking the menu item again should join that attempt rather than start a second one.
    this.signOutInFlight ??= this.runSignOut();
    return this.signOutInFlight;
  }

  /**
   * Drop this browser's session state without asking the server to do anything, and load the
   * sign-in page as a new document so no data loaded for this account stays in memory.
   *
   * For callers that already know the session is gone (the server said so), never for a
   * user-initiated sign-out — it makes no claim about the server and revokes nothing.
   */
  public discardSession(reason: SessionEndReason = 'signed-out'): void {
    this.user.set(null);
    this.tokenService.clearAll();
    // Same tenant-leak risk as the 401 path above: a sign-in right after this must not see the
    // outgoing tenant's cached boundary-map columns.
    this.areaColumns.invalidate();
    leaveForSignIn(reason);
  }

  private async runSignOut(): Promise<SignOutResult> {
    // Another tab may already have left a sign-out unfinished. Read before this attempt sets the marker.
    const unfinishedBefore = this.tokenService.isSignOutPending();
    try {
      for (;;) {
        const attempt = await this.requestSignOut();
        if (attempt.ok) return this.finishSignOut();

        console.error('Sign out did not go through:', attempt.error);
        const choice = await this.askAfterFailedSignOut(attempt.error);
        if (choice === 'retry') continue;
        if (choice === 'this-device') return this.signOutOnThisDeviceOnly();
        // The user took this sign-out back, so the next start must not finish it. If another dialog replaced
        // the question, the dialog service answered it, not the user, and the marker stays.
        const replaced = this.dialog.isOpenSignal();
        if (!unfinishedBefore && !replaced) this.tokenService.clearSignOutPending();
        return { status: 'still-signed-in' };
      }
    } finally {
      // Released here rather than at the call site so every exit path frees it. `signOut()` has
      // already stored the promise by the time this runs: the first `await` above handed control
      // back to it.
      this.signOutInFlight = null;
    }
  }

  private async requestSignOut(): Promise<{ ok: true } | { ok: false; error: unknown }> {
    // Recorded BEFORE the request goes out. If the tab is closed while it is in flight, no code
    // here gets to run again and the refresh cookie only the server can clear is still in the
    // browser. This marker makes the next start of the app finish the sign-out (see `init`).
    this.tokenService.markSignOutPending();

    // The browser already knows there is no connection. Do not make the user wait out a timeout
    // for a request that cannot go anywhere.
    if (isBrowserOffline()) return { ok: false, error: new Error('The browser reports it is offline.') };

    try {
      await this.api.auth.signOut.mutate(undefined, {
        context: { skipErrorHandler: true },
        signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS),
      });
      return { ok: true };
    } catch (error) {
      return hasNoSessionLeft(error) ? { ok: true } : { ok: false, error };
    }
  }

  private finishSignOut(): SignOutResult {
    this.tokenService.clearSignOutPending();
    this.discardSession();
    return { status: 'signed-out' };
  }

  private askAfterFailedSignOut(error: unknown): Promise<FailedSignOutChoice | null> {
    const answered = getServerErrorCode(error) !== null;
    const lead = isBrowserOffline()
      ? 'You are offline, so the sign-out never reached the server.'
      : answered
        ? 'The server had a problem, so the sign-out did not go through.'
        : 'The app could not reach the server, so the sign-out did not go through.';
    const next = answered ? 'Try again in a minute.' : 'Try again once you are back online.';
    const finish = answered ? 'when you next open it' : 'as soon as this device reconnects';

    return this.dialog.choose<FailedSignOutChoice>({
      title: 'You are still signed in',
      message:
        `${lead} Closing a session is something only the server can do, so we have not signed you out.\n\n` +
        `${next} If you have to leave this computer now, choose "Sign out on this device". The app locks you ` +
        `out here straight away and finishes signing you out from the server ${finish}. On a shared computer, ` +
        'change your password afterwards to close the session immediately.',
      variant: 'warning',
      choices: [
        { label: 'Try again', value: 'retry', variant: 'info' },
        { label: 'Sign out on this device', value: 'this-device' },
      ],
      cancelText: 'Stay signed in',
      allowBackdropClose: false,
    });
  }

  private signOutOnThisDeviceOnly(): SignOutResult {
    // The refresh cookie is HttpOnly: JavaScript cannot delete it, and the server that can is
    // exactly what we cannot reach. The pending marker set in `requestSignOut` is deliberately
    // left in place, so this browser will not resume the session and the next start retries the
    // revoke.
    this.discardSession('signed-out-on-device');
    return { status: 'signed-out-locally' };
  }

  /**
   * Finish a sign-out that an earlier visit could not complete. Runs in the background at start-up.
   *
   * The in-memory access token is gone on a cold load, so the session has to be re-opened long
   * enough to revoke it. The pending marker is cleared only when the session has ended; leaving it
   * set costs nothing, because signing in clears it and there is nothing else it blocks.
   *
   * Sign-in waits for this to finish. Run side by side, the revoke could close the session the next
   * person had just opened, or leave them holding the previous account's access token.
   */
  private async completePendingSignOut(): Promise<void> {
    try {
      const token = await silentRefresh(this.tokenService);
      // No token means either the cookie is already dead (nothing left to revoke) or this device
      // is still offline. Both say "try again next start", and neither is worth a message.
      if (!token) return;

      await this.api.auth.signOut.mutate(undefined, {
        context: { skipErrorHandler: true },
        signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS),
      });
      this.tokenService.clearSignOutPending();
    } catch (error) {
      if (hasNoSessionLeft(error)) this.tokenService.clearSignOutPending();
    } finally {
      this.user.set(null);
      this.tokenService.clearAll();
      this.areaColumns.invalidate();
    }
  }

  /** The public key of the sign-up bot check, or null when that check is off. */
  public async signUpBotCheckKey(): Promise<string | null> {
    return (await this.api.auth.signUpBotCheck.query()).site_key;
  }

  /**
   * Create a workspace.
   *
   * During the closed beta the backend holds new workspaces for approval and deliberately
   * issues no session, so there is nothing to sign in with: `approvalPending` is returned and
   * the caller sends the user to the waitlist screen instead of the dashboard.
   */
  public async signUp(input: signUpInputType): Promise<{ user: IAuthUser | null; approvalPending: boolean }> {
    await this.pendingSignOut;
    const result = await this.api.auth.signUp.mutate(input);
    if ((result as { approval_pending?: boolean }).approval_pending) {
      return { user: null, approvalPending: true };
    }
    const user = await this.updateTokensAndGetCurrentUser(result);
    return { user: user as IAuthUser | null, approvalPending: false };
  }

  public verifyEmail(input: { code: string }): Promise<{ success: boolean }> {
    return this.api.auth.verifyEmail.mutate(input) as Promise<{ success: boolean }>;
  }

  public resendVerificationEmail(email: string): Promise<{ success: boolean }> {
    // Callers toast their own success/failure (and handle rate-limit countdowns).
    return this.api.auth.resendVerificationEmail.mutate({ email }, { context: { skipErrorHandler: true } }) as Promise<{
      success: boolean;
    }>;
  }

  /** Whether a new workspace could take this address. The sign-up page shows the answer under the box. */
  public checkWorkspaceAddress(slug: string): Promise<WorkspaceAddressCheck> {
    return this.api.auth.checkWorkspaceAddress.query({ slug }, { context: { skipErrorHandler: true } });
  }

  public checkEmail(email: string): Promise<{ hasPasskeys: boolean }> {
    // The sign-in page silently falls back to the password step if this fails —
    // a global error toast here would be noise.
    return this.api.auth.checkEmail.query({ email }, { context: { skipErrorHandler: true } }) as Promise<{
      hasPasskeys: boolean;
    }>;
  }

  public async signInWithPasskey(rememberMe?: boolean): Promise<{ user: IAuthUser | null; cancelled: boolean }> {
    await this.pendingSignOut;
    const { options, nonce } = await this.api.auth.passkeyAuthenticationOptions.query();
    let response: AuthenticationResponseJSON;
    try {
      response = await startAuthentication({ optionsJSON: options });
    } catch (err) {
      if (err instanceof Error && err.name === 'NotAllowedError') return { user: null, cancelled: true };
      throw err;
    }
    const token = await this.api.auth.verifyPasskeyAuthentication.mutate(
      { response: passkeyResponseInput(response), nonce, rememberMe },
      { context: { skipErrorHandler: true } },
    );
    const user = await this.updateTokensAndGetCurrentUser(token);
    if (user?.tenant_deletion_scheduled_at) {
      void this.router.navigate(['/cancel-deletion']);
    } else if (user?.tenant_paused_at) {
      void this.router.navigate(['/resume-account']);
    }
    return { user, cancelled: false };
  }

  /** Add a passkey. The server refuses unless `reauth` proves the account holder is present. */
  public async registerPasskey(reauth: ReauthProofType, friendlyName?: string): Promise<{ verified: boolean }> {
    const options = await this.api.auth.passkeyRegistrationOptions.mutate(
      { reauth },
      { context: { skipErrorHandler: true } },
    );
    const response = await startRegistration({ optionsJSON: options });
    return (await this.api.auth.verifyPasskeyRegistration.mutate(
      {
        // Copied for the same reason as in passkeyResponseInput.
        response: {
          ...response,
          response: { ...response.response },
          clientExtensionResults: { ...response.clientExtensionResults },
        },
        friendlyName,
      },
      { context: { skipErrorHandler: true } },
    )) as { verified: boolean };
  }

  /** Whether this browser can use passkeys and this account has one. False when that can't be found out. */
  public async canUsePasskey(): Promise<boolean> {
    if (!browserSupportsWebAuthn()) return false;
    try {
      const passkeys = await this.api.auth.listPasskeys.query(undefined, { context: { skipErrorHandler: true } });
      return passkeys.length > 0;
    } catch {
      return false;
    }
  }

  /** Ask for a passkey as proof for one protected change. */
  public async getPasskeyProof(purpose: ReauthPurpose): Promise<ReauthProofType> {
    const options = await this.api.auth.reauthPasskeyOptions.mutate(
      { purpose },
      { context: { skipErrorHandler: true } },
    );
    const response = await startAuthentication({ optionsJSON: options });
    return {
      method: 'passkey',
      response: passkeyResponseInput(response),
    };
  }

  /** `context`: `{ skipErrorHandler: true }` for a page that shows a failure itself. */
  public listPasskeys(context?: { skipErrorHandler: boolean }) {
    return this.api.auth.listPasskeys.query(undefined, context ? { context } : {});
  }

  public deletePasskey(id: string) {
    return this.api.auth.deletePasskey.mutate({ id });
  }

  public dismissPasskeyPrompt() {
    return this.api.auth.dismissPasskeyPrompt.mutate();
  }

  public updatePasskeyName(id: string, friendlyName: string) {
    return this.api.auth.updatePasskeyName.mutate({ id, friendlyName });
  }

  /** This user's own signed-in devices. Carries no session id and no refresh token. */
  public listSessions() {
    return this.api.auth.listSessions.query();
  }

  /** End one session by its row id. The server re-checks that it belongs to this user. */
  public revokeSession(id: string) {
    return this.api.auth.revokeSession.mutate({ id });
  }

  /** End every session except this browser's. */
  public revokeOtherSessions() {
    return this.api.auth.revokeOtherSessions.mutate();
  }

  private async updateTokensAndGetCurrentUser(token: { auth_token?: string | null } | TRPCError) {
    if (!token || token instanceof TRPCError) {
      throw token;
    }
    // Only the access token comes back in the body now; the refresh token is set as an HttpOnly
    // cookie by the server (SECURITY-REVIEW 2.1).
    this.tokenService.set(token);
    if (this.documentHeldSession) {
      // An earlier session ended without a page load (it ended on a public page, for example), so
      // its data is still in memory. Start the new session in a new document, which resumes from
      // the refresh cookie just set. Nothing may run on in this one, so this never resolves.
      replaceDocument('/dashboard');
      return new Promise<never>(() => undefined);
    }
    return this.getCurrentUser();
  }
}

/**
 * A passkey answer as the server's input type. That type accepts extra fields, and the browser library's
 * interfaces are only assignable to it as copied objects.
 */
function passkeyResponseInput(answer: AuthenticationResponseJSON) {
  return {
    ...answer,
    response: { ...answer.response },
    clientExtensionResults: { ...answer.clientExtensionResults },
  };
}

/**
 * True when a failed sign-out means that there was no session left to end. Every other failure, with or
 * without an answer from the server, leaves the refresh cookie and a usable session in the browser.
 */
function hasNoSessionLeft(error: unknown): boolean {
  return getServerErrorCode(error) === 'UNAUTHORIZED';
}
