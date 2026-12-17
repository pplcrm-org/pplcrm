import type { AuthenticationResponseJSON } from '@simplewebauthn/types';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { ForbiddenError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { hashPassword } from '../../lib/password-hash';
import { storeChallenge } from '../../lib/webauthn-challenges';
import { AuthController } from './controller';
import { PasskeyController } from './passkey.controller';

/**
 * Two protections on the auth surface that had no test:
 *
 *  1. Owner protection inside `AuthController.updateUser` - what an Admin may change on the Owner.
 *  2. Suspended workspaces on the two sign-in paths that mint a session from a credential
 *     (password sign-in and passkey sign-in).
 *
 * Users and tenants are inserted directly. `signUp` runs argon2 and seeds a whole demo workspace
 * (about a second per call), neither of which is under test; the one password hash is computed
 * once for the file.
 *
 * The WebAuthn signature check is replaced with a stub that always succeeds (same approach as
 * beta-gate-2fa-passkey.spec.ts), so a failure in the passkey tests is the suspension check and
 * never the cryptography.
 */

vi.mock('@simplewebauthn/server', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@simplewebauthn/server');
  return {
    ...actual,
    verifyAuthenticationResponse: vi.fn().mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 1 },
    }),
  };
});

const PASSWORD = 'Correct-Horse-Battery-42!';
const CHALLENGE = 'owner-protection-challenge';
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
const db = (BaseRepository as any)._db;

let passwordHash: string;
const tenantsToPurge = new Set<string>();

async function purgeTenant(tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('passkeys').where('tenant_id', '=', tenantId).execute();
  // Rows the app writes for a user when its profile is touched (FK to authusers).
  await db.deleteFrom('profiles').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

afterAll(async () => {
  for (const tenantId of tenantsToPurge) await purgeTenant(tenantId);
});

interface SeededUser {
  id: string;
  email: string;
}

async function insertUser(
  tenantId: string,
  role: 'owner' | 'admin' | 'user',
  overrides: Record<string, unknown> = {},
): Promise<SeededUser> {
  const id = rand();
  const email = `owner-protection-${role}-${id}@example.com`;
  await db
    .insertInto('authusers')
    .values({
      id,
      tenant_id: tenantId,
      email,
      password: passwordHash,
      first_name: 'Probe',
      last_name: role,
      role,
      verified: true,
      createdby_id: id,
      updatedby_id: id,
      ...overrides,
    })
    .execute();
  return { id, email };
}

async function insertTenant(extra: Record<string, unknown> = {}): Promise<string> {
  const tenantId = rand();
  tenantsToPurge.add(tenantId);
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: `Owner protection ${tenantId}`, approval_status: 'approved', ...extra })
    .execute();
  return tenantId;
}

