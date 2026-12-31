import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthController } from './controller';
import { BaseRepository } from '../../lib/base.repo';
import { BadRequestError, PreconditionFailedError } from '../../errors/app-errors';
import { MFA_REQUIRED_SETTING_KEY } from '../../../../../../libs/common/src';
import { hashPassword } from '../../lib/password-hash';
import { hashToken } from '../../lib/token-hash';

/**
 * Finding BEQ-4: the single-use and expiry rules of the two emailed/texted codes had no test.
 *
 *  - two-factor sign-in code (`verify2FA`): expires, is consumed on success (replay refused), a
 *    wrong guess does not consume the right code, and 5 wrong guesses invalidate it.
 *  - password-reset code (`resetPassword`): expires after 15 minutes for an established account,
 *    is consumed on success, and a successful reset deletes the user's sessions.
 *
 * Real database; users are inserted directly (signUp runs argon2 and seeds demo data). Expiry is
 * controlled by writing the expiry / created-at columns, plus one test that moves `Date` forward.
 */

vi.mock('../../lib/hibp', () => ({
  getPwnedCount: vi.fn().mockResolvedValue(0),
}));

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const MINUTE_MS = 60 * 1000;
const OTP = '482913';
const NEW_PASSWORD = 'AnotherStrong1!';
const MAX_2FA_ATTEMPTS = 5; // mirrors the private constant in auth/controller.ts

interface Seeded {
  tenantId: string;
  userId: string;
  email: string;
}

const seededTenants: string[] = [];

async function seedUser(opts: {
  twoFactorCode?: string | null;
  twoFactorExpiresAt?: Date | null;
  resetCode?: string | null;
  resetCodeCreatedAt?: Date | null;
  password?: string;
  twoFactorEnabled?: boolean;
}): Promise<Seeded> {
  const tenantId = rand();
  const userId = rand();
  const email = `bq4-${userId}@example.com`;
  seededTenants.push(tenantId);
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: 'BEQ-4 spec', slug: `bq4${tenantId}`, approval_status: 'approved' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email,
      password: opts.password ? await hashPassword(opts.password) : 'old-password-hash',
      first_name: 'Spec',
      last_name: 'User',
      verified: true,
      role: 'owner',
      two_factor_enabled: opts.twoFactorEnabled ?? true,
      two_factor_code: opts.twoFactorCode ? hashToken(opts.twoFactorCode) : null,
      two_factor_expires_at: opts.twoFactorExpiresAt ?? null,
      two_factor_attempts: 0,
      password_reset_code: opts.resetCode ? hashToken(opts.resetCode) : null,
      password_reset_code_created_at: opts.resetCodeCreatedAt ?? null,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  return { tenantId, userId, email };
}

async function seedSession(tenantId: string, userId: string): Promise<void> {
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(`bq4-session-${rand()}`),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + 60 * MINUTE_MS),
    })
    .execute();
}

const sessionCount = async (userId: string): Promise<number> =>
  (await db.selectFrom('sessions').select('id').where('user_id', '=', userId).execute()).length;

const userRow = (userId: string) =>
  db.selectFrom('authusers').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();

