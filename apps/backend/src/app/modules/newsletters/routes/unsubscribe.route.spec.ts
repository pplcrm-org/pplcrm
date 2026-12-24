import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { encodeUnsubscribeToken } from '../unsubscribe-token';
import unsubscribeRoute from './unsubscribe.route';
import { trackRequestScope } from '../../../lib/request-scope';
import { resolveAutomationSendConsent } from '../../workflows/automation-consent';
import { WorkflowsController } from '../../workflows/controller';

/**
 * The RFC 8058 contract for the automation-email unsubscribe route:
 *  - GET never mutates (mail scanners prefetch links) — it renders a confirm page.
 *  - POST mutates. Both the confirm page's <form> submit and a one-click client POST arrive as
 *    application/x-www-form-urlencoded, which the global server does not parse — the route must
 *    register its own formbody parser or Fastify 415s before the handler runs (the 2026-07-24
 *    regression this spec pins).
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

async function buildApp(): Promise<FastifyInstance> {
  // Mirror fastify.server.ts: without maxParamLength the router 404s any param over
  // find-my-way's 100-char default — and real unsubscribe tokens are ~140+ chars.
  const app = Fastify({ routerOptions: { maxParamLength: 1024 } });
  trackRequestScope(app);
  await app.register(unsubscribeRoute, { prefix: '/api/unsubscribe' });
  return app;
}

describe('unsubscribe route (automation emails)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
  const db = (BaseRepository as any)._db;
  let app: FastifyInstance;
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let personId: string;
  let subscriptionId: string;
  let token: string;

  async function subscriptionRow(): Promise<{ status: string; unsubscribed_at: Date | null } | undefined> {
    return db
      .selectFrom('campaign_subscriptions')
      .select(['status', 'unsubscribed_at'])
      .where('id', '=', subscriptionId)
      .executeTakeFirst();
  }

  beforeEach(async () => {
    app = await buildApp();

    tenantId = rand();
    userId = rand();
    campaignId = rand();
    householdId = rand();
    personId = rand();
    subscriptionId = rand();

    await db.insertInto('tenants').values({ id: tenantId, name: 'Unsubscribe Test Tenant' }).execute();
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
        name: 'Unsubscribe Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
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
        first_name: 'Sam',
        last_name: 'Supporter',
        email: 'supporter@example.com',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaign_subscriptions')
      .values({
        id: subscriptionId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
        createdby_id: userId,
        updatedby_id: userId,
        email: 'supporter@example.com',
        status: 'subscribed',
      })
      .execute();

    token = encodeUnsubscribeToken({ tenantId, personId, email: 'supporter@example.com' });
  });

  afterEach(async () => {
    await app.close();
    await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('a server fault shows a page that can be tried again, without the database wording', async () => {
    const spy = vi.spyOn(db, 'selectFrom').mockImplementation(() => {
      throw new Error('relation "persons" does not exist');
    });
    const res = await app.inject({ method: 'POST', url: `/api/unsubscribe/${token}` });
    spy.mockRestore();
    expect(res.statusCode).toBe(500);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.payload).toContain('Try again');
    expect(res.payload).not.toMatch(/relation|not valid/);
    expect((await subscriptionRow())?.status).toBe('subscribed');
  });

  it('GET renders the confirm page and does NOT unsubscribe', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/unsubscribe/${token}` });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('method="POST"');
    expect(res.body).toContain('supporter@example.com');

    const row = await subscriptionRow();
    expect(row?.status).toBe('subscribed');
    expect(row?.unsubscribed_at).toBeNull();
  });

  it('POST from the confirm page form (urlencoded, empty body) unsubscribes', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/unsubscribe/${token}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: '',
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('unsubscribed');

    const row = await subscriptionRow();
    expect(row?.status).toBe('unsubscribed');
    expect(row?.unsubscribed_at).not.toBeNull();
  });

  it('POST with the RFC 8058 one-click body unsubscribes', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/unsubscribe/${token}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    });

    expect(res.statusCode).toBe(200);

    const row = await subscriptionRow();
    expect(row?.status).toBe('unsubscribed');
  });

  it('unsubscribes the remaining record when the person the link names was merged away', async () => {
    // Same address with other capitals, as the kept record may have typed it.
    await db.updateTable('persons').set({ email: 'Supporter@Example.com' }).where('id', '=', personId).execute();
    const oldLink = encodeUnsubscribeToken({ tenantId, personId: rand(), email: 'supporter@example.com' });

    const res = await app.inject({ method: 'POST', url: `/api/unsubscribe/${oldLink}` });

    expect(res.statusCode).toBe(200);
    expect((await subscriptionRow())?.status).toBe('unsubscribed');
  });

  it('leaves other people alone when nobody has the address of a link whose person is gone', async () => {
    const oldLink = encodeUnsubscribeToken({ tenantId, personId: rand(), email: 'someone-else@example.com' });

    const res = await app.inject({ method: 'POST', url: `/api/unsubscribe/${oldLink}` });

    expect(res.statusCode).toBe(200);
    expect((await subscriptionRow())?.status).toBe('subscribed');
  });

  describe('a person who never had a subscription row (mail-jobs-1)', () => {
    const post = () => app.inject({ method: 'POST', url: `/api/unsubscribe/${token}` });
    const rows = (): Promise<unknown[]> =>
      db
        .selectFrom('campaign_subscriptions')
        .select(['status', 'consent_at', 'email', 'campaign_id', 'person_id', 'createdby_id'])
        .where('tenant_id', '=', tenantId)
        .execute();

    beforeEach(async () => {
      await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
      await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    });

    it('stores the opt-out once, so relationship automations stop emailing them', async () => {
      const changed = vi
        .spyOn(WorkflowsController.prototype, 'triggerSubscriptionChanged')
        .mockResolvedValue(undefined);
      const person = { id: personId, email: 'supporter@example.com' };
      expect((await resolveAutomationSendConsent(db, tenantId, person, 'relationship')).ok).toBe(true);

      expect((await post()).statusCode).toBe(200);

      const optOut = {
        status: 'unsubscribed',
        consent_at: null,
        email: 'supporter@example.com',
        campaign_id: campaignId,
        person_id: personId,
        createdby_id: userId,
      };
      expect(await rows()).toEqual([optOut]);
      expect((await resolveAutomationSendConsent(db, tenantId, person, 'relationship')).ok).toBe(false);

      expect((await post()).statusCode).toBe(200);
      expect(await rows()).toEqual([optOut]);
      expect(changed).toHaveBeenCalledExactlyOnceWith(tenantId, personId, 'unsubscribed');
    });

    it('does not say they are unsubscribed when the opt-out cannot be stored', async () => {
      await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();

      const res = await post();

      expect(res.statusCode).toBe(500);
      expect(res.body).toContain('Something went wrong');
      expect(await rows()).toEqual([]);
    });
  });

  it('404s a tampered token on both GET and POST without mutating', async () => {
    const bad = `${token.slice(0, -2)}xx`;

    const getRes = await app.inject({ method: 'GET', url: `/api/unsubscribe/${bad}` });
    expect(getRes.statusCode).toBe(404);

    const postRes = await app.inject({
      method: 'POST',
      url: `/api/unsubscribe/${bad}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: '',
    });
    expect(postRes.statusCode).toBe(404);

    const row = await subscriptionRow();
    expect(row?.status).toBe('subscribed');
  });
});

/**
 * Newsletters carry the same one-click header, but a newsletter belongs to ONE campaign — so its
 * token carries a campaignId and the opt-out must stop only that campaign. That has to match what
 * the body's footer link does (SendGrid's unsubscribe event flips just the newsletter's campaign),
 * because both controls appear in the same email.
 */
