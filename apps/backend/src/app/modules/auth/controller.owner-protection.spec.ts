import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { TENANT_PENDING_APPROVAL_REASON, type IAuthKeyPayload } from '../../../../../../libs/common/src';
import { ForbiddenError, UnauthorizedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { hashPassword } from '../../lib/password-hash';
import { hashToken } from '../../lib/token-hash';
import { storeChallenge } from '../../lib/webauthn-challenges';
import { suspendTenant } from '../newsletters/send-guards';
import { AuthController } from './controller';
import { PasskeyController } from './passkey.controller';

/**
 * Two protections on the auth surface that had no test:
 *
 *  1. Owner protection inside `AuthController.updateUser` - what an Admin may change on the Owner,
 *     and the wider rule it is part of: who may change the sign-in email or the two-factor flag
 *     of an account that is not their own (finding AUTH-1).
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
const PASSWORD_PROOF = { method: 'password', password: PASSWORD } as const;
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
  role: 'owner' | 'admin' | 'user' | 'viewer',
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
  interface UserState {
    email: string;
    role: string;
    verified: boolean;
    two_factor_enabled: boolean | null;
    previous_email: string | null;
    previous_role: string | null;
  }
  const readUser = (id: string) =>
    db
      .selectFrom('authusers')
      .select(['email', 'role', 'verified', 'two_factor_enabled', 'previous_email', 'previous_role'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow() as Promise<UserState>;
  const nextEmail = (): string => `changed-${rand()}@example.com`;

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
    vi.restoreAllMocks();
    await purgeTenant(tenantId);
    tenantsToPurge.delete(tenantId);
  });

  describe('controls (these must pass)', () => {
    it('an admin cannot change the owner role', async () => {
      await expect(controller.updateUser(asAdmin(), owner.id, { role: 'user' })).rejects.toThrow(ForbiddenError);
      expect((await readUser(owner.id)).role).toBe('owner');
    });

    it('an owner can rename an admin (so the fixtures and the call path work)', async () => {
      await controller.updateUser(asOwner(), admin.id, { first_name: 'Renamed' });
      const row = await db
        .selectFrom('authusers')
        .select('first_name')
        .where('id', '=', admin.id)
        .executeTakeFirstOrThrow();
      expect(row.first_name).toBe('Renamed');
    });
  });

  // Finding AUTH-1. updateUser guarded an admin changing the owner's role but not the owner's
  // email: an Admin could re-point the Owner's sign-in email to an address the Admin reads,
  // receive the code mailed there, and set a new password with it. These were `it.fails` until
  // the rule in canChangeAnotherUsersEmail (libs/common/src/lib/auth.ts) was enforced.
  describe("changing another account's email (AUTH-1)", () => {
    /** Refused, nothing written, and no mail queued to either address. */
    async function expectRefused(caller: IAuthKeyPayload, target: SeededUser): Promise<void> {
      const before = await readUser(target.id);
      const mail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail');

      const err = await controller.updateUser(caller, target.id, { email: nextEmail() }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ForbiddenError);
      // 403, never 401: the client signs the user out on a 401.
      expect((err as ForbiddenError).status).toBe(403);
      expect((err as Error).message).toMatch(/account holder/i);
      expect(await readUser(target.id)).toEqual(before);
      expect(mail).not.toHaveBeenCalled();
    }

    it('an admin cannot change the owner email', async () => {
      await expectRefused(asAdmin(), owner);
    });

    it('an admin cannot change another admin email', async () => {
      const otherAdmin = await insertUser(tenantId, 'admin');
      await expectRefused(asAdmin(), otherAdmin);
    });

    it('an owner cannot change a verified admin email', async () => {
      await expectRefused(asOwner(), admin);
    });

    it.each(['user', 'viewer'] as const)('an owner cannot change a verified %s email', async (role) => {
      const member = await insertUser(tenantId, role);
      await expectRefused(asOwner(), member);
    });

    it('an admin cannot change a verified editor email', async () => {
      const member = await insertUser(tenantId, 'user');
      await expectRefused(asAdmin(), member);
    });

    it.each(['owner', 'admin'] as const)('nobody can change the email of an invited (unverified) %s', async (role) => {
      const invited = await insertUser(tenantId, role, { verified: false });
      await expectRefused(asOwner(), invited);
      await expectRefused(asAdmin(), invited);
    });

    // While the owner's own email change waits for verification the account is unverified and
    // holds the viewer role, with 'owner' parked in previous_role. Read literally ("unverified
    // and not privileged") that account would be open to an admin, who would then verify the
    // address they chose and get the owner role restored to it.
    it('an admin cannot change the email of an owner whose own email change is pending', async () => {
      const pending = await insertUser(tenantId, 'viewer', {
        verified: false,
        previous_email: `before-${rand()}@example.com`,
        previous_role: 'owner',
      });
      await expectRefused(asAdmin(), pending);
      await expectRefused(asOwner(), pending);
    });

    it.each([
      ['an admin', asAdmin],
      ['an owner', asOwner],
    ])('%s can correct the email of an invited (unverified) editor', async (_label, caller) => {
      const invited = await insertUser(tenantId, 'user', { verified: false });
      const mail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail');
      const next = nextEmail();

      await controller.updateUser(caller(), invited.id, { email: next });

      const after = await readUser(invited.id);
      expect(after.email).toBe(next);
      expect(after.verified).toBe(false);
      // Not the holder's own change: the role is kept and nothing is parked.
      expect(after.role).toBe('user');
      expect(after.previous_email).toBeNull();
      expect(after.previous_role).toBeNull();
      expect(mail.mock.calls.map(([options]) => options.to)).toEqual([next, invited.email]);
    });

    it('an admin can correct the email of an invited (unverified) viewer', async () => {
      const invited = await insertUser(tenantId, 'viewer', { verified: false });
      const next = nextEmail();
      await controller.updateUser(asAdmin(), invited.id, { email: next });
      expect((await readUser(invited.id)).email).toBe(next);
    });

    it('the account holder can change their own email; the role is parked until the new address is verified', async () => {
      const mail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail');
      const next = nextEmail();

      await controller.updateUser(asAdmin(), admin.id, { email: next }, PASSWORD_PROOF);

      const after = await readUser(admin.id);
      expect(after.email).toBe(next);
      expect(after.verified).toBe(false);
      expect(after.role).toBe('viewer');
      expect(after.previous_email).toBe(admin.email);
      expect(after.previous_role).toBe('admin');
      expect(mail.mock.calls.map(([options]) => options.to)).toEqual([next, admin.email]);
    });

    // Bug sweep records2-8: sending the current role and verified flag back wrote both over the reset.
    it('sending the current role and verified flag with an own email change does not keep them', async () => {
      const next = nextEmail();

      await controller.updateUser(asAdmin(), admin.id, { email: next, verified: true, role: 'admin' }, PASSWORD_PROOF);

      const after = await readUser(admin.id);
      expect(after.email).toBe(next);
      expect(after.verified).toBe(false);
      expect(after.role).toBe('viewer');
      expect(after.previous_email).toBe(admin.email);
      expect(after.previous_role).toBe('admin');
    });

    it('a real role change on another user is still saved', async () => {
      await controller.updateUser(asOwner(), admin.id, { role: 'user', verified: true });
      const after = await readUser(admin.id);
      expect(after.role).toBe('user');
      expect(after.verified).toBe(true);
    });

    // Somebody who mistyped the new address corrects it before confirming. The second change used to
    // park the unconfirmed address and the temporary viewer role, so they stayed a viewer for good.
    it('correcting a pending email change keeps the real address and role parked', async () => {
      const mistyped = nextEmail();
      const corrected = nextEmail();
      await controller.updateUser(asOwner(), owner.id, { email: mistyped }, PASSWORD_PROOF);
      await controller.updateUser(asOwner(), owner.id, { email: corrected }, PASSWORD_PROOF);

      const after = await readUser(owner.id);
      expect(after.email).toBe(corrected);
      expect(after.verified).toBe(false);
      expect(after.role).toBe('viewer');
      expect(after.previous_email).toBe(owner.email);
      expect(after.previous_role).toBe('owner');
    });

    // The user page sends the whole identity form, email included, on every save.
    it.each([
      ['the same address', (email: string) => email],
      ['the same address in another letter case', (email: string) => email.toUpperCase()],
    ])('an admin saving another user with %s is not refused and changes no email', async (_label, sent) => {
      const mail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail');

      await controller.updateUser(asAdmin(), owner.id, { email: sent(owner.email), first_name: 'Renamed' });

      const after = await readUser(owner.id);
      expect(after.email).toBe(owner.email);
      expect(after.verified).toBe(true);
      expect(after.role).toBe('owner');
      expect(mail).not.toHaveBeenCalled();
    });

    it('an editor still cannot update another user at all', async () => {
      const editor = await insertUser(tenantId, 'user');
      const invited = await insertUser(tenantId, 'user', { verified: false });
      const asEditor: IAuthKeyPayload = {
        tenant_id: tenantId,
        user_id: editor.id,
        session_id: 'owner-protection-editor',
        role: 'user',
      };
      await expect(controller.updateUser(asEditor, invited.id, { email: nextEmail() })).rejects.toThrow(ForbiddenError);
      expect((await readUser(invited.id)).email).toBe(invited.email);
    });
  });

  // Finding AUTH-1, second half. The per-account two-factor flag has no procedure of its own, so
  // this update is the only place it is written. It belongs to the account holder.
  describe("changing another account's two-factor flag (AUTH-1)", () => {
    it('an admin cannot turn off the owner two-factor flag', async () => {
      await expect(controller.updateUser(asAdmin(), owner.id, { two_factor_enabled: false })).rejects.toThrow(
        ForbiddenError,
      );
      expect((await readUser(owner.id)).two_factor_enabled).toBe(true);
    });

    it('an owner cannot turn off, or turn on, the two-factor flag of another user', async () => {
      const member = await insertUser(tenantId, 'user', { two_factor_enabled: true });
      await expect(controller.updateUser(asOwner(), member.id, { two_factor_enabled: false })).rejects.toThrow(
        ForbiddenError,
      );
      expect((await readUser(member.id)).two_factor_enabled).toBe(true);

      await expect(controller.updateUser(asOwner(), admin.id, { two_factor_enabled: true })).rejects.toThrow(
        ForbiddenError,
      );
      expect(Boolean((await readUser(admin.id)).two_factor_enabled)).toBe(false);
    });

    it('the flag is not refused, and not written, when another user is saved with its current value', async () => {
      await controller.updateUser(asAdmin(), owner.id, { two_factor_enabled: true, first_name: 'Renamed' });
      expect((await readUser(owner.id)).two_factor_enabled).toBe(true);
    });

    it('the account holder can switch their own two-factor flag', async () => {
      await controller.updateUser(asOwner(), owner.id, { two_factor_enabled: false }, PASSWORD_PROOF);
      expect((await readUser(owner.id)).two_factor_enabled).toBe(false);
      await controller.updateUser(asOwner(), owner.id, { two_factor_enabled: true });
      expect((await readUser(owner.id)).two_factor_enabled).toBe(true);
    });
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

    // AUTH-6 (REVIEW9.md): this path used to check the closed-beta approval only.
    it('refuses a suspended workspace and writes no session row', async () => {
      const { tenantId, credentialId } = await seedSignIn(true);
      await expect(
        passkeys.verifyAuthentication(assertion(credentialId), nonceFor(tenantId), '127.0.0.1', 'Vitest'),
      ).rejects.toThrow(ForbiddenError);
      expect(await sessionCount(tenantId)).toBe(0);
    });
  });

  describe('suspendTenant', () => {
    /** A signed-in workspace: one password session, whose refresh token is returned. */
    async function signedIn(): Promise<{ tenantId: string; email: string; credentialId: string; refresh: string }> {
      const seeded = await seedSignIn(false);
      const tokens = await controller.signIn({ email: seeded.email, password: PASSWORD });
      if (!('refresh_token' in tokens)) throw new Error('expected tokens');
      return { ...seeded, refresh: tokens.refresh_token };
    }
    const row = (tenantId: string) =>
      db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirstOrThrow();
    const suspended = { status: 403, message: expect.stringContaining('has been suspended') };

    it("ends the workspace's sessions and refuses renewal and all three kinds of sign-in", async () => {
      const target = await signedIn();
      const other = await signedIn();

      await suspendTenant(db, target.tenantId, 'test');

      expect((await row(target.tenantId)).suspended_at).not.toBeNull();
      expect(await sessionCount(target.tenantId)).toBe(0);
      await expect(controller.renewAuthToken(target.refresh)).rejects.toThrow(UnauthorizedError);

      await expect(controller.signIn({ email: target.email, password: PASSWORD })).rejects.toMatchObject(suspended);
      await db
        .updateTable('authusers')
        .set({ two_factor_code: hashToken('123456'), two_factor_expires_at: new Date(Date.now() + 60_000) })
        .where('tenant_id', '=', target.tenantId)
        .execute();
      await expect(controller.verify2FA(target.email, '123456')).rejects.toMatchObject(suspended);
      await expect(
        passkeys.verifyAuthentication(assertion(target.credentialId), nonceFor(target.tenantId), '127.0.0.1', 'Vitest'),
      ).rejects.toMatchObject(suspended);
      expect(await sessionCount(target.tenantId)).toBe(0);

      // Another workspace keeps its session, and can renew it.
      expect(await sessionCount(other.tenantId)).toBe(1);
      expect((await controller.renewAuthToken(other.refresh)).auth_token).toBeTypeOf('string');
    });

    it('ends the sessions of a workspace that was suspended before, and keeps its first suspension time', async () => {
      const { tenantId, refresh } = await signedIn();
      const before = new Date('2026-01-01T00:00:00Z');
      await db.updateTable('tenants').set({ suspended_at: before }).where('id', '=', tenantId).execute();
      // A session row that outlived the suspension is refused as suspended, not renewed.
      await expect(controller.renewAuthToken(refresh)).rejects.toMatchObject(suspended);
      expect(await sessionCount(tenantId)).toBe(1);

      await suspendTenant(db, tenantId, 'test');
      expect(await sessionCount(tenantId)).toBe(0);
      expect((await row(tenantId)).suspended_at).toEqual(before);
    });

    it('is undone with the transaction it was called in', async () => {
      const { tenantId } = await signedIn();
      await expect(
        BaseRepository.dbInstance.transaction().execute(async (trx) => {
          await suspendTenant(trx, tenantId, 'test');
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      expect((await row(tenantId)).suspended_at).toBeNull();
      expect(await sessionCount(tenantId)).toBe(1);
    });

    it('gives a suspended workspace and a waiting one their own message, suspension first', async () => {
      const { tenantId, email } = await seedSignIn(false);
      await db.updateTable('tenants').set({ approval_status: 'pending' }).where('id', '=', tenantId).execute();
      await expect(controller.signIn({ email, password: PASSWORD })).rejects.toMatchObject({
        status: 403,
        data: { reason: TENANT_PENDING_APPROVAL_REASON },
      });
      await db.updateTable('tenants').set({ suspended_at: new Date() }).where('id', '=', tenantId).execute();
      await expect(controller.signIn({ email, password: PASSWORD })).rejects.toMatchObject(suspended);
    });
  });

  afterEach(async () => {
    for (const tenantId of [...tenantsToPurge]) {
      await purgeTenant(tenantId);
      tenantsToPurge.delete(tenantId);
    }
  });
});
