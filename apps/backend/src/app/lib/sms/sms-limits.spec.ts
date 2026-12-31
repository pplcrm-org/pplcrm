import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../base.repo';
import { smsLimitMessage } from './sms-limits';
import { SmsService } from './sms.service';

/**
 * The limits on text messages, against the real database. Each test has its own day far in the future,
 * so the count shared by all workspaces is not shared with anything else that runs.
 */
const db = BaseRepository.dbInstance;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const TO = '+16135550142';
const OPERATOR = 'sms-limits-operator@example.com';
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('limits on text messages', () => {
  const service = new SmsService();
  const saved = { total: env.smsDailyLimitAllWorkspaces, operator: env.opsAlertEmail };
  let day: Date;
  let a: string;
  let b: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // The middle of a month, so that the next day is in the same one.
    day = new Date(Date.UTC(2100 + Math.floor(Math.random() * 5000), Math.floor(Math.random() * 12), 15, 12));
    vi.setSystemTime(day);
    env.opsAlertEmail = OPERATOR;
    a = rand();
    b = rand();
    await db
      .insertInto('tenants')
      .values([a, b].map((id) => ({ id, name: `Texts ${id}`, subscription_plan: 'movement' })))
      .execute();
  });

  afterEach(async () => {
    vi.useRealTimers();
    Object.assign(env, { smsDailyLimitAllWorkspaces: saved.total, opsAlertEmail: saved.operator });
    await db.deleteFrom('background_jobs').where('tenant_id', 'in', [a, b]).execute();
    await db
      .deleteFrom('background_jobs')
      .where('tenant_id', 'is', null)
      .where('payload', '@>', JSON.stringify({ to: OPERATOR }))
      .execute();
    await db
      .deleteFrom('background_jobs')
      .where('tenant_id', 'is', null)
      .where('payload', '@>', JSON.stringify({ to: TO }))
      .execute();
    await db.deleteFrom('tenants').where('id', 'in', [a, b]).execute();
    await db
      .deleteFrom('rate_limits')
      .where('key', 'like', 'sms:day:%')
      .where('window_start', '>', new Date('2099-01-01'))
      .execute();
  });

  const send = (tenant_id: string | null) => service.enqueueSms({ to: TO, body: 'Hi', tenant_id });
  const midnight = (): Date => new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS);

  async function sentToday(tenantId: string, count: number): Promise<void> {
    await db
      .insertInto('rate_limits')
      .values({ key: `sms:day:tenant:${tenantId}`, window_start: midnight(), count })
      .execute();
  }
  async function sentByAll(count: number): Promise<void> {
    await db.insertInto('rate_limits').values({ key: 'sms:day:all', window_start: midnight(), count }).execute();
  }
  async function sentThisMonth(tenantId: string, count: number): Promise<void> {
    await db
      .updateTable('tenants')
      .set({ sms_month: new Date().toISOString().slice(0, 7) + '-01', sms_count: count } as never)
      .where('id', '=', tenantId)
      .execute();
  }
  async function counts(): Promise<Record<string, number>> {
    const rows = await db
      .selectFrom('rate_limits')
      .select(['key', 'count'])
      .where('key', 'like', 'sms:day:%')
      .where('window_start', '=', midnight())
      .execute();
    return Object.fromEntries(rows.map((row) => [row.key, row.count]));
  }
  async function monthOf(tenantId: string): Promise<number> {
    const row = await db.selectFrom('tenants').select('sms_count').where('id', '=', tenantId).executeTakeFirstOrThrow();
    return row.sms_count;
  }
  async function texts(tenantId: string): Promise<number> {
    const rows = await db.selectFrom('background_jobs').select('id').where('tenant_id', '=', tenantId).execute();
    return rows.length;
  }
  async function operatorSubjects(): Promise<string[]> {
    const rows = await db
      .selectFrom('background_jobs')
      .select('payload')
      .where('tenant_id', 'is', null)
      .where('payload', '@>', JSON.stringify({ to: OPERATOR }))
      .orderBy('id')
      .execute();
    return rows.map((row) => (row.payload as unknown as { subject: string }).subject);
  }

  it('queues the 500th text of a day and refuses the 501st, for that workspace only and until the next day', async () => {
    await sentToday(a, 499);

    expect(await send(a)).toEqual({ status: 'queued' });
    expect(await send(a)).toEqual({
      status: 'limit',
      scope: 'workspace_day',
      endsAt: new Date(midnight().getTime() + DAY_MS),
    });
    expect(await send(b)).toEqual({ status: 'queued' });
    expect([await texts(a), await texts(b)]).toEqual([1, 1]);
    // The refused text is in none of the counts.
    expect(await counts()).toEqual({ [`sms:day:tenant:${a}`]: 500, [`sms:day:tenant:${b}`]: 1, 'sms:day:all': 2 });
    expect(await monthOf(a)).toBe(1);

    vi.setSystemTime(day.getTime() + DAY_MS);
    expect(await send(a)).toEqual({ status: 'queued' });
  });

  it('queues the 1,500th text of a month and refuses the 1,501st, for that workspace only and until the next month', async () => {
    await sentThisMonth(a, 1499);
    await sentThisMonth(b, 7);
    const nextMonth = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1));

    expect(await send(a)).toEqual({ status: 'queued' });
    expect(await send(a)).toEqual({ status: 'limit', scope: 'workspace_month', endsAt: nextMonth });
    expect(await send(b)).toEqual({ status: 'queued' });
    expect([await monthOf(a), await monthOf(b)]).toEqual([1500, 8]);

    vi.setSystemTime(nextMonth);
    expect(await send(a)).toEqual({ status: 'queued' });
    expect(await monthOf(a)).toBe(1);
  });

  it('queues the 1,500th text of a day for everybody and refuses the next, also for texts of no workspace', async () => {
    await sentByAll(1498);

    expect(await send(null)).toEqual({ status: 'queued' });
    expect(await send(a)).toEqual({ status: 'queued' });
    const refused = { status: 'limit', scope: 'all_workspaces_day' };
    expect(await send(a)).toMatchObject(refused);
    expect(await send(b)).toMatchObject(refused);
    expect(await send(null)).toMatchObject(refused);
    // A text refused for the total does not use up the workspace's own limits.
    expect(await counts()).toEqual({ [`sms:day:tenant:${a}`]: 1, 'sms:day:all': 1500 });
    expect([await monthOf(a), await monthOf(b)]).toEqual([1, 0]);
  });

  it('uses the limits the operator set for one workspace, up or down', async () => {
    await db
      .updateTable('tenants')
      .set({ sms_daily_limit: 502, sms_monthly_limit: 1502 })
      .where('id', '=', a)
      .execute();
    await db.updateTable('tenants').set({ sms_daily_limit: 0 }).where('id', '=', b).execute();
    await sentToday(a, 500);
    await sentThisMonth(a, 1500);

    expect(await send(a)).toEqual({ status: 'queued' });
    expect(await send(a)).toEqual({ status: 'queued' });
    expect(await send(a)).toMatchObject({ status: 'limit', scope: 'workspace_month' });
    expect(await send(b)).toMatchObject({ status: 'limit', scope: 'workspace_day' });
  });

  it('never passes a limit when many texts are queued at once', async () => {
    env.smsDailyLimitAllWorkspaces = 25;
    await sentToday(a, 490);
    const askers = Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? a : b));

    const results = await Promise.all(askers.map(send));

    expect(results.filter((r) => r.status === 'queued')).toHaveLength(25);
    expect((await texts(a)) + (await texts(b))).toBe(25);
    expect(await texts(a)).toBeLessThanOrEqual(10);
    expect((await counts())['sms:day:all']).toBe(25);
    expect([await monthOf(a), await monthOf(b)]).toEqual([await texts(a), await texts(b)]);
  });

  it('counts nothing when the business write is undone, and leaves that write alone when a limit is reached', async () => {
    await expect(
      db.transaction().execute(async (trx) => {
        await service.enqueueSms({ to: TO, body: 'Hi', tenant_id: a }, trx);
        throw new Error('undone');
      }),
    ).rejects.toThrow('undone');
    expect([await monthOf(a), await counts()]).toEqual([0, {}]);

    await sentToday(a, 500);
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('tenants').set({ name: 'Before the text' }).where('id', '=', a).execute();
      expect(await service.enqueueSms({ to: TO, body: 'Hi', tenant_id: a }, trx)).toMatchObject({ status: 'limit' });
      await trx.updateTable('tenants').set({ sms_daily_limit: 501 }).where('id', '=', a).execute();
    });
    const row = await db
      .selectFrom('tenants')
      .select(['name', 'sms_daily_limit'])
      .where('id', '=', a)
      .executeTakeFirst();
    expect(row).toEqual({ name: 'Before the text', sms_daily_limit: 501 });
  });

  describe('emails to the operator', () => {
    it('sends one at 80% of the month and one at the limit', async () => {
      await sentThisMonth(a, 1198);
      await send(a);
      expect(await operatorSubjects()).toEqual([]);
      await send(a);
      await send(a);
      const warned = [`pplCRM ops: tenant ${a} used 80% of its monthly texts`];
      expect(await operatorSubjects()).toEqual(warned);

      await sentThisMonth(a, 1498);
      await send(a);
      expect(await operatorSubjects()).toEqual(warned);
      await send(a);
      await send(a);
      await send(a);
      expect(await operatorSubjects()).toEqual([...warned, `pplCRM ops: tenant ${a} reached its monthly text limit`]);
    });

    it('sends one a day when a workspace, or everybody together, reaches the daily limit', async () => {
      await sentToday(a, 499);
      await Promise.all([send(a), send(a), send(a)]);
      expect(await operatorSubjects()).toEqual([`pplCRM ops: tenant ${a} reached its daily text limit`]);

      await sentByAllIs(1499);
      await Promise.all([send(b), send(b), send(null)]);
      expect((await operatorSubjects()).slice(1)).toEqual(['pplCRM ops: no more texts today for any workspace']);
    });

    async function sentByAllIs(count: number): Promise<void> {
      await db
        .updateTable('rate_limits')
        .set({ count })
        .where('key', '=', 'sms:day:all')
        .where('window_start', '=', midnight())
        .execute();
    }
  });

  it('says when texts work again', () => {
    const at = (ms: number) => new Date(day.getTime() + ms);
    expect(smsLimitMessage({ scope: 'workspace_day', endsAt: at(9 * HOUR_MS) }, day)).toBe(
      'Your workspace has reached its limit for text messages today. Try again in about 9 hours.',
    );
    expect(smsLimitMessage({ scope: 'workspace_month', endsAt: at(9 * DAY_MS) }, day)).toContain('in about 9 days');
    expect(smsLimitMessage({ scope: 'all_workspaces_day', endsAt: at(5 * 60_000) }, day)).toContain(
      'in about 5 minutes',
    );
  });
});
