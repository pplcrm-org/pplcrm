import { randomInt, timingSafeEqual } from 'crypto';
import { createSigner } from 'fast-jwt';
import type { Transaction } from 'kysely';
import { MFA_REQUIRED_SETTING_KEY } from '../../../../../../../libs/common/src';
import type { IAuthKeyPayload, signInInputType } from '../../../../../../../libs/common/src';
import type { AuthUsersType, Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import {
  AppError,
  BadRequestError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  ServerMisconfigError,
  UnauthorizedError,
} from '../../../errors/app-errors';
import { html } from '../../../lib/html-escape';
import { verifyPasswordConstantTime } from '../../../lib/password-hash';
import { assertSignInAttemptsRemaining, clearSignInAttempts, recordFailedSignIn } from '../../../lib/signin-attempts';
import { generateToken, hashToken } from '../../../lib/token-hash';
import { assertTenantApprovedForSignIn } from '../tenant-approval';
import type { ActiveSessionRow } from '../repositories/sessions.repo';
import {
  IDLE_TIMEOUT_MS,
  ROTATION_REUSE_GRACE_MS,
  REMEMBER_ME_EXPIRY_MS,
  SESSION_EXPIRY_MS,
  MAX_2FA_ATTEMPTS,
} from '../auth-constants';
import { AuthServiceBase } from './auth-service-base';

/** Signing in, the two-factor step, token renewal and the user's own sessions. */
export class AuthSessionService extends AuthServiceBase {
  /**
   * Issue a fresh access token from the refresh token alone (delivered via the HttpOnly cookie,
   * SECURITY-REVIEW.md 2.1). It deliberately does NOT require the (possibly gone) access token, so
   * the client can silently re-auth on a cold page load using only the cookie. The refresh token is
   * the sole authenticator here, and it's rotated on every use.
   */
  public async renewAuthToken(refreshToken: string | undefined) {
    if (!refreshToken) {
      throw new UnauthorizedError();
    }
    try {
      const refreshHash = hashToken(refreshToken);

      // Resolve the session by the refresh token hash. Cross-tenant by design — the refresh token
      // itself identifies which session (and therefore tenant) this is. Rotated sessions are
      // accepted here (their reuse window is checked below) so concurrent renewals replaying the
      // same cookie don't strand a tab.
      // eslint-disable-next-line local/no-unscoped-db-query
      const session = await this.sessions.db
        .selectFrom('sessions')
        .select([
          'id',
          'user_id',
          'tenant_id',
          'session_id',
          'expires_at',
          'last_used_at',
          'status',
          'ip_address',
          'user_agent',
        ])
        .where('refresh_token', '=', refreshHash)
        .where('status', 'in', ['active', 'rotated'])
        .executeTakeFirst();

      if (!session) {
        throw new UnauthorizedError();
      }

      const now = new Date();

      // A rotated session's refresh token stays honored for a short reuse window so concurrent
      // renewals (two tabs cold-loading with the same cookie, or a rotation response lost to a
      // dev-server restart) succeed instead of signing a tab out. Beyond the window, a replay is
      // treated as a stolen/reused token. `last_used_at` was stamped at rotation time by
      // markRotatedBySessionHash, so here it is the rotation timestamp.
      if (session.status === 'rotated') {
        const rotatedAgoMs = session.last_used_at ? now.getTime() - session.last_used_at.getTime() : Infinity;
        if (rotatedAgoMs > ROTATION_REUSE_GRACE_MS) {
          throw new UnauthorizedError();
        }
      }

      if (session.expires_at && session.expires_at < now) {
        throw new UnauthorizedError('Your session has expired. Sign in again.');
      }

      if (session.last_used_at) {
        const idleMs = now.getTime() - session.last_used_at.getTime();
        if (idleMs > IDLE_TIMEOUT_MS) {
          throw new UnauthorizedError('You were signed out because you were inactive. Sign in again.');
        }
      }

      // The JWT carries the user's display name; pull it from the account (scoped to the session's
      // tenant) since we no longer have the old token to read it from.
      const user = await this.getRepo()
        .db.selectFrom('authusers')
        .select(['first_name'])
        .where('id', '=', session.user_id)
        .where('tenant_id', '=', session.tenant_id)
        .executeTakeFirst();

      if (!user) {
        throw new UnauthorizedError();
      }

      // suspendTenant deletes the sessions, but a renewal that read its session row just before
      // that would otherwise write a new one just after.
      await assertTenantApprovedForSignIn(String(session.tenant_id));

      // Rotate: mint a new session/refresh pair (preserving the original absolute expiry). The old
      // session is marked rotated rather than deleted: the auth gates stop accepting it
      // immediately, but its refresh token remains replayable within ROTATION_REUSE_GRACE_MS (see
      // above) so a sibling tab holding the same cookie can still re-auth. Access tokens that
      // still reference it recover via the client's refresh-and-retry on UNAUTHORIZED.
      return await this.sessions.transaction().execute(async (trx) => {
        const tokens = await this.createTokens(
          {
            user_id: String(session.user_id),
            tenant_id: String(session.tenant_id),
            name: user.first_name ?? '',
            existingExpiresAt: session.expires_at ?? null,
            // The device and address of the sign-in, not of this request: the two-factor check skips its
            // code for an address with an active session, and only a sign-in may add one.
            ipAddress: session.ip_address ?? undefined,
            userAgent: session.user_agent ?? undefined,
          },
          trx,
        );
        // createTokens has locked the user's row. A password reset or a change of email address that
        // finished since the session was read above has deleted it, and it must not live on in a new one.
        if (!(await this.sessions.existsById(String(session.id), String(session.tenant_id), trx))) {
          throw new UnauthorizedError();
        }
        if (session.status === 'active') {
          await this.sessions.markRotatedBySessionHash(session.session_id, String(session.tenant_id), trx);
        }
        // Sweep this user's rotated sessions whose reuse window has passed — they're inert.
        await this.sessions.deleteRotatedBefore(
          String(session.user_id),
          String(session.tenant_id),
          new Date(now.getTime() - ROTATION_REUSE_GRACE_MS),
          trx,
        );
        return tokens;
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      // Not UNAUTHORIZED: the client signs the user out on that, and a failed query says nothing
      // about the session.
      throw new InternalError(undefined, undefined, { cause: err });
    }
  }

  public async signIn(input: signInInputType, ipAddress?: string, userAgent?: string) {
    const email = input.email.toLowerCase();

    // SECURITY (M1): the only sign-in limit was per-IP, so a botnet spreading attempts
    // across addresses faced no ceiling at all against one known email. This counter is
    // keyed on the ACCOUNT and is durable (shared across replicas, survives deploys).
    //
    // The check runs before the lookup and the message is the generic sign-in error, so
    // "locked" and "wrong password" stay indistinguishable — a lockout that announces
    // itself is an enumeration oracle in its own right.
    const priorFailures = await assertSignInAttemptsRemaining(email);

    const user = await this.getUserByEmailOrNull(email);

    // Always run a password verification — against a dummy hash when the account does not exist —
    // so a non-existent email and a wrong password cost the same and fail with the same 401. This
    // closes the enumeration oracle: previously an unknown email threw NotFoundError (404) and
    // returned faster (no argon2), distinguishing registered emails despite the generic message.
    const valid = await verifyPasswordConstantTime(input.password, user?.password);
    if (!user || !valid) {
      await recordFailedSignIn(email);
      throw new UnauthorizedError();
    }

    // A correct password clears the counter, so an ordinary user who mistypes a few times
    // then succeeds is never left locked out.
    await clearSignInAttempts(email, priorFailures);

    // Checked before the verified/deletion branches: a deactivated account must not receive
    // "verify your email" guidance, and signing in must NOT auto-restore it (that shortcut is
    // only for self-scheduled deletion below).
    if (user.deactivated_at) {
      throw new ForbiddenError('This account has been deactivated. Contact an administrator to restore access.');
    }

    if (!user.verified) {
      throw new ForbiddenError(
        'Your email address is not verified yet. Check your inbox (and spam folder) for a verification link.',
      );
    }

    // Tenant-wide MFA enforcement: when enabled, every user gets the email-OTP challenge on a new
    // device/location, even if they never individually enabled two-factor auth.
    const tenantMfaRequired = (await this.getTenantSetting(user.tenant_id, MFA_REQUIRED_SETTING_KEY)) === true;
    const requires2FA =
      (user.two_factor_enabled || tenantMfaRequired) &&
      (await this.isNewDeviceOrLocation(String(user.id), ipAddress, userAgent));

    if (requires2FA) {
      const otpCode = randomInt(100000, 1000000).toString();
      await this.getRepo()
        .db.updateTable('authusers')
        .set({
          // Store only the hash; the plaintext OTP is emailed to the user.
          two_factor_code: hashToken(otpCode),
          two_factor_expires_at: new Date(Date.now() + 5 * 60 * 1000),
          // Reset the failed-attempt counter for this fresh challenge.
          two_factor_attempts: 0,
        })
        .where('id', '=', user.id)
        .execute();

      await this.mailService.sendMail({
        to: user.email,
        tenant_id: user.tenant_id ? String(user.tenant_id) : null,
        subject: 'Your pplCRM sign-in code',
        text: `Your sign-in verification code is ${otpCode}. It expires in 5 minutes.`,
        html: html`<h2>Your sign-in code</h2>
          <p>Use the 6-digit code below to finish signing in. It is valid for 5 minutes.</p>
          <div class="otp-container">
            <span class="otp-code">${otpCode}</span>
          </div>
          <p class="warning">If you did not try to sign in, please secure your account immediately.</p>`,
      });

      return { requires2FA: true, email: user.email };
    }

    if (!(await this.restoreScheduledAccount(user))) throw new UnauthorizedError();

    // Suspension and closed beta: last check before a session exists, so a refused workspace never
    // holds a token. Runs after the credential checks so it cannot be used to probe which
    // organizations have signed up.
    await assertTenantApprovedForSignIn(user.tenant_id ? String(user.tenant_id) : null);

    return this.createTokens({
      user_id: String(user.id),
      tenant_id: String(user.tenant_id),
      name: user.first_name ?? '',
      ipAddress,
      userAgent,
      rememberMe: input.rememberMe,
    });
  }

  public async signOut(auth: IAuthKeyPayload | null) {
    if (!auth?.session_id) {
      return null;
    }
    return this.sessions.deleteBySessionId(auth.session_id);
  }

  /**
   * The caller's own signed-in devices. Scoped to this user in this workspace — never the
   * workspace's sessions and never another user's — and stripped of both credential columns
   * before it leaves the repository.
   */
  public async listSessions(auth: IAuthKeyPayload): Promise<ActiveSessionRow[]> {
    return this.sessions.getActiveByUserId(auth.user_id, auth.tenant_id, hashToken(auth.session_id));
  }

  /**
   * Revoke one session by its row id.
   *
   * The row id is a sequence value, so it is guessable — authorisation here comes from an explicit
   * ownership check, not from the identifier being hard to find. Returns whether the row revoked
   * was the caller's own, so the transport layer can clear the refresh cookie in that case.
   */
  public async revokeSession(auth: IAuthKeyPayload, id: string): Promise<{ success: true; was_current: boolean }> {
    return this.sessions.transaction().execute(async (trx) => {
      await this.getRepo().lockForEndingSessions({ user_id: auth.user_id, tenant_id: auth.tenant_id }, trx);

      const row = await this.sessions.getOwnershipById(id, auth.tenant_id, hashToken(auth.session_id), trx);
      if (!row) {
        throw new NotFoundError('That session no longer exists.');
      }
      if (String(row.user_id) !== String(auth.user_id)) {
        // FORBIDDEN, never UNAUTHORIZED. The client force-signs-the-user-out on a 401, and this
        // caller is signed in perfectly well — they simply do not own this row.
        throw new ForbiddenError('You can only sign out your own sessions.');
      }

      const deleted = await this.sessions.deleteByIdForUser(id, auth.user_id, auth.tenant_id, trx);
      if (deleted === 0) {
        // Lost a race with another revoke, a sign-out, or the session expiring.
        throw new NotFoundError('That session no longer exists.');
      }
      return { success: true as const, was_current: row.is_current === true };
    });
  }

  /**
   * Revoke every session this user has except the one making the request — the "I lost a device"
   * action. Returns how many were ended so the screen can say so.
   */
  public async revokeOtherSessions(auth: IAuthKeyPayload): Promise<{ revoked: number }> {
    return this.sessions.transaction().execute(async (trx) => {
      await this.getRepo().lockForEndingSessions({ user_id: auth.user_id, tenant_id: auth.tenant_id }, trx);
      const keep = hashToken(auth.session_id);
      return { revoked: await this.sessions.deleteOthersByUserId(auth.user_id, auth.tenant_id, keep, trx) };
    });
  }

  /**
   * Signing in cancels a scheduled deletion of the account, as the deletion email promises, and an email
   * confirms it. The email is queued, so that a failing mail service does not stop the sign-in. False
   * means the daily deletion job has erased the account since `user` was read; it then has no account
   * to sign in to.
   */
  private async restoreScheduledAccount(user: AuthUsersType): Promise<boolean> {
    if (!user.deletion_scheduled_at) return true;
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const account = { user_id: String(user.id), tenant_id: String(user.tenant_id) };
        if (!(await this.getRepo().cancelScheduledDeletion(account, trx))) return false;

        await this.mailService.enqueueMail(
          {
            to: user.email,
            tenant_id: account.tenant_id,
            subject: 'Your account has been restored',
            text: `Welcome back! Your request to delete your account has been canceled, and your account is fully restored.`,
            html: `<h2>Account restored</h2>
<p>Welcome back! Your request to delete your account has been canceled, and your account is fully restored.</p>`,
          },
          trx,
        );
        return true;
      });
  }

  public async verify2FA(email: string, code: string, ipAddress?: string, userAgent?: string, rememberMe?: boolean) {
    // Do not reveal whether the email is registered: an unknown account fails with the same
    // "Invalid verification code" as a wrong code, not a distinct 404. (A user with no active
    // challenge already has a null stored code and hits the same failure below.)
    const user = await this.getUserByEmailOrNull(email.toLowerCase());
    if (!user) {
      throw new BadRequestError('That code is not correct. Check it and try again.');
    }

    // The OTP is stored hashed; hash the input and compare with a timing-safe
    // equality to eliminate the brute-force side-channel.
    const storedCode = user.two_factor_code ?? '';
    const inputHash = code ? hashToken(String(code)) : '';
    const codeMatch =
      storedCode.length > 0 &&
      storedCode.length === inputHash.length &&
      timingSafeEqual(Buffer.from(storedCode), Buffer.from(inputHash));
    if (!codeMatch) {
      // Per-account brute-force cap: after too many wrong guesses, invalidate the
      // OTP entirely so it can't be ground down within its validity window — the
      // user must sign in again to receive a fresh code.
      const cancelled =
        storedCode.length > 0 &&
        (await this.getRepo().countWrongTwoFactorCode({
          user_id: String(user.id),
          tenant_id: String(user.tenant_id),
          code_hash: storedCode,
          limit: MAX_2FA_ATTEMPTS,
        }));
      if (cancelled) {
        throw new BadRequestError('Too many incorrect codes. Sign in again to get a new code.');
      }
      throw new BadRequestError('That code is not correct. Check it and try again.');
    }

    if (user.deactivated_at) {
      throw new ForbiddenError('This account has been deactivated. Contact an administrator to restore access.');
    }

    if (!user.verified) {
      throw new ForbiddenError(
        'Your email address is not verified yet. Check your inbox (and spam folder) for a verification link.',
      );
    }

    if (!user.two_factor_expires_at || (user.two_factor_expires_at as unknown as Date).getTime() < Date.now()) {
      throw new BadRequestError('That code has expired. Sign in again to get a new one.');
    }

    // Attempts at the same moment were all compared with the code above. Only one may use it, and none
    // after the wrong ones have reached the limit.
    const consumed = await this.getRepo().consumeTwoFactorCode({
      user_id: String(user.id),
      tenant_id: String(user.tenant_id),
      code_hash: storedCode,
    });
    if (!consumed) throw new BadRequestError('That code is not correct. Check it and try again.');

    if (!(await this.restoreScheduledAccount(user)))
      throw new BadRequestError('That code is not correct. Check it and try again.');

    // Same suspension and beta gate as signIn — 2FA is the second half of a sign-in, and this is
    // where that path actually mints the session.
    await assertTenantApprovedForSignIn(user.tenant_id ? String(user.tenant_id) : null);

    return this.createTokens({
      user_id: String(user.id),
      tenant_id: String(user.tenant_id),
      name: user.first_name ?? '',
      ipAddress,
      userAgent,
      rememberMe,
    });
  }

  /**
   * Writes the session of a sign-in or a renewal. Refuses a user who was deactivated or deleted since
   * the caller checked the account.
   */
  public async createTokens(
    input: {
      user_id: string;
      tenant_id: string;
      name: string;
      oldSession?: string;
      ipAddress?: string;
      userAgent?: string;
      rememberMe?: boolean;
      existingExpiresAt?: Date | null;
    },
    trx?: Transaction<Models>,
  ): Promise<{ auth_token: string; refresh_token: string; refresh_expires_at: Date | null }> {
    if (!trx) return this.sessions.transaction().execute((own) => this.createTokens(input, own));

    const mayHaveSession = await this.getRepo().lockForNewSession(
      { user_id: input.user_id, tenant_id: input.tenant_id },
      trx,
    );
    if (!mayHaveSession) throw new UnauthorizedError();

    // Delete the old session
    if (input.oldSession) await this.sessions.deleteBySessionId(input.oldSession, trx);

    // Generate plaintext tokens — only their hashes are persisted in the DB.
    const plainSessionId = generateToken();
    const plainRefreshToken = generateToken();

    const now = new Date();
    const expiresAt =
      input.existingExpiresAt !== undefined
        ? input.existingExpiresAt // renewal: preserve original absolute expiry
        : new Date(now.getTime() + (input.rememberMe ? REMEMBER_ME_EXPIRY_MS : SESSION_EXPIRY_MS));

    const row = {
      user_id: input.user_id,
      tenant_id: input.tenant_id,
      ip_address: input.ipAddress || '',
      user_agent: input.userAgent || '',
      status: 'active',
      session_id: hashToken(plainSessionId),
      refresh_token: hashToken(plainRefreshToken),
      expires_at: expiresAt,
      last_used_at: now,
    } as OperationDataType<'sessions', 'insert'>;

    const currentSession = await this.sessions.add({ row }, trx);

    if (!currentSession) {
      throw new InternalError('Session creation failed');
    }

    const key = process.env['SHARED_SECRET'];
    if (!key) {
      throw new ServerMisconfigError('Server misconfiguration');
    }

    const signer = createSigner({
      algorithm: 'HS256',
      key,
      expiresIn: '30m',
    });
    try {
      const auth_token = signer({
        user_id: input.user_id,
        tenant_id: input.tenant_id,
        name: input.name,
        session_id: plainSessionId, // plaintext in JWT; hash is in DB
      });
      // refresh_token goes to the client as an HttpOnly cookie (set by the router), never the body.
      return { auth_token, refresh_token: plainRefreshToken, refresh_expires_at: expiresAt };
    } catch (err) {
      throw new InternalError('Token creation failed', undefined, { cause: err });
    }
  }

  private async isNewDeviceOrLocation(userId: string, ipAddress?: string, userAgent?: string): Promise<boolean> {
    // Fail closed: if the client IP can't be determined, treat it as a new
    // device so the 2FA challenge is issued rather than silently skipped.
    if (!ipAddress) return true;
    const existing = await this.sessions.db
      .selectFrom('sessions')
      .select('id')
      .where('user_id', '=', userId)
      .where('ip_address', '=', ipAddress)
      .where('user_agent', '=', userAgent || '')
      .where('status', '=', 'active')
      .executeTakeFirst();
    return !existing;
  }
}
