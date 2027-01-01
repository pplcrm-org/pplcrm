import {
  AVATAR_IMAGE_TYPES,
  CheckWorkspaceAddressObj,
  InviteAuthUserObj,
  Verify2FAObj,
  getAllOptions,
  signInInputObj,
  signUpInputObj,
  idSchema,
  ReauthProofObj,
  ReauthPurposeObj,
  UpdateAuthUserInputObj,
  WebAuthnAuthenticationResponseObj,
  base64UrlField,
} from '../../../../../../libs/common/src';

import z from 'zod';

import { authProcedure, adminOrOwnerProcedure, ownerProcedure, publicProcedure, router } from '../../../trpc';
import { TourStatePatchObj, emailSchema } from '../../../../../../libs/common/src';
import { AuthController } from './controller';
import { PasskeyController } from './passkey.controller';
import { getReauthPasskeyOptions } from './reauth';
import { clearRefreshCookie, getRefreshTokenFromCookie, setRefreshCookie } from './auth-cookie';
import { UnauthorizedError } from '../../errors/app-errors';
import { checkSharedRateLimit, takeSharedAttempt } from '../../lib/durable-rate-limiter';
import { assertWithinRateLimit, checkRateLimit, isRateLimited } from '../../lib/rate-limiter';
import { hashToken } from '../../lib/token-hash';
import { assertTurnstilePassed, SIGNUP_CHECK, turnstileSiteKey } from '../web-forms/turnstile';
import type { RegistrationResponseJSON, AuthenticationResponseJSON } from '@simplewebauthn/server';

const MIN15 = 15 * 60 * 1000;
const HOUR1 = 60 * 60 * 1000;

/**
 * Renewals allowed with one refresh token per 15 minutes. A token is replaced by its first renewal
 * and accepted for 60 seconds more, so this is the number of tabs of one browser that can renew at
 * the same moment.
 */
const RENEWALS_PER_TOKEN = 60;

/**
 * Failed renewals allowed per address per 15 minutes, counted separately for "no refresh token" and
 * "refresh token not accepted". One signed-out page load is one failure, so an office of 100 people
 * would need three each within 15 minutes to reach it. Successful renewals are never counted here.
 */
const FAILED_RENEWALS_PER_ADDRESS = 300;

/**
 * Failed attempts allowed per address per 15 minutes. Colleagues in one office share an address, so an
 * accepted attempt is taken off the count again (G1-5).
 */
const FAILED_SIGN_INS_PER_ADDRESS = 10;
const FAILED_CODES_PER_ADDRESS = 5;
/**
 * Sign-ins to one account from one address per 15 minutes, accepted ones included: each checks a
 * password, and may send a code by email.
 */
const SIGN_INS_PER_ACCOUNT_AND_ADDRESS = 10;

function currentUser() {
  return authProcedure.query(({ ctx }) => controller.currentUser(ctx.auth));
}

function count() {
  return adminOrOwnerProcedure.query(({ ctx }) => controller.getCount(ctx.auth.tenant_id));
}

function getAllWithCounts() {
  return adminOrOwnerProcedure.input(getAllOptions).query(({ input, ctx }) => controller.getAllUsers(ctx.auth, input));
}

function getById() {
  return authProcedure.input(idSchema).query(({ input, ctx }) => controller.getUserById(ctx.auth, input));
}

function update() {
  return authProcedure
    .input(UpdateAuthUserInputObj)
    .mutation(({ input, ctx }) => controller.updateUser(ctx.auth, input.id, input.data, input.reauth));
}

