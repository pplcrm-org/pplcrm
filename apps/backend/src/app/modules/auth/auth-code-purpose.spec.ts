import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { PreconditionFailedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { hashPassword } from '../../lib/password-hash';
import { hashToken } from '../../lib/token-hash';
import { AuthController } from './controller';
import type { AuthCodePurpose } from './repositories/authusers.repo';
import {
  AuthUsersRepo,
  EMAIL_VERIFY_CODE_PREFIX,
  authCodeLookupForms,
  storedAuthCode,
} from './repositories/authusers.repo';

/**
 * Finding N-3: one column (`authusers.password_reset_code`) held the code of every emailed link,
 * and `resetPassword` accepted whatever it found there. A code mailed to prove an email address
 * (signup, "resend verification", email change) could therefore be used to set a password.
 *
 * The purpose is now part of the stored value. These tests mint each code through the real flow
 * that mails it and assert which endpoint accepts it:
 *
 *   minted by                                   purpose          resetPassword   verifyEmail
 *   updateUser (email change)                   email-verify     refused         accepted
 *   resendVerificationEmail                     email-verify     refused         accepted
 *   sendPasswordResetEmail                      password-reset   accepted
 *   adminTriggerPasswordReset                   password-reset   accepted
 *   adminResendInvite (invitation activation)   password-reset   accepted
 *
 * Real database; users are inserted directly (signUp seeds a whole demo workspace).
 */

vi.mock('../../lib/hibp', () => ({
  getPwnedCount: vi.fn().mockResolvedValue(0),
}));

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const OLD_PASSWORD = 'OldStrongPassword1!';
const PASSWORD_PROOF = { method: 'password', password: OLD_PASSWORD } as const;
/** Set once in beforeAll. */
let oldPasswordHash: string;
const NEW_PASSWORD = 'AnotherStrong1!';
const MINUTE_MS = 60 * 1000;
const INVALID_RESET_LINK = 'This password reset link is invalid or has expired. Request a new one.';

interface Seeded {
  tenantId: string;
  userId: string;
  email: string;
}

interface MintedCode {
  purpose: AuthCodePurpose;
  code: string;
}

const seededTenants: string[] = [];

async function seedTenant(): Promise<string> {
  const tenantId = rand();
  seededTenants.push(tenantId);
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'N-3 spec', slug: `n3${tenantId}`, approval_status: 'approved' })
    .execute();
  return tenantId;
}

async function seedUser(tenantId: string, overrides: Record<string, unknown> = {}): Promise<Seeded> {
  const userId = rand();
  const email = `n3-${userId}@example.com`;
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email,
      password: oldPasswordHash,
      first_name: 'Spec',
      last_name: 'User',
      verified: true,
      role: 'owner',
      createdby_id: userId,
      updatedby_id: userId,
      ...overrides,
    })
    .execute();
  return { tenantId, userId, email };
}

const userRow = (userId: string) =>
  db.selectFrom('authusers').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();