describe('unsubscribe route (newsletter one-click, campaign-scoped)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
  const db = (BaseRepository as any)._db;
  let app: FastifyInstance;
  let tenantId: string;
  let userId: string;
  let personId: string;
  let campaignA: string;
  let campaignB: string;
  let subA: string;
  let subB: string;

  const statusOf = async (id: string): Promise<string | undefined> =>
    (await db.selectFrom('campaign_subscriptions').select('status').where('id', '=', id).executeTakeFirst())?.status;

  beforeEach(async () => {
    app = await buildApp();
    tenantId = rand();
    userId = rand();
    personId = rand();
    campaignA = rand();
    campaignB = rand();
    subA = rand();
    subB = rand();
    const householdId = rand();

    await db.insertInto('tenants').values({ id: tenantId, name: 'Scoped Unsub Tenant' }).execute();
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
    for (const [id, name] of [
      [campaignA, 'Campaign A'],
      [campaignB, 'Campaign B'],
    ]) {
      await db
        .insertInto('campaigns')
        .values({
          id,
          tenant_id: tenantId,
          admin_id: userId,
          name,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
    await db
      .insertInto('households')
      .values({
        id: householdId,
        tenant_id: tenantId,
        campaign_id: campaignA,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignA,
        household_id: householdId,
        first_name: 'Dual',
        last_name: 'Subscriber',
        email: 'dual@example.com',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    // The same person subscribed to both campaigns — the case scoping has to get right.
    for (const [id, campaign_id] of [
      [subA, campaignA],
      [subB, campaignB],
    ]) {
      await db
        .insertInto('campaign_subscriptions')
        .values({
          id,
          tenant_id: tenantId,
          campaign_id,
          person_id: personId,
          email: 'dual@example.com',
          status: 'subscribed',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
  });

  afterEach(async () => {
    await app.close();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('campaign_subscriptions').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('stops only the token’s campaign, leaving the person subscribed elsewhere', async () => {
    const token = encodeUnsubscribeToken({
      tenantId,
      personId,
      email: 'dual@example.com',
      campaignId: campaignA,
    });

    const res = await app.inject({ method: 'POST', url: `/api/unsubscribe/${token}` });

    expect(res.statusCode).toBe(200);
    expect(await statusOf(subA)).toBe('unsubscribed');
    expect(await statusOf(subB)).toBe('subscribed');
  });

  it('stores the opt-out in the token’s campaign when that campaign has no row (mail-jobs-1)', async () => {
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db.deleteFrom('campaign_subscriptions').where('id', '=', subB).execute();
    const token = encodeUnsubscribeToken({ tenantId, personId, email: 'dual@example.com', campaignId: campaignB });

    const res = await app.inject({ method: 'POST', url: `/api/unsubscribe/${token}` });

    expect(res.statusCode).toBe(200);
    expect(await statusOf(subA)).toBe('subscribed');
    const inB = await db
      .selectFrom('campaign_subscriptions')
      .select('status')
      .where('campaign_id', '=', campaignB)
      .execute();
    expect(inB).toEqual([{ status: 'unsubscribed' }]);
  });

  it('still stops every campaign when the token carries no campaign (automation, and old links)', async () => {
    const token = encodeUnsubscribeToken({ tenantId, personId, email: 'dual@example.com' });

    await app.inject({ method: 'POST', url: `/api/unsubscribe/${token}` });

    expect(await statusOf(subA)).toBe('unsubscribed');
    expect(await statusOf(subB)).toBe('unsubscribed');
  });

  it('round-trips the campaign scope through the signed token', async () => {
    const token = encodeUnsubscribeToken({
      tenantId,
      personId,
      email: 'dual@example.com',
      campaignId: campaignA,
    });
    const res = await app.inject({ method: 'GET', url: `/api/unsubscribe/${token}` });

    // GET still only confirms — scoping must not have made it mutate.
    expect(res.statusCode).toBe(200);
    expect(await statusOf(subA)).toBe('subscribed');
  });
});