function renewAuthToken() {
  // The refresh token arrives via the HttpOnly cookie, not the body (SECURITY-REVIEW 2.1). Rotate
  // it, hand back only the new access token, and re-set the refreshed cookie.
  return publicProcedure.mutation(async ({ ctx }) => {
    // Limited by refresh token, not by address: colleagues behind one office address must not use up
    // each other's renewals (NET-1). Refused attempts are not recorded, so every limit here ends.
    const refreshToken = getRefreshTokenFromCookie(ctx.req);
    const failureKey = `${ctx.req?.ip ?? 'unknown'}:renewAuthToken:${refreshToken ? 'rejected' : 'missing'}`;
    assertWithinRateLimit(failureKey, FAILED_RENEWALS_PER_ADDRESS, MIN15);
    if (refreshToken) {
      const tokenKey = `renewAuthToken:${hashToken(refreshToken)}`;
      assertWithinRateLimit(tokenKey, RENEWALS_PER_TOKEN, MIN15);
      checkRateLimit(tokenKey, RENEWALS_PER_TOKEN, MIN15);
    }

    let result: Awaited<ReturnType<typeof controller.renewAuthToken>>;
    try {
      result = await controller.renewAuthToken(refreshToken);
    } catch (err) {
      if (err instanceof UnauthorizedError) isRateLimited(failureKey, FAILED_RENEWALS_PER_ADDRESS, MIN15);
      throw err;
    }
    setRefreshCookie(ctx.res, result.refresh_token, result.refresh_expires_at);
    return { auth_token: result.auth_token };
  });
}

