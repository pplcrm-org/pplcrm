import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

/** What the replaced Stripe client is asked, and what it answers with. */
const platform = vi.hoisted(() => ({ list: vi.fn(), isMockMode: false }));
vi.mock('../../lib/stripe-platform-client', () => ({
  get isMockMode() {
    return platform.isMockMode;
  },
  getStripe: () => ({ events: { list: platform.list } }),
}));

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { FIRST_PERIOD_DAYS } from '../../lib/jobs/missed-event-checks';
import { STRIPE_EVENT_MAX_ATTEMPTS } from '../../lib/jobs/webhook-retry-policy';
import { WebhookEventWorker } from '../../lib/jobs/webhook-worker';
import type { SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { CONNECTED_EVENT_TYPES, PLATFORM_EVENT_TYPES } from '../missed-stripe-events';
import { STRIPE_ACCOUNT_ID_KEY, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY } from '../../modules/donations/stripe-connect';
import { WEBHOOK_EVENTS_RETENTION_DAYS } from './maintenance.handlers';
import { handleRecoverMissedEvents } from './missed-events.handlers';
import { handleOpsWatchdog } from './ops.handlers';

/**
 * G-1: Stripe stops delivering an event after three days. The daily job asks for the events of each account
 * and stores the ones that never arrived, for the same worker that handles delivered events.
 */

// The job and the watchdog read and write queue and `ops_heartbeats` rows of all workspaces.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const db = BaseRepository.dbInstance as any;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);
const HOUR_S = 3600;
const DAY_S = 24 * HOUR_S;
const GIFT_CENTS = 2500;

type FakeEvent = { id: string; type: string; created: number; data: { object: object } };

describe('the daily check for missed Stripe events', () => {
  let tenantId: string;
  let otherTenantId: string;
  let adminId: string;
  let personId: string;
  let account: string;
  let otherAccount: string;
  let sendMail: MockInstance<(options: SendMailOptions) => Promise<void>>;
  /** The events of each account at Stripe; the platform's own are under ''. Newest last. */
  let atStripe: Map<string, FakeEvent[]>;
  const saved = {
    webhook: env.stripeWebhookSecret,
    connect: env.stripeConnectWebhookSecret,
    ops: env.opsAlertEmail,
    sendgrid: env.sendgridApiKey,
  };

  const now = (): number => Math.floor(Date.now() / 1000);

  /** An event at Stripe, `ageS` seconds old. */
  const happened = (accountId: string, type: string, ageS: number, object: object = {}): FakeEvent => {
    const event = {
      id: `evt_${randomUUID()}`,
      type,
      created: now() - ageS,
      data: { object: { id: `obj_${rand()}`, ...object } },
    };
    atStripe.set(accountId, [...(atStripe.get(accountId) ?? []), event]);
    return event;
  };

  /** Lists like Stripe: newest first, at most `limit`, only the asked types and time. */
  const listLikeStripe = async (
    params: { types: string[]; created: { gte: number; lt: number }; limit: number; starting_after?: string },
    options?: { stripeAccount?: string },
  ) => {
    const all = [...(atStripe.get(options?.stripeAccount ?? '') ?? [])]
      .reverse()
      .sort((a, b) => b.created - a.created)
      .filter((e) => params.types.includes(e.type) && e.created >= params.created.gte && e.created < params.created.lt);
    const start = params.starting_after ? all.findIndex((e) => e.id === params.starting_after) + 1 : 0;
    return { data: all.slice(start, start + params.limit), has_more: all.length > start + params.limit };
  };

  const askedFor = (accountId?: string) =>
    platform.list.mock.calls.filter(([, options]) => options?.stripeAccount === accountId).map(([params]) => params);

  const storedEvents = (accountId?: string): Promise<any[]> => {
    const ids = (atStripe.get(accountId ?? '') ?? []).map((e) => e.id);
    return ids.length === 0
      ? Promise.resolve([])
      : db.selectFrom('webhook_events').selectAll().where('stripe_event_id', 'in', ids).orderBy('id').execute();
  };

  const stateName = (source: string): string => `missed_events:stripe:${source}`;
  const checkedUntil = async (source: string): Promise<string | undefined> => {
    const row = await db
      .selectFrom('ops_heartbeats')
      .select('details')
      .where('name', '=', stateName(source))
      .executeTakeFirst();
    return row?.details.checked_until;
  };

  /** Moves the last check of every source back, as if this many days had passed. */
  const daysPass = async (days: number): Promise<void> => {
    const rows = await db.selectFrom('ops_heartbeats').selectAll().where('name', 'like', 'missed\\_events:%').execute();
    for (const row of rows) {
      const back = (value: string | Date): Date => new Date(new Date(value).getTime() - days * DAY_S * 1000);
      const details = { ...row.details };
      if (details.checked_until) details.checked_until = back(details.checked_until).toISOString();
      if (details.refusal_reported_at) details.refusal_reported_at = back(details.refusal_reported_at).toISOString();
      await db
        .updateTable('ops_heartbeats')
        .set({ beat_at: back(row.beat_at), details: JSON.stringify(details) })
        .where('name', '=', row.name)
        .execute();
    }
  };

  /** The email the watchdog sends, or nothing if it is only about what other specs left in the database. */
  const report = async (): Promise<string> => {
    sendMail.mockClear();
    await handleOpsWatchdog(db);
    return sendMail.mock.calls
      .map(([mail]) => `${mail.subject}\n${mail.text}`)
      .filter((text) => text.includes('Missed Stripe and SendGrid events:'))
      .join('\n');
  };

  const removeState = async (): Promise<void> => {
    await db.deleteFrom('ops_heartbeats').where('name', 'like', 'missed\\_events:%').execute();
    await db.deleteFrom('background_jobs').where('tenant_id', 'is', null).execute();
  };

  const connect = (tenant: string, key: string, value: unknown) =>
    db
      .insertInto('settings')
      .values({ tenant_id: tenant, key, value: JSON.stringify(value) })
      .execute();

  beforeEach(async () => {
    await removeState();
    env.stripeWebhookSecret = 'whsec_spec';
    env.stripeConnectWebhookSecret = 'whsec_spec_connect';
    env.opsAlertEmail = 'ops@example.com';
    env.sendgridApiKey = undefined;
    platform.isMockMode = false;
    platform.list.mockReset().mockImplementation(listLikeStripe);
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    atStripe = new Map();
    [tenantId, otherTenantId, adminId] = [rand(), rand(), rand()];
    [account, otherAccount] = [`acct_${rand()}`, `acct_${rand()}`];

    const audit = { createdby_id: adminId, updatedby_id: adminId };
    await db
      .insertInto('tenants')
      .values([
        { id: tenantId, name: 'Missed events' },
        { id: otherTenantId, name: 'Missed events 2' },
      ])
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: adminId,
        tenant_id: tenantId,
        email: `missed-${adminId}@example.com`,
        password: 'x',
        first_name: 'Ada',
        last_name: 'Admin',
        verified: true,
        ...audit,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: adminId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('campaigns')
      .values({ id: rand(), tenant_id: tenantId, admin_id: adminId, name: 'Office', ...audit })
      .execute();
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await db
      .insertInto('persons')
      .values({ tenant_id: tenantId, household_id: household.id, first_name: 'Donor', ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    personId = String(person.id);
    await connect(tenantId, STRIPE_ACCOUNT_ID_KEY, account);
    await connect(otherTenantId, STRIPE_ACCOUNT_ID_KEY, otherAccount);
    // The first run of the watchdog in this file looks back only to here.
    await handleOpsWatchdog(db);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    Object.assign(env, {
      stripeWebhookSecret: saved.webhook,
      stripeConnectWebhookSecret: saved.connect,
      opsAlertEmail: saved.ops,
      sendgridApiKey: saved.sendgrid,
    });
    const ids = [...atStripe.values()].flat().map((e) => e.id);
    if (ids.length > 0) await db.deleteFrom('webhook_events').where('stripe_event_id', 'in', ids).execute();
    await removeState();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'webhook_events',
      'background_jobs',
      'user_activity',
      'donations',
      'persons',
      'households',
      'campaigns',
      'authusers',
      'settings',
    ]) {
      await db.deleteFrom(table).where('tenant_id', 'in', [tenantId, otherTenantId]).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', [tenantId, otherTenantId]).execute();
  });

  it('stores missed events as the two webhook routes do, each with its own workspace', async () => {
    const plan = happened('', 'invoice.paid', 5 * DAY_S);
    const gift = happened(account, 'invoice.payment_succeeded', 5 * DAY_S);
    const otherGift = happened(otherAccount, 'charge.refunded', 4 * DAY_S);

    await handleRecoverMissedEvents(db);

    const expected = { status: 'pending', attempts: 0, max_attempts: STRIPE_EVENT_MAX_ATTEMPTS };
    expect(await storedEvents()).toMatchObject([{ ...expected, tenant_id: null, type: plan.type }]);
    expect((await storedEvents())[0].payload).toEqual({ ...plan, pplcrm_recovered: true });
    expect(await storedEvents(account)).toMatchObject([{ ...expected, tenant_id: tenantId, type: gift.type }]);
    // `account` is how the worker tells a gift from a plan payment; Stripe's list need not carry it.
    expect((await storedEvents(account))[0].payload).toEqual({ ...gift, account, pplcrm_recovered: true });
    expect(await storedEvents(otherAccount)).toMatchObject([
      { ...expected, tenant_id: otherTenantId, stripe_event_id: otherGift.id },
    ]);
  });

  it('asks only for the types that the routes handle, from the platform and from each account', async () => {
    await handleRecoverMissedEvents(db);

    expect(askedFor()[0].types).toEqual([...PLATFORM_EVENT_TYPES]);
    expect(askedFor(account)[0].types).toEqual([...CONNECTED_EVENT_TYPES]);
    expect(CONNECTED_EVENT_TYPES.length).toBeLessThanOrEqual(20);
  });

  it('leaves an event that arrived as it is, and does not store the same event twice', async () => {
    const arrived = happened(account, 'invoice.payment_succeeded', 2 * DAY_S);
    const missed = happened(account, 'charge.refunded', 2 * DAY_S);
    await db
      .insertInto('webhook_events')
      .values({
        tenant_id: tenantId,
        stripe_event_id: arrived.id,
        type: arrived.type,
        payload: JSON.stringify({ ...arrived, account }),
        status: 'processed',
        processed_at: new Date(),
      })
      .execute();

    await handleRecoverMissedEvents(db);
    // The state is lost, so the next run asks for everything again.
    await db.deleteFrom('ops_heartbeats').where('name', '=', stateName(account)).execute();
    await handleRecoverMissedEvents(db);

    const rows = await storedEvents(account);
    expect(rows.map((row) => [row.stripe_event_id, row.status])).toEqual([
      [arrived.id, 'processed'],
      [missed.id, 'pending'],
    ]);
    expect(rows[0].payload).not.toHaveProperty('pplcrm_recovered');
  });

  it('keeps handled events for longer than Stripe lists them, so an old one is never handled again', () => {
    expect(WEBHOOK_EVENTS_RETENTION_DAYS).toBeGreaterThan(FIRST_PERIOD_DAYS);
  });

  it('leaves an event of the last hour to its delivery, and stores it the next day if it did not arrive', async () => {
    const recent = happened(account, 'charge.refunded', HOUR_S - 60);
    const older = happened(account, 'charge.refunded', HOUR_S + 60);

    await handleRecoverMissedEvents(db);
    expect((await storedEvents(account)).map((row) => row.stripe_event_id)).toEqual([older.id]);

    await daysPass(1);
    atStripe.set(account, [{ ...recent, created: recent.created - DAY_S }]);
    await handleRecoverMissedEvents(db);
    expect((await storedEvents(account)).map((row) => row.stripe_event_id)).toEqual([recent.id]);
  });

  it('starts with the 30 days that Stripe keeps, then asks once for the time since the last run', async () => {
    await handleRecoverMissedEvents(db);
    expect(now() - askedFor(account)[0].created.gte).toBeGreaterThanOrEqual(FIRST_PERIOD_DAYS * DAY_S);
    expect(now() - askedFor(account)[0].created.gte).toBeLessThan(FIRST_PERIOD_DAYS * DAY_S + 60);

    platform.list.mockClear();
    await handleRecoverMissedEvents(db);
    expect(askedFor(account)).toHaveLength(0);

    await daysPass(1);
    const from = Date.parse((await checkedUntil(account)) ?? '') / 1000;
    await handleRecoverMissedEvents(db);
    expect(askedFor(account)).toHaveLength(1);
    expect(askedFor(account)[0].created.gte).toBe(from);
  });

  it('covers an outage of 29 days in full, and reports what Stripe has forgotten after a longer one', async () => {
    await handleRecoverMissedEvents(db);
    await daysPass(28.9);
    const old = happened(account, 'charge.refunded', 28.8 * DAY_S);
    await handleRecoverMissedEvents(db);
    expect((await storedEvents(account)).map((row) => row.stripe_event_id)).toEqual([old.id]);
    expect(await report()).not.toContain('no longer has the events');

    await daysPass(31);
    await handleRecoverMissedEvents(db);
    const text = await report();
    expect(text).toContain('no longer has the events');
    expect(text).toContain(account);
  });

  it('stores more than a page of events in the order they happened', async () => {
    // 100 fit in an answer. The last 130 happened in one second, which cannot be divided any further.
    const events = Array.from({ length: 250 }, (_, i) => happened(account, 'charge.refunded', 10 * DAY_S - i * 700));
    const sameSecond = Array.from({ length: 130 }, () => happened(account, 'charge.refunded', 2 * DAY_S));

    await handleRecoverMissedEvents(db);

    expect((await storedEvents(account)).map((row) => row.stripe_event_id)).toEqual(
      [...events, ...sameSecond].map((e) => e.id),
    );
  });

  it('records a missed gift and its refund once, dated when they happened', async () => {
    const sessionId = `cs_${rand()}`;
    const payment_intent = `pi_${rand()}`;
    const metadata = { tenantId, personId, amount: String(GIFT_CENTS), createdBy: adminId };
    const paid = happened(account, 'checkout.session.completed', 6 * DAY_S, {
      id: sessionId,
      payment_intent,
      metadata,
    });
    happened(account, 'charge.refunded', 5 * DAY_S, {
      amount: GIFT_CENTS,
      amount_refunded: GIFT_CENTS,
      refunded: true,
      payment_intent,
    });
    const worker = new WebhookEventWorker() as unknown as { processNextEvent(id: string): Promise<boolean> };

    await handleRecoverMissedEvents(db);
    for (const row of await storedEvents(account)) await worker.processNextEvent(String(row.id));
    await db.deleteFrom('ops_heartbeats').where('name', '=', stateName(account)).execute();
    await handleRecoverMissedEvents(db);

    expect((await storedEvents(account)).map((row) => row.status)).toEqual(['processed', 'processed']);
    const gifts = await db.selectFrom('donations').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(gifts).toHaveLength(1);
    expect(gifts[0]).toMatchObject({ stripe_session_id: sessionId, status: 'refunded' });
    expect(new Date(gifts[0].created_at).getTime()).toBe(paid.created * 1000);
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    expect(jobs.filter((j: any) => j.payload.type === 'issue-donation-acknowledgement')).toHaveLength(1);
  });

  it('goes on with the other accounts when one fails, and asks that one for the same time the next day', async () => {
    const missed = happened(account, 'charge.refunded', 2 * DAY_S);
    const other = happened(otherAccount, 'charge.refunded', 2 * DAY_S);
    platform.list.mockImplementation((params, options) =>
      options?.stripeAccount === account
        ? Promise.reject(new Stripe.errors.StripeConnectionError({ message: 'no answer', type: 'api_error' }))
        : listLikeStripe(params, options),
    );

    await handleRecoverMissedEvents(db);
    expect(await storedEvents(account)).toHaveLength(0);
    expect((await storedEvents(otherAccount)).map((row) => row.stripe_event_id)).toEqual([other.id]);
    const text = await report();
    expect(text).toContain(`Stripe could not be asked for missed events (${account})`);
    expect(text).toContain('no answer');
    expect(text).toContain('stored for processing: 1 (');

    platform.list.mockImplementation(listLikeStripe);
    await daysPass(1);
    await handleRecoverMissedEvents(db);
    expect((await storedEvents(account)).map((row) => row.stripe_event_id)).toEqual([missed.id]);
    expect((await storedEvents(otherAccount)).map((row) => row.stripe_event_id)).toEqual([other.id]);
  });

  it('stops asking after three accounts in a row got no answer, and says so', async () => {
    const accounts = Array.from({ length: 4 }, () => `acct_${rand()}`);
    await connect(tenantId, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY, accounts);
    platform.list.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({ message: 'no answer', type: 'api_error' }),
    );

    await handleRecoverMissedEvents(db);

    expect(platform.list).toHaveBeenCalledTimes(3);
    expect(await report()).toMatch(/Stripe could not be asked for missed events \(.* and \d+ more\)/);
  });

  it('reports a closed account once a week, and one that the workspace had left never', async () => {
    const left = `acct_${rand()}`;
    await connect(tenantId, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY, [left]);
    platform.list.mockImplementation((params, options) =>
      [account, left].includes(options?.stripeAccount ?? '')
        ? Promise.reject(Object.assign(new Error('account closed'), { type: 'StripePermissionError' }))
        : listLikeStripe(params, options),
    );

    await handleRecoverMissedEvents(db);
    const first = await report();
    expect(first).toContain(account);
    expect(first).not.toContain(left);

    await daysPass(6);
    await handleRecoverMissedEvents(db);
    expect(await report()).toBe('');

    await daysPass(1.1);
    await handleRecoverMissedEvents(db);
    expect(await report()).toContain(account);
  });

  it('asks an account that the workspace disconnected, and none of a workspace that was deleted', async () => {
    const left = `acct_${rand()}`;
    await connect(tenantId, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY, [left]);
    const refund = happened(left, 'charge.refunded', 3 * DAY_S);
    await handleRecoverMissedEvents(db);
    expect(await storedEvents(left)).toMatchObject([{ stripe_event_id: refund.id, tenant_id: tenantId }]);
    expect(await checkedUntil(otherAccount)).toBeDefined();

    await db.deleteFrom('settings').where('tenant_id', '=', otherTenantId).execute();
    platform.list.mockClear();
    await daysPass(1);
    await handleRecoverMissedEvents(db);
    expect(askedFor(otherAccount)).toHaveLength(0);
    expect(await checkedUntil(otherAccount)).toBeUndefined();
    expect(await checkedUntil(account)).toBeDefined();
  });

  it('stores nothing for a workspace that is deleted while Stripe is asked', async () => {
    happened(otherAccount, 'charge.refunded', 3 * DAY_S);
    platform.list.mockImplementation(async (params, options) => {
      if (options?.stripeAccount === otherAccount) {
        await db.deleteFrom('settings').where('tenant_id', '=', otherTenantId).execute();
      }
      return listLikeStripe(params, options);
    });

    await handleRecoverMissedEvents(db);

    expect(platform.list).toHaveBeenCalled();
    expect(await storedEvents(otherAccount)).toHaveLength(0);
  });

  it('goes on a minute later where it stopped when the time runs out, and reports all of it once', async () => {
    const missed = Array.from({ length: 150 }, (_, i) => happened(account, 'charge.refunded', 20 * DAY_S - i * 9000));
    const start = Date.now();
    let offset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => start + offset);
    // The time is used up by the first part of this account that can be stored.
    platform.list.mockImplementation(async (params, options) => {
      const page = await listLikeStripe(params, options);
      if (options?.stripeAccount === account && page.data.length > 0 && !page.has_more) offset = 9 * 60 * 1000;
      return page;
    });

    await handleRecoverMissedEvents(db);
    const stored = (await storedEvents(account)).length;
    expect(stored).toBeGreaterThan(0);
    expect(stored).toBeLessThan(missed.length);
    const next = await db
      .selectFrom('background_jobs')
      .select('run_at')
      .where('tenant_id', 'is', null)
      .where('status', '=', 'pending')
      .where(sql`payload->>'type'`, '=', 'recover_missed_events')
      .execute();
    expect(next).toHaveLength(1);
    expect(new Date(next[0].run_at).getTime() - (start + offset)).toBe(60_000);

    vi.mocked(Date.now).mockRestore();
    platform.list.mockImplementation(listLikeStripe);
    await handleRecoverMissedEvents(db);
    expect((await storedEvents(account)).map((row) => row.stripe_event_id)).toEqual(missed.map((e) => e.id));
    expect(await report()).toContain('stored for processing: 150 (');
    expect(await report()).toBe('');
  });

  it('keeps what is stored when Stripe fails halfway, and goes on from there', async () => {
    const events = Array.from({ length: 150 }, (_, i) => happened(account, 'charge.refunded', 20 * DAY_S - i * 9000));
    let parts = 0;
    platform.list.mockImplementation(async (params, options) => {
      const page = await listLikeStripe(params, options);
      if (options?.stripeAccount === account && page.data.length > 0 && !page.has_more && ++parts === 2) {
        throw new Stripe.errors.StripeConnectionError({ message: 'no answer', type: 'api_error' });
      }
      return page;
    });

    await handleRecoverMissedEvents(db);
    const stored = (await storedEvents(account)).map((row) => row.stripe_event_id);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored).toEqual(events.slice(0, stored.length).map((e) => e.id));

    platform.list.mockImplementation(listLikeStripe);
    await db
      .updateTable('ops_heartbeats')
      .set({ beat_at: new Date(Date.now() - DAY_S * 1000) })
      .where('name', '=', stateName(account))
      .execute();
    platform.list.mockClear();
    await handleRecoverMissedEvents(db);
    expect((await storedEvents(account)).map((row) => row.stripe_event_id)).toEqual(events.map((e) => e.id));
    // The part that was stored is not asked for again.
    expect(askedFor(account)[0].created.gte).toBeGreaterThan(events[stored.length - 1]?.created ?? 0);
  });

  it('asks an account again after 20 hours, not before', async () => {
    await handleRecoverMissedEvents(db);
    platform.list.mockClear();

    await daysPass(19.9 / 24);
    await handleRecoverMissedEvents(db);
    expect(askedFor(account)).toHaveLength(0);

    await daysPass(0.2 / 24);
    await handleRecoverMissedEvents(db);
    expect(askedFor(account)).toHaveLength(1);
  });

  it('reports what was found in the next email when the first one could not be sent', async () => {
    happened(account, 'charge.refunded', 2 * DAY_S);
    await handleRecoverMissedEvents(db);

    sendMail.mockRejectedValueOnce(new Error('mail is down'));
    await handleOpsWatchdog(db).catch(() => undefined);

    expect(await report()).toContain('stored for processing: 1 (');
    expect(await report()).toBe('');
  });

  it('asks nothing in mock mode, and nothing for a route that has no secret', async () => {
    env.stripeConnectWebhookSecret = undefined;
    await handleRecoverMissedEvents(db);
    expect(askedFor()).toHaveLength(1);
    expect(platform.list).toHaveBeenCalledTimes(1);

    platform.list.mockClear();
    await removeState();
    env.stripeConnectWebhookSecret = 'whsec_spec_connect';
    platform.isMockMode = true;
    await handleRecoverMissedEvents(db);
    expect(platform.list).not.toHaveBeenCalled();
    expect(await report()).toBe('');
  });
});
