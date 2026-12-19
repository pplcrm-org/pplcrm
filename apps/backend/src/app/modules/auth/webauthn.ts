import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture } from '@simplewebauthn/types';

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';

export const rpID = env.webAuthnRpId;
export const rpName = env.webAuthnRpName;

/** The columns of a `passkeys` row needed to check a response signed by it. */
interface StoredPasskey {
  credential_id: string;
  public_key: string;
  counter: string | number | bigint;
  transports: string[] | null;
  tenant_id: string;
}

export function getExpectedOrigins(): string[] {
  const origins: string[] = [env.appUrl];
  if (env.apiUrl !== env.appUrl) {
    try {
      origins.push(new URL(env.apiUrl).origin);
    } catch {}
  }
  return origins;
}

/**
 * Check that `passkey` signed `challenge`, and store its new use counter when it did. Throws when the
 * response does not fit the challenge, the site or the counter; returns false for a bad signature.
 */
export async function checkPasskeyResponse(
  passkey: StoredPasskey,
  response: AuthenticationResponseJSON,
  challenge: string,
  requireUserVerification: boolean,
): Promise<boolean> {
  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: getExpectedOrigins(),
    expectedRPID: rpID,
    credential: {
      id: passkey.credential_id,
      publicKey: Buffer.from(passkey.public_key, 'base64url'),
      counter: Number(passkey.counter),
      transports: (passkey.transports as AuthenticatorTransportFuture[] | null) ?? undefined,
    },
    requireUserVerification,
  });
  if (!verification.verified) return false;

  await BaseRepository.dbInstance
    .updateTable('passkeys')
    .set({ counter: verification.authenticationInfo.newCounter })
    .where('credential_id', '=', passkey.credential_id)
    .where('tenant_id', '=', passkey.tenant_id)
    .execute();
  return true;
}
