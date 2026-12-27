import { createSign, generateKeyPairSync } from 'crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../../env';
import { BaseRepository } from '../../../lib/base.repo';
import { EmailOptOutsRepo } from '../../../lib/email-opt-outs.repo';
import newslettersWebhookRoute from './newsletters-webhook.route';
import { trackRequestScope } from '../../../lib/request-scope';
import { WorkflowsController } from '../../workflows/controller';

/**
 * The SendGrid event webhook is the entry point for engagement stats, consent side-effects
 * (suppressions, unsubscribes) and the abuse tripwires that pause/suspend a tenant. These tests
 * drive the real route with genuinely ECDSA-signed payloads against the test database, mirroring
 * the raw-body content-type parser from fastify.server.ts.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

// Same key shape SendGrid uses: ECDSA P-256, public key distributed as base64 DER (spki).
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

/**
 * @param timestampSeconds override the signed timestamp to exercise the replay window; defaults to
 * "now", because the route rejects a signature older than SIGNATURE_MAX_AGE_MS. (Note this is the
 * *signature* timestamp, unrelated to the `timestamp` field inside an event payload.)
 */
function signedHeaders(rawBody: string, timestampSeconds = Math.floor(Date.now() / 1000)): Record<string, string> {
  const timestamp = String(timestampSeconds);
  const signer = createSign('sha256');
  signer.update(timestamp + rawBody);
  signer.end();
  return {
    'content-type': 'application/json',
    'x-twilio-email-event-webhook-signature': signer.sign(privateKey).toString('base64'),
    'x-twilio-email-event-webhook-timestamp': timestamp,
  };
}

async function buildApp(logLines: string[]): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: 'warn', stream: { write: (line: string) => void logLines.push(line) } } });
  trackRequestScope(app);
  // Mirror fastify.server.ts: webhook paths receive the raw string body for signature checks.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    if (req.url.includes('/newsletters/webhook')) done(null, body);
    else done(null, JSON.parse(body as string));
  });
  await app.register(newslettersWebhookRoute, { prefix: '/api/newsletters' });
  return app;
}

interface EventOverrides {
  [key: string]: unknown;
}

