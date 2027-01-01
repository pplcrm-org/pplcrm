import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { SettingsController } from './controller';

/**
 * The code sent by SMS that proves a workspace has a real mobile number. Without it a workspace cannot send
 * newsletters. How often a code may be requested is tested in controller.spec.ts.
 */
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const MINUTE = 60 * 1000;

describe('entering the code sent to the sending phone', () => {
  // Untyped on purpose: the generated insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const settings = new SettingsController();
  let auth: IAuthKeyPayload;
  let phone: string;

  beforeEach(async () => {
    const [tenant_id, user_id] = [rand(), rand()];
    phone = `+1416${2000000 + Math.floor(Math.random() * 7000000)}`;
    auth = { tenant_id, user_id, name: 'Sam Staff', session_id: 'spec', role: 'owner' };
    await db
      .insertInto('tenants')
      .values({ id: tenant_id, name: 'Phone', subscription_plan: 'free', subscription_status: 'active' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: user_id,
        tenant_id,
        email: `phone-${user_id}@example.com`,
        password: 'x',
        first_name: 'Sam',
        role: 'owner',
        createdby_id: user_id,
        updatedby_id: user_id,
      })
      .execute();
  });

  afterEach(async () => {
    const { tenant_id } = auth;
    await db
      .deleteFrom('rate_limits')
      .where('key', 'in', [
        `phoneVerifyRequest:${phone}`,
        `phoneVerifyRequest:${tenant_id}`,
        `phoneVerifyConfirm:${tenant_id}`,
        `sms:day:tenant:${tenant_id}`,
      ])
      .execute();
    for (const table of ['background_jobs', 'user_activity', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenant_id).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenant_id).execute();
  });

  /** Requests a code and reads it from the newest SMS that is waiting to be sent. */
  async function requestCode(): Promise<string> {
    await settings.requestPhoneVerification(auth, phone);
    const job = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', '=', auth.tenant_id)
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    expect(job.payload).toMatchObject({ type: 'send-sms', to: phone });
    return /\b\d{6}\b/.exec(job.payload.body)?.[0] ?? '';
  }
  const wrong = (code: string): string => (code === '123456' ? '654321' : '123456');
  const enter = (code: string): Promise<unknown> => settings.confirmPhoneVerification(auth, code);
  const tenant = (): Promise<{ sending_phone: string | null; sending_phone_verified_at: Date | null }> =>
    db.selectFrom('tenants').selectAll().where('id', '=', auth.tenant_id).executeTakeFirstOrThrow();

  it('the right code verifies the number, and works once', async () => {
    const code = await requestCode();
    await enter(` ${code} `);
    const row = await tenant();
    expect(row.sending_phone).toBe(phone);
    expect(row.sending_phone_verified_at).not.toBeNull();
    await expect(enter(code)).rejects.toThrow('No phone verification is in progress');
  });

  it('sends no code to a number outside Canada and the US', async () => {
    await expect(settings.requestPhoneVerification(auth, '+44 7700 900123')).rejects.toThrow(
      'Enter a mobile number in Canada or the US',
    );
    const jobs = await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', auth.tenant_id).execute();
    expect(jobs).toEqual([]);
  });

  it('a wrong code verifies nothing', async () => {
    const code = await requestCode();
    await expect(enter(wrong(code))).rejects.toThrow('Incorrect code');
    expect(await tenant()).toMatchObject({ sending_phone: null, sending_phone_verified_at: null });
  });

  async function guessWrong(times: number, code: string): Promise<void> {
    for (let i = 0; i < times; i++) await expect(enter(wrong(code))).rejects.toThrow('Incorrect code');
  }

  it('the right code still works after four wrong ones', async () => {
    const code = await requestCode();
    await guessWrong(4, code);
    await enter(code);
    expect((await tenant()).sending_phone_verified_at).not.toBeNull();
  });

  it('the right code no longer works after five wrong ones, and a new code does', async () => {
    const code = await requestCode();
    await guessWrong(5, code);
    await expect(enter(code)).rejects.toThrow('Too many incorrect codes');
    expect((await tenant()).sending_phone_verified_at).toBeNull();

    await enter(await requestCode());
    expect((await tenant()).sending_phone_verified_at).not.toBeNull();
  });

  it('says so when the workspace has used its text messages, and the code sent before still works', async () => {
    const code = await requestCode();
    await db.updateTable('tenants').set({ sms_daily_limit: 1 }).where('id', '=', auth.tenant_id).execute();

    await expect(settings.requestPhoneVerification(auth, phone)).rejects.toThrow(
      /reached its limit for text messages today\. Try again in about/,
    );

    await enter(code);
    expect((await tenant()).sending_phone_verified_at).not.toBeNull();
  });

  it('a code works for ten minutes', async () => {
    const code = await requestCode();
    const sentAgo = async (ms: number): Promise<void> => {
      const { phone_verification_expires_at: expires } = await db
        .selectFrom('tenants')
        .select('phone_verification_expires_at')
        .where('id', '=', auth.tenant_id)
        .executeTakeFirstOrThrow();
      await db
        .updateTable('tenants')
        .set({ phone_verification_expires_at: new Date(new Date(expires).getTime() - ms) })
        .where('id', '=', auth.tenant_id)
        .execute();
    };
    await sentAgo(11 * MINUTE);
    await expect(enter(code)).rejects.toThrow('expired');
    expect((await tenant()).sending_phone_verified_at).toBeNull();

    await sentAgo(-2 * MINUTE);
    await enter(code);
    expect((await tenant()).sending_phone_verified_at).not.toBeNull();
  });
});
