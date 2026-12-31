import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

import { randomBytes } from 'crypto';

import type { IAuthKeyPayload, ReauthProofType } from '../../../../../../libs/common/src';
import { BadRequestError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../errors/app-errors';
import { logger } from '../../logger';
import { consumeChallenge, storeChallenge } from '../../lib/webauthn-challenges';
import { hashToken } from '../../lib/token-hash';
import { createTokens } from './auth-tokens';
import { assertReauthenticated } from './reauth';
import { AuthUsersRepo } from './repositories/authusers.repo';
import { PasskeysRepo } from './repositories/passkeys.repo';
import { assertNotHeldForOwners } from '../billing/staff-seats';
import { assertTenantApprovedForSignIn } from './tenant-approval';
import { checkPasskeyResponse, getExpectedOrigins, rpID, rpName } from './webauthn';

/** Bound to the session, so only the session that gave its proof can finish adding the passkey. */
const registrationKey = (auth: IAuthKeyPayload): string => `reg:${auth.user_id}:${hashToken(auth.session_id)}`;

export class PasskeyController {
  private readonly passkeysRepo = new PasskeysRepo();
  private readonly usersRepo = new AuthUsersRepo();

  // ── Email Check ──────────────────────────────────────────────────────────
  public async checkEmailPasskeys(email: string): Promise<{ hasPasskeys: boolean }> {
    const user = await this.passkeysRepo.findUserByEmail(email.trim().toLowerCase());

    if (!user) return { hasPasskeys: false };

    const row = await this.passkeysRepo.countForUser({ user_id: user.id, tenant_id: user.tenant_id });

    return { hasPasskeys: Number(row?.count ?? 0) > 0 };
  }

  public async deletePasskey(auth: IAuthKeyPayload, id: string) {
    const deleted = await this.passkeysRepo.deleteOwnPasskey({
      id,
      user_id: auth.user_id,
      tenant_id: auth.tenant_id,
    });

    if (Number(deleted) === 0) {
      throw new NotFoundError('We couldn’t find that passkey. It may have been removed already.');
    }
    return { success: true };
  }

  // ── Authentication ────────────────────────────────────────────────────────
  public async getAuthenticationOptions() {
    const nonce = randomBytes(16).toString('hex');

    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'preferred',
      allowCredentials: [], // discoverable credential — browser prompts user to choose
    });

    storeChallenge(`auth:${nonce}`, options.challenge);
    return { options, nonce };
  }

  // ── Registration ─────────────────────────────────────────────────────────
  /**
   * Adding a passkey needs the password or an existing passkey first (AUTH-2): a new passkey is a way
   * to sign in that outlives the session. The proof is checked here, and `verifyRegistration` accepts
   * only the single-use challenge this stores, so it cannot be reached without one.
   */
  public async getRegistrationOptions(auth: IAuthKeyPayload, reauth?: ReauthProofType) {
    await assertReauthenticated(auth, 'add-passkey', reauth);

    const user = await this.passkeysRepo.findUserForRegistration({
      user_id: auth.user_id,
      tenant_id: auth.tenant_id,
    });

    if (!user) throw new NotFoundError('We couldn’t find that user. They may have been deleted.');

    const existingPasskeys = await this.passkeysRepo.findCredentialsForUser({
      user_id: auth.user_id,
      tenant_id: auth.tenant_id,
    });

    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userName: user.email,
      userDisplayName: [user.first_name, user.last_name].filter(Boolean).join(' '),
      attestationType: 'none',
      excludeCredentials: existingPasskeys.map((pk) => ({
        id: pk.credential_id,
        transports: (pk.transports as AuthenticatorTransport[] | null) ?? undefined,
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });

    storeChallenge(registrationKey(auth), options.challenge);
    return options;
  }

  // ── Management ────────────────────────────────────────────────────────────
  public async listPasskeys(auth: IAuthKeyPayload) {
    return this.passkeysRepo.listForUser({ user_id: auth.user_id, tenant_id: auth.tenant_id });
  }

  public async updatePasskeyName(auth: IAuthKeyPayload, id: string, friendlyName: string) {
    const updated = await this.passkeysRepo.renameOwnPasskey({
      id,
      user_id: auth.user_id,
      tenant_id: auth.tenant_id,
      friendly_name: friendlyName,
    });

    if (Number(updated) === 0) {
      throw new NotFoundError('We couldn’t find that passkey. It may have been removed already.');
    }
    return { success: true };
  }

  public async verifyAuthentication(
    response: AuthenticationResponseJSON,
    nonce: string,
    ipAddress?: string,
    userAgent?: string,
    rememberMe?: boolean,
  ) {
    const challenge = consumeChallenge(`auth:${nonce}`);
    if (!challenge) throw new UnauthorizedError('The passkey check took too long. Try again.');

    // Looked up in every workspace: the workspace is not known until the passkey is found.
    const passkey = await this.passkeysRepo.findByCredentialId(response.id);

    if (!passkey) throw new UnauthorizedError('We don’t recognize that passkey. Sign in with your password instead.');

    let confirmed = false;
    try {
      confirmed = await checkPasskeyResponse(passkey, response, challenge, false);
    } catch (err) {
      // Thrown for an answer to another challenge or site, or with an old use counter: a refusal too.
      logger.warn({ err }, 'Passkey check at sign-in failed');
    }
    if (!confirmed) {
      throw new UnauthorizedError('We couldn’t confirm that passkey. Try again, or sign in with your password.');
    }

    // Fetch the user
    const user = await this.passkeysRepo.findSignInUserById(passkey.user_id);

    if (!user) throw new UnauthorizedError();
    if (user.deactivated_at) {
      throw new ForbiddenError('This account has been deactivated. Contact an administrator to restore access.');
    }
    if (!user.verified)
      throw new UnauthorizedError(
        'Your email address is not verified yet. Check your inbox (and spam folder) for a verification link.',
      );

    const tenantId = String(user.tenant_id);
    const userId = String(user.id);

    // Suspension and closed beta: passkeys are a third way to mint a session, so the gate has to be
    // here too or a refused workspace could walk in with one.
    await assertTenantApprovedForSignIn(tenantId);
    await assertNotHeldForOwners(tenantId, userId, this.usersRepo.db);

    // Signing in cancels a scheduled deletion of the account, as the deletion email promises.
    if (user.deletion_scheduled_at) {
      const restored = await this.usersRepo.cancelScheduledDeletion({ user_id: userId, tenant_id: tenantId });
      if (!restored) throw new UnauthorizedError();
    }

    return createTokens({
      user_id: userId,
      tenant_id: tenantId,
      name: user.first_name ?? '',
      ipAddress,
      userAgent,
      rememberMe,
    });
  }

  public async verifyRegistration(auth: IAuthKeyPayload, response: RegistrationResponseJSON, friendlyName?: string) {
    const challenge = consumeChallenge(registrationKey(auth));
    if (!challenge) throw new BadRequestError('Adding the passkey took too long. Start again.');

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: getExpectedOrigins(),
      expectedRPID: rpID,
      requireUserVerification: false,
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw new BadRequestError('We couldn’t confirm that passkey. Try adding it again.');
    }

    const { credential, credentialDeviceType, credentialBackedUp, aaguid } = verification.registrationInfo;

    const user = await this.passkeysRepo.getUserTenantOrThrow({
      user_id: auth.user_id,
      tenant_id: auth.tenant_id,
    });

    await this.passkeysRepo.insertPasskey({
      user_id: auth.user_id,
      tenant_id: String(user.tenant_id),
      credential_id: credential.id,
      public_key: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      device_type: credentialDeviceType,
      backed_up: credentialBackedUp,
      transports: (credential.transports as string[] | undefined) ?? null,
      aaguid: aaguid ?? null,
      friendly_name: friendlyName ?? null,
    });

    return { verified: true };
  }
}