async function cleanTenant(tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('profiles').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

const authOf = (user: Seeded, role: 'owner' | 'admin'): IAuthKeyPayload => ({
  tenant_id: user.tenantId,
  user_id: user.userId,
  session_id: `n3-session-${user.userId}`,
  role,
});

describe('storedAuthCode: the purpose is part of the stored value', () => {
  const CODE = 'a'.repeat(64);

  it('stores a password-reset code as the bare hash, the form already-mailed reset and invitation links use', () => {
    expect(storedAuthCode(CODE, 'password-reset')).toBe(hashToken(CODE));
  });

  it('stores an email-verification code as the hash behind a prefix no hash can start with', () => {
    const stored = storedAuthCode(CODE, 'email-verify');
    expect(stored).toBe(`${EMAIL_VERIFY_CODE_PREFIX}${hashToken(CODE)}`);
    expect(hashToken(CODE)).toMatch(/^[0-9a-f]{64}$/);
    expect(EMAIL_VERIFY_CODE_PREFIX).not.toMatch(/^[0-9a-f]+$/);
  });

  it('a password-reset lookup matches the password-reset form only', () => {
    expect(authCodeLookupForms(CODE, 'password-reset')).toEqual([hashToken(CODE)]);
    expect(authCodeLookupForms(CODE, 'password-reset')).not.toContain(storedAuthCode(CODE, 'email-verify'));
  });

  // No input to a password-reset lookup reproduces the email-verification form: the lookup value
  // is always a bare hash. In particular, submitting the prefix in front of the code (or of its
  // hash) does not, which is what hashing `prefix + code` would have allowed.
  it.each([
    ['the prefix and the code', `${EMAIL_VERIFY_CODE_PREFIX}${CODE}`],
    ['the prefix and the hash of the code', `${EMAIL_VERIFY_CODE_PREFIX}${hashToken(CODE)}`],
    ['the stored value itself', storedAuthCode(CODE, 'email-verify')],
  ])('submitting %s as a reset code does not produce the email-verification form', (_label, submitted) => {
    expect(authCodeLookupForms(submitted, 'password-reset')).not.toContain(storedAuthCode(CODE, 'email-verify'));
  });
});

describe('a code is accepted only by the endpoint it was minted for (N-3)', () => {
  let controller: AuthController;
  let minted: MintedCode[];

  beforeAll(async () => {
    oldPasswordHash = await hashPassword(OLD_PASSWORD);
    controller = new AuthController();
  });

  beforeEach(() => {
    // The code's age is measured against the database clock; pin it to the process wall clock so
    // a Postgres/Node time-zone difference cannot skew it (same approach as controller.spec.ts).
    vi.spyOn(BaseRepository.prototype, 'nowTime').mockImplementation(
      () => Promise.resolve({ rows: [{ now: new Date() }] }) as any,
    );
    vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail').mockResolvedValue(undefined);

    // The plaintext code exists only in the return value of the minting call (the database keeps
    // a hash), so record it there, together with the purpose the caller asked for.
    minted = [];
    const original = AuthUsersRepo.prototype.addPasswordResetCode;
    vi.spyOn(AuthUsersRepo.prototype, 'addPasswordResetCode').mockImplementation(async function (
      this: AuthUsersRepo,
      ...args: Parameters<typeof original>
    ) {
      const result = await original.apply(this, args);
      if (result) minted.push({ purpose: args[1], code: result.password_reset_code });
      return result;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const id of seededTenants.splice(0)) await cleanTenant(id);
  });

  function onlyMinted(): MintedCode {
    expect(minted).toHaveLength(1);
    const [entry] = minted;
    if (!entry) throw new Error('no code was minted');
    return entry;
  }

  /** resetPassword refuses `submitted`; the password and the stored code are untouched. */
  async function expectResetRefused(userId: string, submitted: string): Promise<void> {
    const before = await userRow(userId);
    const err = await controller.resetPassword(NEW_PASSWORD, submitted).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PreconditionFailedError);
    expect((err as Error).message).toBe(INVALID_RESET_LINK);
    const after = await userRow(userId);
    expect(after.password).toBe(oldPasswordHash);
    expect(after.password_reset_code).toBe(before.password_reset_code);
    expect(after.verified).toBe(before.verified);
  }

  describe('email-verification codes', () => {
    it('the code mailed for an email change is refused by resetPassword and accepted by verifyEmail', async () => {
      const tenantId = await seedTenant();
      const user = await seedUser(tenantId, { role: 'admin' });
      // A second owner, so parking this admin's role leaves the workspace with an owner.
      await seedUser(tenantId, { role: 'owner' });
      const nextEmail = `n3-next-${rand()}@example.com`;

      await controller.updateUser(authOf(user, 'admin'), user.userId, { email: nextEmail }, PASSWORD_PROOF);

      const { code, purpose } = onlyMinted();
      expect(purpose).toBe('email-verify');
      expect((await userRow(user.userId)).password_reset_code).toBe(storedAuthCode(code, 'email-verify'));

      await expectResetRefused(user.userId, code);
      await expectResetRefused(user.userId, `${EMAIL_VERIFY_CODE_PREFIX}${code}`);
      await expectResetRefused(user.userId, `${EMAIL_VERIFY_CODE_PREFIX}${hashToken(code)}`);
      await expectResetRefused(user.userId, storedAuthCode(code, 'email-verify'));

      // The same code still does the one thing it was minted for.
      await expect(controller.verifyEmail(code)).resolves.toEqual({ success: true });
      const after = await userRow(user.userId);
      expect(after.email).toBe(nextEmail);
      expect(after.verified).toBe(true);
      expect(after.role).toBe('admin');
      expect(after.previous_email).toBeNull();
      expect(after.password_reset_code).toBeNull();
      expect(after.password).toBe(oldPasswordHash);
    });

    it('the code mailed by "resend verification" is refused by resetPassword and accepted by verifyEmail', async () => {
      const user = await seedUser(await seedTenant(), { verified: false });

      await controller.resendVerificationEmail(user.email);

      const { code, purpose } = onlyMinted();
      expect(purpose).toBe('email-verify');
      await expectResetRefused(user.userId, code);

      await expect(controller.verifyEmail(code)).resolves.toEqual({ success: true });
      const after = await userRow(user.userId);
      expect(after.verified).toBe(true);
      expect(after.password).toBe(oldPasswordHash);
    });

    it('an email-verification code cannot be replayed at verifyEmail', async () => {
      const user = await seedUser(await seedTenant(), { verified: false });
      await controller.resendVerificationEmail(user.email);
      const { code } = onlyMinted();

      await controller.verifyEmail(code);
      await expect(controller.verifyEmail(code)).rejects.toThrow();
    });

    it('refuses an email-verification code older than 24 hours', async () => {
      const user = await seedUser(await seedTenant(), { verified: false });
      await controller.resendVerificationEmail(user.email);
      const { code } = onlyMinted();
      await db
        .updateTable('authusers')
        .set({ password_reset_code_created_at: new Date(Date.now() - 25 * 60 * MINUTE_MS) })
        .where('id', '=', user.userId)
        .execute();

      await expect(controller.verifyEmail(code)).rejects.toThrow(/expired/i);
      expect((await userRow(user.userId)).verified).toBe(false);
    });

    // Verification links mailed before the prefix existed were stored as the bare hash. They stay
    // valid for their 24 hours; verifyEmail only ever marks the address as verified.
    it('a verification link stored in the old, un-prefixed form is still accepted by verifyEmail', async () => {
      const legacyCode = `legacy-${rand()}-${rand()}`;
      const user = await seedUser(await seedTenant(), {
        verified: false,
        password_reset_code: hashToken(legacyCode),
        password_reset_code_created_at: new Date(Date.now() - MINUTE_MS),
      });

      await expect(controller.verifyEmail(legacyCode)).resolves.toEqual({ success: true });
      expect((await userRow(user.userId)).verified).toBe(true);
    });
  });

  describe('password-reset and invitation codes', () => {
    it('the code mailed by "forgot password" resets the password', async () => {
      const user = await seedUser(await seedTenant());

      await controller.sendPasswordResetEmail(user.email);

      const { code, purpose } = onlyMinted();
      expect(purpose).toBe('password-reset');
      // The bare hash: the form reset links already in inboxes were stored in.
      expect((await userRow(user.userId)).password_reset_code).toBe(hashToken(code));

      await controller.resetPassword(NEW_PASSWORD, code);

      const after = await userRow(user.userId);
      expect(after.password).not.toBe(oldPasswordHash);
      expect(after.password_reset_code).toBeNull();
    });

    // accounts-public-4: the reset marked the new address as verified but left the role at the
    // 'viewer' it is held at during an email change, and the confirmation link no longer worked.
    it('a reset during an email change completes the change and gives the role back', async () => {
      const user = await seedUser(await seedTenant(), { role: 'owner' });
      const nextEmail = `n3-next-${rand()}@example.com`;
      await controller.updateUser(authOf(user, 'owner'), user.userId, { email: nextEmail }, PASSWORD_PROOF);
      expect(await userRow(user.userId)).toMatchObject({ role: 'viewer', previous_role: 'owner' });
      minted = [];

      await controller.sendPasswordResetEmail(nextEmail);
      await controller.resetPassword(NEW_PASSWORD, onlyMinted().code);

      expect(await userRow(user.userId)).toMatchObject({
        email: nextEmail,
        role: 'owner',
        verified: true,
        previous_email: null,
        previous_role: null,
      });
    });

    it('a reset with no email change pending leaves the role alone', async () => {
      const user = await seedUser(await seedTenant(), { role: 'admin', previous_role: 'owner' });
      await controller.sendPasswordResetEmail(user.email);
      await controller.resetPassword(NEW_PASSWORD, onlyMinted().code);
      expect((await userRow(user.userId)).role).toBe('admin');
    });

    it('the code mailed by an administrator-triggered reset resets the password', async () => {
      const tenantId = await seedTenant();
      const owner = await seedUser(tenantId);
      const member = await seedUser(tenantId, { role: 'user' });

      await controller.adminTriggerPasswordReset(authOf(owner, 'owner'), member.userId);

      const { code, purpose } = onlyMinted();
      expect(purpose).toBe('password-reset');
      await controller.resetPassword(NEW_PASSWORD, code);
      expect((await userRow(member.userId)).password).not.toBe(oldPasswordHash);
    });

    it('the code in an invitation activates the account: sets the password and verifies it', async () => {
      const tenantId = await seedTenant();
      const owner = await seedUser(tenantId);
      const invited = await seedUser(tenantId, { role: 'user', verified: false });

      await controller.adminResendInvite(authOf(owner, 'owner'), invited.userId);

      const { code, purpose } = onlyMinted();
      expect(purpose).toBe('password-reset');
      const beforeActivation = await userRow(invited.userId);
      expect(beforeActivation.password_reset_code).toBe(hashToken(code));

      await controller.resetPassword(NEW_PASSWORD, code);

      const after = await userRow(invited.userId);
      expect(after.verified).toBe(true);
      expect(after.password).not.toBe(beforeActivation.password);
      expect(after.password_reset_code).toBeNull();
    });

    it('a reset or invitation link stored before this change (bare hash) still works', async () => {
      const legacyCode = `legacy-reset-${rand()}-${rand()}`;
      const user = await seedUser(await seedTenant(), {
        password_reset_code: hashToken(legacyCode),
        password_reset_code_created_at: new Date(Date.now() - MINUTE_MS),
      });

      await controller.resetPassword(NEW_PASSWORD, legacyCode);
      expect((await userRow(user.userId)).password).not.toBe(oldPasswordHash);
    });
  });
});