function resetPassword() {
  return publicProcedure
    .input(z.object({ password: z.string(), code: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const ip = ctx.req?.ip ?? 'unknown';
      await checkSharedRateLimit(`${ip}:resetPassword`, 5, MIN15);
      return controller.resetPassword(input.password, input.code);
    });
}

function sendPasswordResetEmail() {
  return publicProcedure.input(z.object({ email: emailSchema })).mutation(async ({ input, ctx }) => {
    const ip = ctx.req?.ip ?? 'unknown';
    await checkSharedRateLimit(`${ip}:sendPasswordResetEmail`, 3, HOUR1);
    // Per-EMAIL as well as per-IP (finding M8): the IP limit alone let an attacker
    // rotating source addresses mail-bomb one victim. resendVerificationEmail already
    // limited both axes; this one did not.
    await checkSharedRateLimit(`email:${input.email.toLowerCase()}:sendPasswordResetEmail`, 3, HOUR1);
    return controller.sendPasswordResetEmail(input.email);
  });
}

function signIn() {
  return publicProcedure.input(signInInputObj).mutation(async ({ input, ctx }) => {
    const ip = ctx.req?.ip ?? 'unknown';
    const accountKey = `${ip}:signIn:${hashToken(input.email.toLowerCase())}`;
    // The address comes before the account is counted: otherwise every refused guess at another account
    // would store one more row.
    assertWithinRateLimit(accountKey, SIGN_INS_PER_ACCOUNT_AND_ADDRESS, MIN15);
    const succeeded = await takeSharedAttempt(`${ip}:signIn`, FAILED_SIGN_INS_PER_ADDRESS, MIN15);
    try {
      await checkSharedRateLimit(accountKey, SIGN_INS_PER_ACCOUNT_AND_ADDRESS, MIN15);
    } catch (err) {
      // No password was checked, so this does not count against the colleagues at this address.
      await succeeded();
      throw err;
    }
    const ua = ctx.req?.headers?.['user-agent'] || '';
    const result = await controller.signIn(input, ip, ua);
    await succeeded();
    // 2FA challenge → no tokens yet; otherwise stash the refresh token in the cookie.
    if ('auth_token' in result) {
      setRefreshCookie(ctx.res, result.refresh_token, result.refresh_expires_at);
      return { auth_token: result.auth_token };
    }
    return result;
  });
}

function verify2FA() {
  return publicProcedure.input(Verify2FAObj).mutation(async ({ input, ctx }) => {
    const ip = ctx.req?.ip ?? 'unknown';
    const succeeded = await takeSharedAttempt(`${ip}:verify2FA`, FAILED_CODES_PER_ADDRESS, MIN15);
    const ua = ctx.req?.headers?.['user-agent'] || '';
    const result = await controller.verify2FA(input.email, input.code, ip, ua, input.rememberMe);
    await succeeded();
    setRefreshCookie(ctx.res, result.refresh_token, result.refresh_expires_at);
    return { auth_token: result.auth_token };
  });
}

function scheduleAccountDeletion() {
  return authProcedure.mutation(({ ctx }) => controller.scheduleAccountDeletion(ctx.auth));
}

function cancelAccountDeletion() {
  return authProcedure.mutation(({ ctx }) => controller.cancelAccountDeletion(ctx.auth));
}

function getTenantAccountStatus() {
  return adminOrOwnerProcedure.query(({ ctx }) => controller.getTenantAccountStatus(ctx.auth));
}

function getSeatUsage() {
  return adminOrOwnerProcedure.query(({ ctx }) => controller.getSeatUsage(ctx.auth));
}

function cancelTenantDeletionByToken() {
  return publicProcedure
    .input(z.object({ tenantId: z.string(), token: z.string() }))
    .mutation(({ input }) => controller.cancelTenantDeletionByToken(input.tenantId, input.token));
}

function scheduleTenantDeletion() {
  // The input is optional so that a page loaded before this was added gets the message that says what
  // to do, not a validation error.
  return ownerProcedure('Only the workspace owner can delete this workspace.')
    .input(z.object({ reauth: ReauthProofObj.optional() }).optional())
    .mutation(({ input, ctx }) => controller.scheduleTenantDeletion(ctx.auth, input?.reauth));
}

function cancelTenantDeletion() {
  return adminOrOwnerProcedure.mutation(({ ctx }) => controller.cancelTenantDeletion(ctx.auth));
}

function pauseTenant() {
  return ownerProcedure('Only the workspace owner can pause this workspace.').mutation(({ ctx }) =>
    controller.pauseTenant(ctx.auth),
  );
}

function resumeTenant() {
  return adminOrOwnerProcedure.mutation(({ ctx }) => controller.resumeTenant(ctx.auth));
}

function cancelEmailChange() {
  return authProcedure.mutation(({ ctx }) => controller.cancelEmailChange(ctx.auth));
}

function uploadAvatar() {
  return authProcedure
    .input(
      z.object({
        dataBase64: z.string().min(1),
        mimeType: z.enum(AVATAR_IMAGE_TYPES),
        filename: z.string().min(1).max(255),
      }),
    )
    .mutation(({ input, ctx }) => controller.uploadAvatar(ctx.auth, input));
}

function deleteAvatar() {
  return authProcedure.mutation(({ ctx }) => controller.deleteAvatar(ctx.auth));
}

function adminTriggerPasswordReset() {
  return adminOrOwnerProcedure
    .input(z.object({ id: idSchema }))
    .mutation(({ input, ctx }) => controller.adminTriggerPasswordReset(ctx.auth, input.id));
}

function deactivateUser() {
  return adminOrOwnerProcedure
    .input(z.object({ id: idSchema }))
    .mutation(({ input, ctx }) => controller.adminDeactivateUser(ctx.auth, input.id));
}

function reactivateUser() {
  return adminOrOwnerProcedure
    .input(z.object({ id: idSchema, confirm_extra_seat: z.boolean().optional() }))
    .mutation(({ input, ctx }) => controller.adminReactivateUser(ctx.auth, input.id, input.confirm_extra_seat));
}

function resendInvite() {
  return adminOrOwnerProcedure
    .input(z.object({ id: idSchema }))
    .mutation(({ input, ctx }) => controller.adminResendInvite(ctx.auth, input.id));
}

function invite() {
  return adminOrOwnerProcedure
    .input(InviteAuthUserObj)
    .mutation(({ input, ctx }) => controller.inviteUser(ctx.auth, input));
}

function signOut() {
  return authProcedure.mutation(async ({ ctx }) => {
    const result = await controller.signOut(ctx.auth);
    // Last, so that an error answer always means "not signed out". The browser tries again on one, and
    // can do that later only while it still has this cookie.
    clearRefreshCookie(ctx.res);
    return result;
  });
}

/** The caller's own signed-in devices. Carries no session id and no refresh token — see
 *  ActiveSessionRow in sessions.repo.ts. */
function listSessions() {
  return authProcedure.query(({ ctx }) => controller.listSessions(ctx.auth));
}

/** End one session. Ownership is re-checked server-side; the row id alone authorises nothing. */
function revokeSession() {
  return authProcedure.input(z.object({ id: idSchema })).mutation(async ({ input, ctx }) => {
    const result = await controller.revokeSession(ctx.auth, input.id);
    // Revoking the session you are using is a sign-out. Drop the cookie too, or the browser keeps
    // a refresh token pointing at a row that no longer exists.
    if (result.was_current) clearRefreshCookie(ctx.res);
    return result;
  });
}

/** End every session except this one — the "I lost a device" action. */
function revokeOtherSessions() {
  return authProcedure.mutation(({ ctx }) => controller.revokeOtherSessions(ctx.auth));
}

/** What the sign-up page needs to show the bot check; null when the check is off. */
function signUpBotCheck() {
  return publicProcedure.query(() => ({ site_key: turnstileSiteKey() ?? null }));
}

/** How many addresses one visitor can try while filling in the sign-up page. */
const ADDRESS_CHECKS_PER_VISITOR = 60;

/**
 * Whether an address is free, for the sign-up page. It tells nobody anything new: an address in use
 * is a public subdomain, and opening it shows the same.
 */
function checkWorkspaceAddressFree() {
  return publicProcedure.input(CheckWorkspaceAddressObj).query(async ({ input, ctx }) => {
    await checkSharedRateLimit(`${ctx.req?.ip ?? 'unknown'}:checkWorkspaceAddress`, ADDRESS_CHECKS_PER_VISITOR, MIN15);
    return controller.checkWorkspaceAddress(input.slug);
  });
}

function signUp() {
  return publicProcedure.input(signUpInputObj).mutation(async ({ input, ctx }) => {
    const ip = ctx.req?.ip ?? 'unknown';
    // ACCEPTED RISK (finding M7): signUp answers "this email already has an account",
    // which is an enumeration oracle. Kept deliberately — silently accepting a duplicate
    // signup, or refusing without saying why, is worse for someone who simply forgot they
    // had an account. What is not acceptable is sweeping the oracle across a list, so the
    // per-IP limit is joined by a per-address one.
    await checkSharedRateLimit(`email:${input.email.toLowerCase()}:signUp`, 3, HOUR1);
    await checkSharedRateLimit(`${ip}:signUp`, 5, HOUR1);
    const { bot_check_token, ...account } = input;
    await assertTurnstilePassed(bot_check_token?.trim() ?? '', ip, SIGNUP_CHECK);
    const result = await controller.signUp(account);
    // Closed beta: a workspace awaiting approval gets no session at all, so there is no
    // refresh cookie to set and no auth token to hand back — just the flag the signup page
    // uses to send the user to the waitlist screen.
    if (result.approval_pending) {
      return { auth_token: '', approval_pending: true };
    }
    setRefreshCookie(ctx.res, result.refresh_token, result.refresh_expires_at);
    return { auth_token: result.auth_token, approval_pending: false };
  });
}

function deleteOne() {
  return adminOrOwnerProcedure.input(idSchema).mutation(({ input, ctx }) => controller.deleteUser(ctx.auth, input));
}

function verifyEmail() {
  return publicProcedure.input(z.object({ code: z.string() })).mutation(async ({ input, ctx }) => {
    const ip = ctx.req?.ip ?? 'unknown';
    await checkSharedRateLimit(`${ip}:verifyEmail`, 10, MIN15);
    return controller.verifyEmail(input.code);
  });
}

function resendVerificationEmail() {
  return publicProcedure.input(z.object({ email: emailSchema })).mutation(async ({ input, ctx }) => {
    const ip = ctx.req?.ip ?? 'unknown';
    await checkSharedRateLimit(`${ip}:resendVerification`, 5, MIN15);
    await checkSharedRateLimit(`resendVerification:${input.email.toLowerCase()}`, 5, MIN15);
    return controller.resendVerificationEmail(input.email);
  });
}

function dismissPasskeyPrompt() {
  return authProcedure.mutation(({ ctx }) => controller.dismissPasskeyPrompt(ctx.auth));
}

const controller = new AuthController();
const passkeyController = new PasskeyController();

/**
 * Structural validation for the browser's WebAuthn registration payload (its counterpart for sign-in
 * is WebAuthnAuthenticationResponseObj in libs/common). Both used to enter as
 * `z.any()` — the only tRPC inputs that let entirely unvalidated JSON reach a controller. Loose
 * objects on purpose: the WebAuthn spec grows fields, and @simplewebauthn/server performs the
 * deep cryptographic verification — this boundary checks that every load-bearing field is a
 * bounded base64url string of the right name, nothing more. The `as` casts on the transforms
 * below align the validated shape with the library's interfaces (whose extension-results typing
 * is structurally looser than Zod can state) and are safe for exactly that reason.
 */
const registrationResponseSchema = z.looseObject({
  id: base64UrlField,
  rawId: base64UrlField,
  type: z.literal('public-key'),
  response: z.looseObject({
    clientDataJSON: base64UrlField,
    attestationObject: base64UrlField,
    authenticatorData: base64UrlField.optional(),
    transports: z.array(z.string().max(32)).max(10).optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    publicKey: base64UrlField.optional(),
  }),
  authenticatorAttachment: z.enum(['cross-platform', 'platform']).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).optional(),
});

