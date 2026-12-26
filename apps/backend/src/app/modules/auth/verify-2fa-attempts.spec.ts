import { afterEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { hashToken } from '../../lib/token-hash';
import { AuthController } from './controller';

/**
 * Per-account 2FA brute-force cap (SECURITY-REVIEW.md 2.5): a wrong OTP must
 * increment a counter, and once the cap is hit the code is invalidated so it
 * can't be ground down within its validity window.
 *
 * Against the real database: the count is increased inside the UPDATE itself (REVIEW12 D4:11), so a
 * mocked query cannot show the result. account-races.spec.ts covers attempts at the same moment.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

describe('verify2FA attempt cap', () => {
  let tenantId: string;
  let userId: string;

  async function setup(twoFactorAttempts: number, code: string | null = '111111') {
    [tenantId, userId] = [rand(), rand()];
    await db.insertInto('tenants').values({ id: tenantId, name: '2FA cap', approval_status: 'approved' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `cap-${userId}@example.com`,
        password: 'x',
        first_name: 'Cap',
        verified: true,
        role: 'owner',
        two_factor_code: code ? hashToken(code) : null, // the real (hashed) OTP
        two_factor_expires_at: code ? new Date(Date.now() + 60_000) : null,
        two_factor_attempts: twoFactorAttempts,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return new AuthController();
  }

  const stored = () =>
    db
      .selectFrom('authusers')
      .select(['two_factor_code', 'two_factor_expires_at', 'two_factor_attempts'])
      .where('id', '=', userId)
      .executeTakeFirst();

  afterEach(async () => {
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('increments the attempt counter on a wrong code', async () => {
    const controller = await setup(0);
    await expect(controller.verify2FA(`cap-${userId}@example.com`, '000000')).rejects.toThrow(
      'That code is not correct. Check it and try again.',
    );
    expect(await stored()).toMatchObject({ two_factor_code: hashToken('111111'), two_factor_attempts: 1 });
  });

  it('invalidates the code once the cap is reached', async () => {
    const controller = await setup(4); // this wrong guess is the 5th
    await expect(controller.verify2FA(`cap-${userId}@example.com`, '000000')).rejects.toThrow(
      /Too many incorrect codes/,
    );
    expect(await stored()).toEqual({ two_factor_code: null, two_factor_expires_at: null, two_factor_attempts: 0 });
  });

  it('answers an account that has no code like a wrong code, and counts nothing', async () => {
    const controller = await setup(0, null);
    await expect(controller.verify2FA(`cap-${userId}@example.com`, '000000')).rejects.toThrow(
      'That code is not correct. Check it and try again.',
    );
    expect(await stored()).toMatchObject({ two_factor_code: null, two_factor_attempts: 0 });
  });
});