async function cleanTenant(tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('two-factor sign-in code: expiry, replay, attempt limit', () => {
  let controller: AuthController;

  beforeAll(() => {
    controller = new AuthController();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const id of seededTenants.splice(0)) await cleanTenant(id);
  });

  it('control: a fresh, correct code signs in and creates exactly one session', async () => {
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + 5 * MINUTE_MS) });
    const tokens = await controller.verify2FA(u.email, OTP);
    expect('auth_token' in tokens).toBe(true);
    expect(await sessionCount(u.userId)).toBe(1);
  });

  it('refuses a correct code that is past its expiry, and creates no session', async () => {
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() - 1000) });
    const err = await controller.verify2FA(u.email, OTP).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toMatch(/expired/i);
    expect(await sessionCount(u.userId)).toBe(0);
  });

  it('refuses a code once the clock moves past its expiry (Date faked, no sleeping)', async () => {
    const start = Date.now();
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(start + 5 * MINUTE_MS) });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start + 5 * MINUTE_MS + 1000);
    await expect(controller.verify2FA(u.email, OTP)).rejects.toThrow(/expired/i);
    expect(await sessionCount(u.userId)).toBe(0);
  });

  it('accepts a code one minute before its expiry (boundary control)', async () => {
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + MINUTE_MS) });
    const tokens = await controller.verify2FA(u.email, OTP);
    expect('auth_token' in tokens).toBe(true);
  });

  it('refuses the same code the second time (replay) and creates no second session', async () => {
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + 5 * MINUTE_MS) });
    await controller.verify2FA(u.email, OTP);
    expect((await userRow(u.userId)).two_factor_code).toBeNull();

    await expect(controller.verify2FA(u.email, OTP)).rejects.toThrow(
      'That code is not correct. Check it and try again.',
    );
    expect(await sessionCount(u.userId)).toBe(1);
  });

  it('a wrong code does not consume the right one: the right code still works afterwards', async () => {
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + 5 * MINUTE_MS) });
    await expect(controller.verify2FA(u.email, '000000')).rejects.toThrow(
      'That code is not correct. Check it and try again.',
    );

    const afterWrong = await userRow(u.userId);
    expect(afterWrong.two_factor_code).toBe(hashToken(OTP));
    expect(Number(afterWrong.two_factor_attempts)).toBe(1);

    const tokens = await controller.verify2FA(u.email, OTP);
    expect('auth_token' in tokens).toBe(true);
    expect(Number((await userRow(u.userId)).two_factor_attempts)).toBe(0);
  });

  it(`the ${MAX_2FA_ATTEMPTS}th wrong guess invalidates the code; the right code is refused afterwards`, async () => {
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + 5 * MINUTE_MS) });
    for (let i = 1; i < MAX_2FA_ATTEMPTS; i += 1) {
      await expect(controller.verify2FA(u.email, '000000')).rejects.toThrow(
        'That code is not correct. Check it and try again.',
      );
    }
    // still valid after 4 wrong guesses
    expect((await userRow(u.userId)).two_factor_code).toBe(hashToken(OTP));

    await expect(controller.verify2FA(u.email, '000000')).rejects.toThrow(/Too many incorrect codes/);
    const locked = await userRow(u.userId);
    expect(locked.two_factor_code).toBeNull();
    expect(locked.two_factor_expires_at).toBeNull();

    await expect(controller.verify2FA(u.email, OTP)).rejects.toThrow(
      'That code is not correct. Check it and try again.',
    );
    expect(await sessionCount(u.userId)).toBe(0);
  });

  it('four wrong guesses followed by the right code still succeeds (limit is not hit early)', async () => {
    const u = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + 5 * MINUTE_MS) });
    for (let i = 1; i < MAX_2FA_ATTEMPTS; i += 1) {
      await expect(controller.verify2FA(u.email, '000000')).rejects.toThrow(
        'That code is not correct. Check it and try again.',
      );
    }
    const tokens = await controller.verify2FA(u.email, OTP);
    expect('auth_token' in tokens).toBe(true);
  });

  it("one user's wrong guesses do not count against another user", async () => {
    const a = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + 5 * MINUTE_MS) });
    const b = await seedUser({ twoFactorCode: OTP, twoFactorExpiresAt: new Date(Date.now() + 5 * MINUTE_MS) });
    for (let i = 0; i < MAX_2FA_ATTEMPTS; i += 1) {
      await controller.verify2FA(a.email, '000000').catch(() => undefined);
    }
    expect((await userRow(a.userId)).two_factor_code).toBeNull();
    expect((await userRow(b.userId)).two_factor_code).toBe(hashToken(OTP));
    const tokens = await controller.verify2FA(b.email, OTP);
    expect('auth_token' in tokens).toBe(true);
  });
});

