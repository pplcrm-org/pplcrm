import { generateAuthenticationOptions } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture } from '@simplewebauthn/types';

import { REAUTH_FAILED_REASON } from '../../../../../../libs/common/src';
import type { IAuthKeyPayload, ReauthProofType, ReauthPurpose } from '../../../../../../libs/common/src';
import { ForbiddenError, PreconditionFailedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { verifyPassword } from '../../lib/password-hash';
import { clearSignInAttempts, takeSignInAttempt } from '../../lib/signin-attempts';
import { hashToken } from '../../lib/token-hash';
import { consumeChallenge, storeChallenge } from '../../lib/webauthn-challenges';
import { logger } from '../../logger';
import { checkPasskeyResponse, rpID } from './webauthn';

/**
 * Asking a signed-in person for their password or a passkey again, immediately before a change that
 * would let whoever holds the session take over the account or delete the workspace (AUTH-2).
 *
 * The proof travels in the same request as the change it allows, so there is no "recently confirmed"
 * state that a stolen session could use. A password is checked on the spot. A passkey signs a
 * challenge that is stored under the user, the session and the purpose, lasts five minutes and is
 * removed by the first attempt to use it.
 *
 * Every refusal is FORBIDDEN, never UNAUTHORIZED: the client signs the user out on a 401.
 */

function refused(message: string): ForbiddenError {
  return new ForbiddenError(message, { reason: REAUTH_FAILED_REASON });
}

function challengeKey(auth: IAuthKeyPayload, purpose: ReauthPurpose): string {
  return `reauth:${purpose}:${auth.user_id}:${hashToken(auth.session_id)}`;
}

/** Start a passkey check for one change. A second call for the same change replaces the first. */
export async function getReauthPasskeyOptions(auth: IAuthKeyPayload, purpose: ReauthPurpose) {
  const passkeys = await BaseRepository.dbInstance
    .selectFrom('passkeys')
    .select(['credential_id', 'transports'])
    .where('user_id', '=', auth.user_id)
    .where('tenant_id', '=', auth.tenant_id)
    .execute();
  if (passkeys.length === 0) {
    throw new PreconditionFailedError('You have no passkey on this account. Enter your password instead.', {
      reason: REAUTH_FAILED_REASON,
    });
  }

  const options = await generateAuthenticationOptions({
    rpID,
    // Sign-in accepts a passkey without a fingerprint, face or PIN check. This does not: the check
    // has to show that the account holder is present, not only that their device is.
    userVerification: 'required',
    allowCredentials: passkeys.map((passkey) => ({
      id: passkey.credential_id,
      transports: (passkey.transports as AuthenticatorTransportFuture[] | null) ?? undefined,
    })),
  });
  storeChallenge(challengeKey(auth, purpose), options.challenge);
  return options;
}

/** Throws unless `proof` shows, for this user, session and purpose, that the account holder is present. */
export async function assertReauthenticated(
  auth: IAuthKeyPayload,
  purpose: ReauthPurpose,
  proof: ReauthProofType | undefined,
): Promise<void> {
  if (!proof) {
    throw refused(
      'Confirm this change with your password or a passkey. If you were not asked for one, reload the page and try again.',
    );
  }

  switch (proof.method) {
    case 'password':
      return assertPassword(auth, proof.password);
    case 'passkey':
      // The shape was checked at the request boundary; @simplewebauthn/server checks the contents.
      return assertPasskey(auth, purpose, proof.response as AuthenticationResponseJSON);
    default: {
      const _exhaustive: never = proof;
      throw refused(`Unknown proof: ${String(_exhaustive)}`);
    }
  }
}

async function assertPassword(auth: IAuthKeyPayload, password: string): Promise<void> {
  const user = await BaseRepository.dbInstance
    .selectFrom('authusers')
    .select(['email', 'password'])
    .where('id', '=', auth.user_id)
    .where('tenant_id', '=', auth.tenant_id)
    .executeTakeFirst();
  if (!user) throw refused('We could not confirm it is you. Sign in again, then retry.');

  // The same per-account counter as sign-in, so a stolen session does not get extra guesses.
  if (!(await takeSignInAttempt(user.email))) {
    throw refused('Too many wrong passwords. Wait 15 minutes, then try again.');
  }
  if (!(await verifyPassword(password, user.password))) {
    throw refused('That password is not correct. Try again.');
  }
  await clearSignInAttempts(user.email);
}

async function assertPasskey(
  auth: IAuthKeyPayload,
  purpose: ReauthPurpose,
  response: AuthenticationResponseJSON,
): Promise<void> {
  const challenge = consumeChallenge(challengeKey(auth, purpose));
  if (!challenge) throw refused('The passkey check expired. Try again.');

  const passkey = await BaseRepository.dbInstance
    .selectFrom('passkeys')
    .select(['credential_id', 'public_key', 'counter', 'transports', 'tenant_id'])
    .where('credential_id', '=', response.id)
    .where('user_id', '=', auth.user_id)
    .where('tenant_id', '=', auth.tenant_id)
    .executeTakeFirst();

  let verified = false;
  if (passkey) {
    try {
      verified = await checkPasskeyResponse(passkey, response, challenge, true);
    } catch (err) {
      logger.warn({ err, userId: auth.user_id, purpose }, 'Passkey check before a protected change failed');
    }
  }
  if (!verified) throw refused('We could not confirm that passkey. Try again, or enter your password.');
}