describe('newsletters webhook route (SendGrid events)', () => {
  const db = (BaseRepository as any)._db;
  let app: FastifyInstance;
  let logLines: string[];
  let savedKey: string | undefined;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let newsletterId: string;

  const makeEvent = (overrides: EventOverrides = {}): EventOverrides => ({
    tenant_id: tenantId,
    newsletter_id: newsletterId,
    sg_event_id: `ev-${rand()}`,
    sg_message_id: 'msg-1',
    event: 'delivered',
    email: 'a@example.com',
    timestamp: 1752700000,
    ...overrides,
  });

  async function post(events: unknown): Promise<{ statusCode: number; body: any }> {
    const rawBody = JSON.stringify(events);
    const res = await app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers: signedHeaders(rawBody),
      payload: rawBody,
    });
    return { statusCode: res.statusCode, body: res.json() };
  }

  async function newsletterRow(): Promise<any> {
    return db.selectFrom('newsletters').selectAll().where('id', '=', newsletterId).executeTakeFirst();
  }

  async function tenantRow(): Promise<any> {
    return db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
  }

  async function addSubscriber(): Promise<void> {
    const householdId = rand();
    const personId = rand();
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Opt',
        last_name: 'Out',
        email: 'optout@example.com',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaign_subscriptions')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
        email: 'optout@example.com',
        status: 'subscribed',
        consent_source: 'import',
        consent_at: new Date(),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }

  beforeEach(async () => {
    savedKey = env.sendgridWebhookVerificationKey;
    env.sendgridWebhookVerificationKey = publicKeyBase64;
    logLines = [];
    app = await buildApp(logLines);

    tenantId = rand();
    userId = rand();
    campaignId = rand();
    newsletterId = rand();

    await db.insertInto('tenants').values({ id: tenantId, name: 'Webhook Test Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `test-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Webhook Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('newsletters')
      .values({
        id: newsletterId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Webhook Newsletter',
        subject: 'Hello',
        status: 'sent',
        total_recipients: 100,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    env.sendgridWebhookVerificationKey = savedKey;
    await app.close();
    await db.deleteFrom('newsletter_events').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('email_suppressions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('workflow_runs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('workflows').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('newsletters').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    // A tripwire that fired in the test told the workspace: a bell entry and an email job each.
    await db.deleteFrom('notifications').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('rejects an unsigned request and stores nothing', async () => {
    const rawBody = JSON.stringify([makeEvent()]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers: { 'content-type': 'application/json' },
      payload: rawBody,
    });
    expect(res.statusCode).toBe(401);
    const events = await db.selectFrom('newsletter_events').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(events).toHaveLength(0);
  });

  it('rejects a tampered payload (signature computed over different bytes)', async () => {
    const headers = signedHeaders(JSON.stringify([makeEvent()]));
    const res = await app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers,
      payload: JSON.stringify([makeEvent({ event: 'open' })]),
    });
    expect(res.statusCode).toBe(401);
  });

  // A signature never expires on its own, so without a freshness window one captured delivery
  // replays forever. Newsletter events dedupe on sg_event_id, but automation events do not.
  it('rejects a replayed delivery whose signed timestamp is outside the freshness window', async () => {
    const rawBody = JSON.stringify([makeEvent()]);
    const elevenMinutesAgo = Math.floor(Date.now() / 1000) - 11 * 60;
    const res = await app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers: signedHeaders(rawBody, elevenMinutesAgo),
      payload: rawBody,
    });
    expect(res.statusCode).toBe(401);
    expect(logLines.join('')).toMatch(/"signedAgoSeconds":66\d/);
  });

  it('rejects a signature timestamped far in the future', async () => {
    const rawBody = JSON.stringify([makeEvent()]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers: signedHeaders(rawBody, Math.floor(Date.now() / 1000) + 11 * 60),
      payload: rawBody,
    });
    expect(res.statusCode).toBe(401);
  });

  it('accepts a delivery just inside the freshness window (SendGrid retries, clock skew)', async () => {
    const rawBody = JSON.stringify([makeEvent()]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers: signedHeaders(rawBody, Math.floor(Date.now() / 1000) - 9 * 60),
      payload: rawBody,
    });
    expect(res.statusCode).toBe(200);
  });

  it('returns 400 for a correctly signed but non-JSON body', async () => {
    const rawBody = 'not-json';
    const res = await app.inject({
      method: 'POST',
      url: '/api/newsletters/webhook',
      headers: signedHeaders(rawBody),
      payload: rawBody,
    });
    expect(res.statusCode).toBe(400);
  });

  it('stores events, dedupes on sg_event_id, and skips events missing routing ids', async () => {
    const ev = makeEvent();
    const { statusCode } = await post([
      ev,
      ev,
      makeEvent({ sg_event_id: undefined }),
      makeEvent({ tenant_id: undefined }),
    ]);
    expect(statusCode).toBe(200);

    const events = await db.selectFrom('newsletter_events').selectAll().where('tenant_id', '=', tenantId).execute();
    expect(events).toHaveLength(1);
    expect(events[0].event_type).toBe('delivered');
    // Unix-seconds timestamp is decoded to a real Date.
    expect(new Date(events[0].timestamp).getTime()).toBe(1752700000 * 1000);
  });

  it('recomputes newsletter aggregates: unique opens/clicks, rates, and top links', async () => {
    await post([
      makeEvent({ event: 'delivered', email: 'a@example.com' }),
      makeEvent({ event: 'open', email: 'a@example.com' }),
      makeEvent({ event: 'open', email: 'a@example.com' }), // repeat open, same address
      makeEvent({ event: 'open', email: 'b@example.com' }),
      makeEvent({ event: 'click', email: 'b@example.com', url: 'https://vote.example.org/donate' }),
      makeEvent({ event: 'unsubscribe', email: 'c@example.com' }),
    ]);

    const row = await newsletterRow();
    expect(Number(row.delivered_count)).toBe(1);
    expect(Number(row.unique_opens)).toBe(2);
    expect(Number(row.unique_clicks)).toBe(1);
    expect(Number(row.unsubscribe_count)).toBe(1);
    expect(Number(row.open_rate)).toBeCloseTo(2);
    expect(Number(row.click_rate)).toBeCloseTo(1);
    const topLinks = typeof row.top_links === 'string' ? JSON.parse(row.top_links) : row.top_links;
    expect(topLinks).toEqual([{ url: 'https://vote.example.org/donate', clicks: 1 }]);
  });

  it('suppresses bounced and complaining addresses globally', async () => {
    await post([
      makeEvent({ event: 'bounce', email: 'dead@example.com', type: 'bounce', reason: 'Mailbox does not exist' }),
      makeEvent({ event: 'spamreport', email: 'angry@example.com' }),
    ]);

    const suppressions = await db
      .selectFrom('email_suppressions')
      .select(['email', 'reason'])
      .where('tenant_id', '=', tenantId)
      .orderBy('email')
      .execute();
    expect(suppressions).toEqual([
      { email: 'angry@example.com', reason: 'spam_complaint' },
      { email: 'dead@example.com', reason: 'hard_bounce' },
    ]);
  });

  it('does NOT suppress a SOFT bounce (type "blocked") — it is transient, not a dead address', async () => {
    await post([makeEvent({ event: 'bounce', email: 'greylisted@example.com', type: 'blocked' })]);

    const suppressions = await db
      .selectFrom('email_suppressions')
      .select('email')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(suppressions).toEqual([]);
  });

  it('stores the suppressed address lowercased so case-insensitive checks match mixed-case persons', async () => {
    await post([makeEvent({ event: 'bounce', email: 'Mixed.Case@Example.COM', type: 'bounce' })]);

    const suppressions = await db
      .selectFrom('email_suppressions')
      .select('email')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(suppressions).toEqual([{ email: 'mixed.case@example.com' }]);
  });

  it.each([
    ['was edited after they subscribed', 'new.address@example.com', 'new.address@example.com'],
    ['is stored with capitals', 'New.Address@Example.com', 'new.address@example.com'],
    ['was edited after the newsletter went out', 'new.address@example.com', 'OptOut@example.com'],
  ])('unsubscribes a person whose address %s', async (_case, currentAddress, eventAddress) => {
    await addSubscriber();
    await db.updateTable('persons').set({ email: currentAddress }).where('tenant_id', '=', tenantId).execute();

    await post([makeEvent({ event: 'unsubscribe', email: eventAddress })]);

    const sub = await db
      .selectFrom('campaign_subscriptions')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    expect(sub?.status).toBe('unsubscribed');
  });

  it('counts an address reported with different capitals as one person, stored in lowercase', async () => {
    await post([
      makeEvent({ event: 'open', email: 'Jane.Doe@Example.com' }),
      makeEvent({ event: 'open', email: 'jane.doe@example.com' }),
    ]);

    const events = await db.selectFrom('newsletter_events').select('email').where('tenant_id', '=', tenantId).execute();
    expect(events.map((e: { email: string }) => e.email)).toEqual(['jane.doe@example.com', 'jane.doe@example.com']);
    expect((await newsletterRow()).unique_opens).toBe(1);
  });

  it('leaves other subscribers alone when one opts out', async () => {
    await addSubscriber();
    await post([makeEvent({ event: 'unsubscribe', email: 'someone.else@example.com' })]);
    const sub = await db
      .selectFrom('campaign_subscriptions')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    expect(sub?.status).toBe('subscribed');
  });

  // For emails sent before pplCRM used its own link.
  it.each(['unsubscribe', 'group_unsubscribe'])('stores a SendGrid %s for the whole organization', async (event) => {
    await addSubscriber();
    await post([makeEvent({ event, email: 'optout@example.com' })]);

    const optOut = await new EmailOptOutsRepo().findActive({
      tenant_id: tenantId,
      person_id: null,
      email: 'optout@example.com',
    });
    expect(String(optOut?.newsletter_id)).toBe(newsletterId);
    expect(optOut?.opted_out_at).toEqual(new Date(1752700000 * 1000));
    expect(Number((await newsletterRow()).unsubscribe_count)).toBe(1);
  });

  it('does not undo a subscription the person made after an event that arrives late', async () => {
    await addSubscriber();
    await db
      .updateTable('campaign_subscriptions')
      .set({ consent_source: 'form' })
      .where('tenant_id', '=', tenantId)
      .execute();

    await post([makeEvent({ event: 'unsubscribe', email: 'optout@example.com' })]);

    const sub = await db
      .selectFrom('campaign_subscriptions')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    expect(sub?.status).toBe('subscribed');
    expect(await db.selectFrom('email_opt_outs').select('id').where('tenant_id', '=', tenantId).execute()).toEqual([]);
  });

  it('marks the campaign subscription unsubscribed when the recipient opts out', async () => {
    await addSubscriber();

    await post([makeEvent({ event: 'unsubscribe', email: 'optout@example.com' })]);

    const sub = await db
      .selectFrom('campaign_subscriptions')
      .select(['status', 'unsubscribed_at'])
      .where('tenant_id', '=', tenantId)
      .where('email', '=', 'optout@example.com')
      .executeTakeFirst();
    expect(sub?.status).toBe('unsubscribed');
    expect(sub?.unsubscribed_at).not.toBeNull();
  });

  // mail-jobs-7: the footer link of a newsletter reaches us only as this event.
  describe('new unsubscriber automations', () => {
    const subscription = (): Promise<{ person_id: string; status: string }> =>
      db
        .selectFrom('campaign_subscriptions')
        .select(['person_id', 'status'])
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();

    it('are started once, however often the unsubscribe event is delivered', async () => {
      await addSubscriber();
      const changed = vi
        .spyOn(WorkflowsController.prototype, 'triggerSubscriptionChanged')
        .mockResolvedValue(undefined);
      const batch = [makeEvent({ event: 'unsubscribe', email: 'optout@example.com' })];

      expect((await post(batch)).statusCode).toBe(200);
      expect((await post(batch)).statusCode).toBe(200);

      const { person_id } = await subscription();
      expect(changed).toHaveBeenCalledExactlyOnceWith(tenantId, String(person_id), 'unsubscribed');
    });

    it('failing to start neither undoes the unsubscribe nor asks for a redelivery', async () => {
      await addSubscriber();
      const changed = vi
        .spyOn(WorkflowsController.prototype, 'triggerSubscriptionChanged')
        .mockRejectedValue(new Error('enrollment failed'));

      const { statusCode } = await post([makeEvent({ event: 'unsubscribe', email: 'optout@example.com' })]);

      expect(changed).toHaveBeenCalledTimes(1);
      expect(statusCode).toBe(200);
      expect((await subscription()).status).toBe('unsubscribed');
    });
  });

  it('pauses tenant sending when the hard-bounce rate crosses the tripwire', async () => {
    // 6 distinct hard bounces on a 100-recipient send = 6% > the 5% pause threshold.
    await post(
      Array.from({ length: 6 }, (_, i) =>
        makeEvent({ event: 'bounce', type: 'bounce', email: `dead${i}@example.com` }),
      ),
    );

    const tenant = await tenantRow();
    expect(tenant.sending_paused_at).not.toBeNull();
    expect(tenant.sending_paused_reason).toBe(`hard_bounce_rate:${newsletterId}`);
    expect(tenant.suspended_at).toBeNull();
  });

  it('does NOT count soft bounces (type "blocked") against the tripwire', async () => {
    await post(
      Array.from({ length: 10 }, (_, i) =>
        makeEvent({ event: 'bounce', type: 'blocked', email: `soft${i}@example.com` }),
      ),
    );

    const tenant = await tenantRow();
    expect(tenant.sending_paused_at).toBeNull();
    expect(tenant.suspended_at).toBeNull();
  });

  it('suspends the tenant when the spam-complaint rate crosses the tripwire', async () => {
    // 2 complaints on a 100-recipient send = 2% > the 1% suspend threshold.
    await post([
      makeEvent({ event: 'spamreport', email: 'angry1@example.com' }),
      makeEvent({ event: 'spamreport', email: 'angry2@example.com' }),
    ]);

    const tenant = await tenantRow();
    expect(tenant.suspended_at).not.toBeNull();
    expect(tenant.sending_paused_at).not.toBeNull();
    expect(tenant.sending_paused_reason).toBe(`spam_complaint_rate:${newsletterId}`);
  });

  it('leaves small sends alone: tripwires need the minimum sample size', async () => {
    await db.updateTable('newsletters').set({ total_recipients: 10 }).where('id', '=', newsletterId).execute();
    await post(Array.from({ length: 5 }, (_, i) => makeEvent({ event: 'spamreport', email: `tiny${i}@example.com` })));

    const tenant = await tenantRow();
    expect(tenant.suspended_at).toBeNull();
    expect(tenant.sending_paused_at).toBeNull();
  });

  describe('redelivery', () => {
    const retryable = (): Error => Object.assign(new Error('terminating connection'), { code: '57P01' });

    const storedIds = async (): Promise<string[]> => {
      const rows = await db
        .selectFrom('newsletter_events')
        .select('sg_event_id')
        .where('tenant_id', '=', tenantId)
        .orderBy('id')
        .execute();
      return rows.map((row: { sg_event_id: string }) => row.sg_event_id);
    };

    const subscriptionStatus = async (): Promise<string | undefined> => {
      const row = await db
        .selectFrom('campaign_subscriptions')
        .select('status')
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst();
      return row?.status;
    };

    const counters = async (): Promise<Record<string, number>> => {
      const row = await newsletterRow();
      return {
        delivered: Number(row.delivered_count),
        bounced: Number(row.bounce_count),
        opens: Number(row.unique_opens),
        clicks: Number(row.unique_clicks),
        unsubscribes: Number(row.unsubscribe_count),
      };
    };

    it('asks for a retry when the unsubscribe step fails, and applies every event once over three deliveries', async () => {
      await addSubscriber();
      const batch = [
        makeEvent({ sg_event_id: `d-${newsletterId}` }),
        makeEvent({ sg_event_id: `u-${newsletterId}`, event: 'unsubscribe', email: 'optout@example.com' }),
        makeEvent({ sg_event_id: `b-${newsletterId}`, event: 'bounce', type: 'bounce', email: 'dead@example.com' }),
        makeEvent({ sg_event_id: `o-${newsletterId}`, event: 'open' }),
        makeEvent({ sg_event_id: `c-${newsletterId}`, event: 'click', url: 'https://vote.example.org' }),
      ];
      vi.spyOn(EmailOptOutsRepo.prototype, 'record').mockRejectedValueOnce(retryable());

      const first = await post(batch);
      expect(first.statusCode).toBe(503);
      // The events around the failed one are kept; the failed one is not, so the retry redoes it.
      expect(await storedIds()).toEqual(['d', 'b', 'o', 'c'].map((prefix) => `${prefix}-${newsletterId}`));
      expect(await subscriptionStatus()).toBe('subscribed');
      const logged = logLines.join('');
      expect(logged).toContain('Failed to apply the unsubscribe or suppression');
      expect(logged).not.toContain('Failed to insert');

      const second = await post(batch);
      expect(second.statusCode).toBe(200);
      expect(await subscriptionStatus()).toBe('unsubscribed');
      const once = { delivered: 1, bounced: 1, opens: 1, clicks: 1, unsubscribes: 1 };
      expect(await counters()).toEqual(once);

      // Subscribed again since: the same batch must not undo that, nor lift any counter.
      await db
        .updateTable('campaign_subscriptions')
        .set({ status: 'subscribed' })
        .where('tenant_id', '=', tenantId)
        .execute();
      expect((await post(batch)).statusCode).toBe(200);
      expect(await subscriptionStatus()).toBe('subscribed');
      expect(await counters()).toEqual(once);
      const suppressions = await db
        .selectFrom('email_suppressions')
        .select('email')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(suppressions).toEqual([{ email: 'dead@example.com' }]);
    });

    it('asks for a retry when an insert fails, and the redelivery stores the missing event', async () => {
      const batch = [makeEvent(), makeEvent({ event: 'open' })];
      vi.spyOn(db, 'insertInto').mockImplementationOnce(() => {
        throw retryable();
      });

      expect((await post(batch)).statusCode).toBe(503);
      expect(await storedIds()).toEqual([batch[1]?.['sg_event_id']]);
      expect(logLines.join('')).toContain('Failed to insert');

      expect((await post(batch)).statusCode).toBe(200);
      expect(await counters()).toMatchObject({ delivered: 1, opens: 1 });
    });

    it('stops after five failures instead of trying the whole batch while the database is down', async () => {
      const insert = vi.spyOn(db, 'insertInto').mockImplementation(() => {
        throw retryable();
      });
      const { statusCode } = await post(Array.from({ length: 20 }, () => makeEvent()));
      expect(statusCode).toBe(503);
      expect(insert).toHaveBeenCalledTimes(5);
    });

    it('answers 200 for events no retry can cure, and still stores the good one', async () => {
      const good = makeEvent();
      const otherTenantId = rand();
      await db.insertInto('tenants').values({ id: otherTenantId, name: 'Other Tenant' }).execute();
      try {
        const { statusCode } = await post([
          null,
          makeEvent({ newsletter_id: 'not-a-number' }),
          makeEvent({ newsletter_id: '99999999999999999999999' }), // more than a bigint holds
          makeEvent({ email: { nested: true } }),
          makeEvent({ timestamp: 'yesterday' }),
          makeEvent({ url: 'https://example.com/\u0000' }), // Postgres text cannot hold NUL
          makeEvent({ newsletter_id: rand() }),
          makeEvent({ tenant_id: otherTenantId, event: 'spamreport' }),
          good,
        ]);
        expect(statusCode).toBe(200);
        expect(await storedIds()).toEqual([good['sg_event_id']]);
        const foreign = await db
          .selectFrom('email_suppressions')
          .select('id')
          .where('tenant_id', '=', otherTenantId)
          .execute();
        expect(foreign).toEqual([]);
        const logged = logLines.join('');
        expect(logged).toContain('Skipped a malformed SendGrid event');
        expect(logged).toContain('Skipped a SendGrid event for an unknown newsletter');
      } finally {
        await db.deleteFrom('newsletter_events').where('tenant_id', '=', otherTenantId).execute();
        await db.deleteFrom('email_suppressions').where('tenant_id', '=', otherTenantId).execute();
        await db.deleteFrom('tenants').where('id', '=', otherTenantId).execute();
      }
    });

    it('does not ask for a retry when the statistics themselves are refused by the database', async () => {
      // Two openers of a one-recipient send is an open rate of 200%, which a CHECK constraint refuses.
      await db.updateTable('newsletters').set({ total_recipients: 1 }).where('id', '=', newsletterId).execute();
      const { statusCode } = await post([
        makeEvent({ event: 'open', email: 'a@example.com' }),
        makeEvent({ event: 'open', email: 'b@example.com' }),
      ]);
      expect(statusCode).toBe(200);
      expect(logLines.join('')).toContain('Failed to recompute the statistics');
    });

    it('retries a failed automation event and stamps its run once', async () => {
      const workflow = await db
        .insertInto('workflows')
        .values({
          tenant_id: tenantId,
          name: 'Welcome',
          trigger_type: 'manual',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const run = await db
        .insertInto('workflow_runs')
        .values({ tenant_id: tenantId, workflow_id: workflow.id, step_kind: 'send_email', status: 'success' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const automationEvent = (overrides: EventOverrides): EventOverrides =>
        makeEvent({ newsletter_id: undefined, workflow_run_id: String(run.id), ...overrides });
      const batch = [
        automationEvent({ event: 'open', timestamp: 1752700000 }),
        automationEvent({ event: 'bounce', type: 'bounce', email: 'dead@example.com', timestamp: 1752700100 }),
      ];
      vi.spyOn(db, 'insertInto').mockImplementationOnce(() => {
        throw retryable();
      });

      expect((await post(batch)).statusCode).toBe(503);
      expect((await post(batch)).statusCode).toBe(200);
      expect((await post(batch)).statusCode).toBe(200);

      const stamped = await db.selectFrom('workflow_runs').selectAll().where('id', '=', run.id).executeTakeFirst();
      expect(new Date(stamped.opened_at).getTime()).toBe(1752700000 * 1000);
      expect(new Date(stamped.bounced_at).getTime()).toBe(1752700100 * 1000);
      const suppressions = await db
        .selectFrom('email_suppressions')
        .select('email')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(suppressions).toEqual([{ email: 'dead@example.com' }]);
    });
  });

  describe('events of automation emails', () => {
    let runId: string;

    const automationEvent = (overrides: EventOverrides): EventOverrides =>
      makeEvent({ newsletter_id: undefined, workflow_run_id: runId, ...overrides });
    const runRow = (id = runId): Promise<any> =>
      db.selectFrom('workflow_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    const seconds = (value: Date | null): number | null => (value ? new Date(value).getTime() / 1000 : null);
    const suppressed = (): Promise<{ email: string; reason: string }[]> =>
      db.selectFrom('email_suppressions').select(['email', 'reason']).where('tenant_id', '=', tenantId).execute();

    async function addRuns(count: number): Promise<string[]> {
      const { id } = await db
        .insertInto('workflows')
        .values({
          tenant_id: tenantId,
          name: 'Welcome',
          trigger_type: 'manual',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const row = { tenant_id: tenantId, workflow_id: id, step_kind: 'send_email', status: 'success' };
      const rows: { id: string }[] = await db
        .insertInto('workflow_runs')
        .values(Array.from({ length: count }, () => row))
        .returning('id')
        .execute();
      return rows.map((r) => String(r.id));
    }

    beforeEach(async () => {
      [runId] = (await addRuns(1)) as [string];
    });
    afterEach(async () => {
      await db.deleteFrom('newsletter_send_log').where('tenant_id', '=', tenantId).execute();
    });

    it('a click counts as an open too, and later events do not move the first time', async () => {
      await post([automationEvent({ event: 'click', timestamp: 1752700100 })]);
      await post([
        automationEvent({ event: 'click', timestamp: 1752700300 }),
        automationEvent({ event: 'open', timestamp: 1752700200 }),
      ]);
      const run = await runRow();
      expect([seconds(run.clicked_at), seconds(run.opened_at)]).toEqual([1752700100, 1752700100]);
    });

    it('an open is not a click', async () => {
      await post([automationEvent({ event: 'open' })]);
      const run = await runRow();
      expect(run.opened_at).not.toBeNull();
      expect(run.clicked_at).toBeNull();
    });

    it('an event that names another workspace changes nothing of this one', async () => {
      const other = rand();
      await db.insertInto('tenants').values({ id: other, name: 'Another workspace' }).execute();
      try {
        const events = ['open', 'click', 'bounce', 'spamreport'].map((event) =>
          automationEvent({ event, type: event === 'bounce' ? 'bounce' : undefined, tenant_id: other }),
        );
        expect((await post(events)).statusCode).toBe(200);
      } finally {
        await db.deleteFrom('email_suppressions').where('tenant_id', '=', other).execute();
        await db.deleteFrom('tenants').where('id', '=', other).execute();
      }
      expect(await runRow()).toMatchObject({
        opened_at: null,
        clicked_at: null,
        bounced_at: null,
        spam_reported_at: null,
      });
      expect(await suppressed()).toEqual([]);
    });

    it('a complaint stops all further email to the address, stored in lowercase', async () => {
      await post([automationEvent({ event: 'spamreport', email: 'Angry@Example.com', timestamp: 1752700500 })]);
      expect(await suppressed()).toEqual([{ email: 'angry@example.com', reason: 'spam_complaint' }]);
      const run = await runRow();
      expect([seconds(run.spam_reported_at), run.bounced_at]).toEqual([1752700500, null]);
    });

    it('a soft bounce neither stops further email nor counts as a bounce', async () => {
      await post([automationEvent({ event: 'bounce', type: 'blocked' })]);
      expect(await suppressed()).toEqual([]);
      expect((await runRow()).bounced_at).toBeNull();
    });

    it.each([
      { event: 'bounce', type: 'bounce', count: 6, paused: true, suspended: false },
      { event: 'spamreport', type: undefined, count: 2, paused: true, suspended: true },
      { event: 'spamreport', type: undefined, count: 1, paused: false, suspended: false },
    ])('$count $event events for 100 emails: paused $paused, suspended $suspended', async (c) => {
      await db
        .insertInto('newsletter_send_log')
        .values({ tenant_id: tenantId, source: 'automation', recipient_count: 100 })
        .execute();
      const timestamp = Math.floor(Date.now() / 1000);
      const runs = await addRuns(c.count);
      const events = runs.map((id, i) =>
        automationEvent({
          workflow_run_id: id,
          event: c.event,
          type: c.type,
          email: `person${i}@example.com`,
          timestamp,
        }),
      );
      expect((await post(events)).statusCode).toBe(200);
      const tenant = await tenantRow();
      expect([tenant.sending_paused_at !== null, tenant.suspended_at !== null]).toEqual([c.paused, c.suspended]);
    });
  });

  it('accepts a signed batch above the server-wide 1 MiB and refuses one above 5 MiB', async () => {
    const MIB = 1024 * 1024;
    const padded = makeEvent({ useragent: 'x'.repeat(2 * MIB) });
    expect((await post([padded])).statusCode).toBe(200);
    const stored = await db
      .selectFrom('newsletter_events')
      .select('sg_event_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(stored).toEqual([{ sg_event_id: padded['sg_event_id'] }]);

    expect((await post([makeEvent({ useragent: 'x'.repeat(5 * MIB) })])).statusCode).toBe(413);
  });
});