function passkeyRegistrationOptions() {
  // A mutation, because a query would put the password in the URL.
  return authProcedure
    .input(z.object({ reauth: ReauthProofObj.optional() }).optional())
    .mutation(({ input, ctx }) => passkeyController.getRegistrationOptions(ctx.auth, input?.reauth));
}

/** Starts the passkey check that goes with one protected change. See reauth.ts. */
function reauthPasskeyOptions() {
  return authProcedure.input(z.object({ purpose: ReauthPurposeObj })).mutation(async ({ input, ctx }) => {
    await checkSharedRateLimit(`user:${ctx.auth.user_id}:reauthPasskeyOptions`, 30, MIN15);
    return getReauthPasskeyOptions(ctx.auth, input.purpose);
  });
}

function verifyPasskeyRegistration() {
  return authProcedure
    .input(
      z.object({
        response: registrationResponseSchema.transform((v) => v as RegistrationResponseJSON),
        friendlyName: z.string().max(100).optional(),
      }),
    )
    .mutation(({ input, ctx }) => passkeyController.verifyRegistration(ctx.auth, input.response, input.friendlyName));
}

function passkeyAuthenticationOptions() {
  return publicProcedure.query(async ({ ctx }) => {
    // Mints a WebAuthn challenge; was unthrottled (finding M8).
    await checkSharedRateLimit(`${ctx.req?.ip ?? 'unknown'}:passkeyAuthOptions`, 30, MIN15);
    return passkeyController.getAuthenticationOptions();
  });
}