describe('AuthController.updateUser - owner protection', () => {
  const controller = new AuthController();
  let tenantId: string;
  let owner: SeededUser;
  let admin: SeededUser;

  const asAdmin = (): IAuthKeyPayload => ({
    tenant_id: tenantId,
    user_id: admin.id,
    session_id: 'owner-protection-admin',
    role: 'admin',
  });
  const asOwner = (): IAuthKeyPayload => ({
    tenant_id: tenantId,
    user_id: owner.id,
    session_id: 'owner-protection-owner',
    role: 'owner',
  });
  const readUser = (id: string) =>
    db
      .selectFrom('authusers')
      .select(['email', 'role', 'two_factor_enabled'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow() as Promise<{ email: string; role: string; two_factor_enabled: boolean | null }>;

  beforeEach(async () => {
    tenantId = await insertTenant();
    // The owner has two-factor on, so turning it off is a visible weakening of the account.
    owner = await insertUser(tenantId, 'owner', { two_factor_enabled: true });
    admin = await insertUser(tenantId, 'admin');
    await db
      .updateTable('tenants')
      .set({ admin_id: owner.id, createdby_id: owner.id })
      .where('id', '=', tenantId)
      .execute();
  });

  afterEach(async () => {
    await purgeTenant(tenantId);
    tenantsToPurge.delete(tenantId);
  });

  describe('controls (these must pass)', () => {
    it('an admin cannot change the owner role', async () => {
      await expect(controller.updateUser(asAdmin(), owner.id, { role: 'user' })).rejects.toThrow(ForbiddenError);
      expect((await readUser(owner.id)).role).toBe('owner');
    });

    it('an owner can change an admin email (so the fixtures and the call path work)', async () => {
      const next = `changed-by-owner-${rand()}@example.com`;
      await controller.updateUser(asOwner(), admin.id, { email: next });
      expect((await readUser(admin.id)).email).toBe(next);
    });
  });

  // KNOWN DEFECT AUTH-1 (REVIEW9.md / REVIEW10.md) - updateUser guards an admin changing the owner's
  // role but not the owner's email, so an Admin can re-point the Owner's login email and receive the
  // verification code that resetPassword then accepts. Asserts the correct behaviour (a permission
  // error and an unchanged email); expected to fail until fixed. When this starts failing because the
  // code now passes, change it.fails to it.
  // Observed as a normal `it`: "promise resolved ... instead of rejecting".
  it.fails('an admin cannot change the owner email', async () => {
    const before = (await readUser(owner.id)).email;
    const attack = `attacker-${rand()}@example.com`;

    await expect(controller.updateUser(asAdmin(), owner.id, { email: attack })).rejects.toThrow(ForbiddenError);
    expect((await readUser(owner.id)).email).toBe(before);
  });

  // KNOWN DEFECT AUTH-1 (REVIEW9.md / REVIEW10.md) - the same missing guard covers the owner's
  // two-factor flag: an Admin can switch the Owner's two-factor sign-in off. Asserts the correct
  // behaviour; expected to fail until fixed. When this starts failing because the code now passes,
  // change it.fails to it.
  // Observed as a normal `it`: "promise resolved ... instead of rejecting".
  it.fails('an admin cannot turn off the owner two-factor flag', async () => {
    await expect(controller.updateUser(asAdmin(), owner.id, { two_factor_enabled: false })).rejects.toThrow(
      ForbiddenError,
    );
    expect((await readUser(owner.id)).two_factor_enabled).toBe(true);
  });
});

describe('suspended workspace on credential sign-in', () => {
  const controller = new AuthController();
  const passkeys = new PasskeyController();

  async function seedSignIn(suspended: boolean): Promise<{ tenantId: string; email: string; credentialId: string }> {
    const tenantId = await insertTenant(suspended ? { suspended_at: new Date() } : {});
    const owner = await insertUser(tenantId, 'owner');
    await db
      .updateTable('tenants')
      .set({ admin_id: owner.id, createdby_id: owner.id })
      .where('id', '=', tenantId)
      .execute();
    const credentialId = `cred-${tenantId}`;
    await db
      .insertInto('passkeys')
      .values({
        user_id: owner.id,
        tenant_id: tenantId,
        credential_id: credentialId,
        public_key: Buffer.from('not-a-real-key').toString('base64url'),
        counter: 0,
        device_type: 'singleDevice',
        backed_up: false,
        transports: null,
        aaguid: null,
        friendly_name: 'Test Key',
      })
      .execute();
    return { tenantId, email: owner.email, credentialId };
  }

  const sessionCount = async (tenantId: string): Promise<number> =>
    (await db.selectFrom('sessions').select('id').where('tenant_id', '=', tenantId).execute()).length;

  function assertion(credentialId: string): AuthenticationResponseJSON {
    return {
      id: credentialId,
      rawId: credentialId,
      response: { authenticatorData: 'x', clientDataJSON: 'x', signature: 'x' },
      clientExtensionResults: {},
      type: 'public-key',
    } as AuthenticationResponseJSON;
  }

  function nonceFor(tenantId: string): string {
    const nonce = `nonce-${tenantId}`;
    storeChallenge(`auth:${nonce}`, CHALLENGE);
    return nonce;
  }

  describe('password sign-in', () => {
    it('control: an active workspace signs in', async () => {
      const { tenantId, email } = await seedSignIn(false);
      const tokens = await controller.signIn({ email, password: PASSWORD });
      expect(tokens.auth_token).toBeTypeOf('string');
      expect(await sessionCount(tenantId)).toBe(1);
    });

    it('refuses a suspended workspace and writes no session row', async () => {
      const { tenantId, email } = await seedSignIn(true);
      await expect(controller.signIn({ email, password: PASSWORD })).rejects.toThrow(ForbiddenError);
      expect(await sessionCount(tenantId)).toBe(0);
    });
  });

  describe('passkey sign-in', () => {
    it('control: an active workspace signs in (also proves the stubbed signature check is in effect)', async () => {
      const { tenantId, credentialId } = await seedSignIn(false);
      const tokens = await passkeys.verifyAuthentication(
        assertion(credentialId),
        nonceFor(tenantId),
        '127.0.0.1',
        'Vitest',
      );
      expect(tokens.auth_token).toBeTypeOf('string');
      expect(await sessionCount(tenantId)).toBe(1);
    });

    // KNOWN DEFECT AUTH-6 (REVIEW9.md / REVIEW10.md) - PasskeyController.verifyAuthentication checks
    // the closed-beta approval but not tenants.suspended_at, so a workspace the send guard suspended
    // can still mint a session with a passkey. Asserts the correct behaviour (refusal, no session
    // row); expected to fail until fixed. When this starts failing because the code now passes,
    // change it.fails to it.
    // Observed as a normal `it`: "promise resolved ... instead of rejecting" (a session was issued).
    it.fails('refuses a suspended workspace and writes no session row', async () => {
      const { tenantId, credentialId } = await seedSignIn(true);
      await expect(
        passkeys.verifyAuthentication(assertion(credentialId), nonceFor(tenantId), '127.0.0.1', 'Vitest'),
      ).rejects.toThrow(ForbiddenError);
      expect(await sessionCount(tenantId)).toBe(0);
    });
  });

  afterEach(async () => {
    for (const tenantId of [...tenantsToPurge]) {
      await purgeTenant(tenantId);
      tenantsToPurge.delete(tenantId);
    }
  });
});
