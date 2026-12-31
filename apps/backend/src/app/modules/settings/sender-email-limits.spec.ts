import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { SettingsController } from './controller';

/** Staff may type any address to verify as a sender, so a workspace causes at most 20 such emails a day (F-2). */
// Untyped on purpose: the generated insert types require every column that has a database default.
const db = BaseRepository.dbInstance as any;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

describe('sender verification emails in a day', () => {
  const settings = new SettingsController();
  let a: IAuthKeyPayload;
  let b: IAuthKeyPayload;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / DAY_MS) * DAY_MS + 60 * MINUTE_MS });
    [a, b] = [rand(), rand()].map((tenant_id) => ({
      tenant_id,
      user_id: rand(),
      name: 'Sam Staff',
      session_id: 'spec',
      role: 'owner',
    })) as [IAuthKeyPayload, IAuthKeyPayload];
    for (const { tenant_id } of [a, b])
      await db
        .insertInto('tenants')
        .values({ id: tenant_id, name: 'Senders', subscription_plan: 'free', subscription_status: 'active' })
        .execute();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const { tenant_id } of [a, b]) {
      await db.deleteFrom('rate_limits').where('key', 'like', `%${tenant_id}%`).execute();
      await db.deleteFrom('background_jobs').where('tenant_id', '=', tenant_id).execute();
      await db.deleteFrom('tenants').where('id', '=', tenant_id).execute();
    }
  });

  const request = (auth: IAuthKeyPayload) => settings.requestEmailVerification(auth, `sender-${rand()}@example.com`);
  const mails = async ({ tenant_id }: IAuthKeyPayload): Promise<number> =>
    (await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', tenant_id).execute()).length;

  it('sends the 20th and refuses the 21st, for that workspace only and until the next day', async () => {
    for (let i = 0; i < 20; i++) {
      await request(a);
      vi.setSystemTime(Date.now() + MINUTE_MS);
    }
    await expect(request(a)).rejects.toThrow('20 verification emails a day. Try again in about 23 hours.');
    expect(await mails(a)).toBe(20);

    await request(b);
    expect(await mails(b)).toBe(1);

    vi.setSystemTime(Date.now() + DAY_MS);
    await request(a);
    expect(await mails(a)).toBe(21);
  });
});