function checkEmail() {
  return publicProcedure.input(z.object({ email: emailSchema })).query(async ({ input, ctx }) => {
    const ip = ctx.req?.ip ?? 'unknown';
    // ACCEPTED RISK (finding M7): a `true` here reveals that the address exists AND has a
    // passkey (an unknown address and a password-only account both return false). The
    // sign-in page needs it to offer passkey authentication. Bounded on both axes so it
    // cannot be swept across a list.
    await checkSharedRateLimit(`email:${input.email.toLowerCase()}:checkEmail`, 10, MIN15);
    await checkSharedRateLimit(`${ip}:checkEmail`, 20, MIN15);
    return passkeyController.checkEmailPasskeys(input.email);
  });
}

function verifyPasskeyAuthentication() {
  return publicProcedure
    .input(
      z.object({
        response: WebAuthnAuthenticationResponseObj.transform((v) => v as AuthenticationResponseJSON),
        nonce: z.string(),
        rememberMe: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const ip = ctx.req?.ip ?? 'unknown';
      const succeeded = await takeSharedAttempt(
        `${ip}:verifyPasskeyAuthentication`,
        FAILED_SIGN_INS_PER_ADDRESS,
        MIN15,
      );
      const ua = ctx.req?.headers?.['user-agent'] ?? '';
      const result = await passkeyController.verifyAuthentication(
        input.response,
        input.nonce,
        ip,
        ua,
        input.rememberMe,
      );
      await succeeded();
      setRefreshCookie(ctx.res, result.refresh_token, result.refresh_expires_at);
      return { auth_token: result.auth_token };
    });
}

function listPasskeys() {
  return authProcedure.query(({ ctx }) => passkeyController.listPasskeys(ctx.auth));
}

function deletePasskey() {
  return authProcedure
    .input(z.object({ id: idSchema }))
    .mutation(({ input, ctx }) => passkeyController.deletePasskey(ctx.auth, input.id));
}

function updatePasskeyName() {
  return authProcedure
    .input(z.object({ id: idSchema, friendlyName: z.string().min(1).max(100) }))
    .mutation(({ input, ctx }) => passkeyController.updatePasskeyName(ctx.auth, input.id, input.friendlyName));
}

export const AuthRouter = router({
  signUpBotCheck: signUpBotCheck(),
  signUp: signUp(),
  checkWorkspaceAddress: checkWorkspaceAddressFree(),
  signIn: signIn(),
  signOut: signOut(),
  listSessions: listSessions(),
  revokeSession: revokeSession(),
  revokeOtherSessions: revokeOtherSessions(),
  currentUser: currentUser(),
  getAllWithCounts: getAllWithCounts(),
  getById: getById(),
  invite: invite(),
  update: update(),
  delete: deleteOne(),
  count: count(),
  resetPassword: resetPassword(),
  renewAuthToken: renewAuthToken(),
  sendPasswordResetEmail: sendPasswordResetEmail(),
  verifyEmail: verifyEmail(),
  resendVerificationEmail: resendVerificationEmail(),
  verify2FA: verify2FA(),
  scheduleAccountDeletion: scheduleAccountDeletion(),
  cancelAccountDeletion: cancelAccountDeletion(),
  cancelEmailChange: cancelEmailChange(),
  getTenantAccountStatus: getTenantAccountStatus(),
  getSeatUsage: getSeatUsage(),

  /** Product-tour progress. Per user (a person learns the app once, not once per browser), so it
   * lives on the profile rather than in localStorage. */
  getTourState: authProcedure.query(({ ctx }) => controller.getTourState(ctx.auth)),
  setTourState: authProcedure
    .input(TourStatePatchObj)
    .mutation(({ ctx, input }) => controller.setTourState(ctx.auth, input)),
  scheduleTenantDeletion: scheduleTenantDeletion(),
  cancelTenantDeletion: cancelTenantDeletion(),
  cancelTenantDeletionByToken: cancelTenantDeletionByToken(),
  pauseTenant: pauseTenant(),
  resumeTenant: resumeTenant(),
  adminTriggerPasswordReset: adminTriggerPasswordReset(),
  deactivateUser: deactivateUser(),
  reactivateUser: reactivateUser(),
  resendInvite: resendInvite(),
  uploadAvatar: uploadAvatar(),
  deleteAvatar: deleteAvatar(),
  passkeyRegistrationOptions: passkeyRegistrationOptions(),
  reauthPasskeyOptions: reauthPasskeyOptions(),
  verifyPasskeyRegistration: verifyPasskeyRegistration(),
  passkeyAuthenticationOptions: passkeyAuthenticationOptions(),
  checkEmail: checkEmail(),
  verifyPasskeyAuthentication: verifyPasskeyAuthentication(),
  listPasskeys: listPasskeys(),
  deletePasskey: deletePasskey(),
  updatePasskeyName: updatePasskeyName(),
  dismissPasskeyPrompt: dismissPasskeyPrompt(),
});