describe('a workspace that requires two-step sign-in for everybody', () => {
  const PASSWORD = 'Correct-Horse-Battery-42!';
  let controller: AuthController;
  let sentCodes: { to: string; code: string | undefined }[];

  beforeEach(() => {
    controller = new AuthController();
    sentCodes = [];
    // The code leaves the server only in this email; the database keeps a hash of it.
    vi.spyOn((controller as any).mailService, 'sendMail').mockImplementation((mail: any): void => {
      sentCodes.push({ to: mail.to, code: /\b(\d{6})\b/.exec(String(mail.text))?.[1] });
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const id of seededTenants.splice(0)) await cleanTenant(id);
  });

  /** A user who did not switch two-step sign-in on. `rule` is the setting of the workspace, null when never set. */
  async function seedMember(rule: boolean | null): Promise<Seeded> {
    const member = await seedUser({ password: PASSWORD, twoFactorEnabled: false });
    if (rule !== null) {
      await db
        .insertInto('settings')
        .values({
          tenant_id: member.tenantId,
          key: MFA_REQUIRED_SETTING_KEY,
          value: JSON.stringify(rule),
          createdby_id: member.userId,
          updatedby_id: member.userId,
        })
        .execute();
    }
    return member;
  }
  const signIn = (email: string, device = 'Laptop') =>
    controller.signIn({ email, password: PASSWORD }, '203.0.113.7', device);

  it('asks a user who did not switch it on for a code on a new device, and gives no session before it', async () => {
    const member = await seedMember(true);

    expect(await signIn(member.email)).toEqual({ requires2FA: true, email: member.email });
    expect(await sessionCount(member.userId)).toBe(0);
    expect(sentCodes).toEqual([{ to: member.email, code: expect.stringMatching(/^\d{6}$/) }]);

    const tokens = await controller.verify2FA(member.email, sentCodes[0]?.code ?? '', '203.0.113.7', 'Laptop');
    expect(tokens.auth_token).toBeTypeOf('string');
    expect(await sessionCount(member.userId)).toBe(1);

    // The laptop is known now. A phone is not.
    expect(await signIn(member.email)).toHaveProperty('auth_token');
    expect(await sessionCount(member.userId)).toBe(2);
    expect(await signIn(member.email, 'Phone')).toEqual({ requires2FA: true, email: member.email });
    expect(await sessionCount(member.userId)).toBe(2);
  });

  it.each([
    ['is off', false],
    ['was never set', null],
  ])('asks for no code when the rule %s, also while another workspace has it', async (_state, rule) => {
    await seedMember(true);
    const member = await seedMember(rule);

    expect(await signIn(member.email)).toHaveProperty('auth_token');
    expect(await sessionCount(member.userId)).toBe(1);
    expect(sentCodes).toEqual([]);
  });
});

describe('password-reset code: expiry, replay, session invalidation', () => {
  const RESET_CODE = 'reset-code-value-1234567890abcdef';
  let controller: AuthController;

  beforeAll(() => {
    controller = new AuthController();
  });

  // The reset path measures the code's age against the database clock; pin it to the process
  // wall clock so a Postgres/Node time-zone difference cannot skew the result (same approach as
  // controller.spec.ts), and keep the confirmation email from touching the mail queue.
  beforeEach(() => {
    vi.spyOn(BaseRepository.prototype, 'nowTime').mockImplementation(
      () => Promise.resolve({ rows: [{ now: new Date() }] }) as any,
    );
    vi.spyOn((controller as any).mailService, 'enqueueMail').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const id of seededTenants.splice(0)) await cleanTenant(id);
  });

  it('control: a fresh code resets the password, is cleared, and deletes the user sessions', async () => {
    const u = await seedUser({ resetCode: RESET_CODE, resetCodeCreatedAt: new Date(Date.now() - MINUTE_MS) });
    await seedSession(u.tenantId, u.userId);
    await seedSession(u.tenantId, u.userId);
    expect(await sessionCount(u.userId)).toBe(2);

    await controller.resetPassword(NEW_PASSWORD, RESET_CODE);

    const row = await userRow(u.userId);
    expect(row.password).not.toBe('old-password-hash');
    expect(row.password_reset_code).toBeNull();
    expect(row.password_reset_code_created_at).toBeNull();
    expect(await sessionCount(u.userId)).toBe(0);
  });

  it('a reset removes only that user sessions, not another user in the same or another tenant', async () => {
    const u = await seedUser({ resetCode: RESET_CODE, resetCodeCreatedAt: new Date(Date.now() - MINUTE_MS) });
    const other = await seedUser({});
    await seedSession(u.tenantId, u.userId);
    await seedSession(other.tenantId, other.userId);

    await controller.resetPassword(NEW_PASSWORD, RESET_CODE);

    expect(await sessionCount(u.userId)).toBe(0);
    expect(await sessionCount(other.userId)).toBe(1);
  });

  it('refuses a code older than 15 minutes; password and sessions are untouched', async () => {
    const u = await seedUser({ resetCode: RESET_CODE, resetCodeCreatedAt: new Date(Date.now() - 16 * MINUTE_MS) });
    await seedSession(u.tenantId, u.userId);

    const err = await controller.resetPassword(NEW_PASSWORD, RESET_CODE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PreconditionFailedError);
    expect((err as Error).message).toMatch(/expired/i);

    const row = await userRow(u.userId);
    expect(row.password).toBe('old-password-hash');
    expect(row.password_reset_code).toBe(hashToken(RESET_CODE));
    expect(await sessionCount(u.userId)).toBe(1);
  });

  it('accepts a code that is 14 minutes old (boundary control)', async () => {
    const u = await seedUser({ resetCode: RESET_CODE, resetCodeCreatedAt: new Date(Date.now() - 14 * MINUTE_MS) });
    await controller.resetPassword(NEW_PASSWORD, RESET_CODE);
    expect((await userRow(u.userId)).password).not.toBe('old-password-hash');
  });

  it('refuses the same code the second time (replay); the first new password stays', async () => {
    const u = await seedUser({ resetCode: RESET_CODE, resetCodeCreatedAt: new Date(Date.now() - MINUTE_MS) });
    await controller.resetPassword(NEW_PASSWORD, RESET_CODE);
    const afterFirst = (await userRow(u.userId)).password;

    await expect(controller.resetPassword('Different2Strong!', RESET_CODE)).rejects.toThrow(
      'This password reset link is invalid or has expired. Request a new one.',
    );
    expect((await userRow(u.userId)).password).toBe(afterFirst);
  });

  it('refuses an unknown code and changes nothing', async () => {
    const u = await seedUser({ resetCode: RESET_CODE, resetCodeCreatedAt: new Date(Date.now() - MINUTE_MS) });
    await expect(controller.resetPassword(NEW_PASSWORD, 'not-the-real-code')).rejects.toThrow(PreconditionFailedError);
    const row = await userRow(u.userId);
    expect(row.password).toBe('old-password-hash');
    expect(row.password_reset_code).toBe(hashToken(RESET_CODE));
  });
});
