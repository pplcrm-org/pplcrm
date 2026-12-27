import Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A real (non-mock) Stripe client with a Connect webhook secret, so the real signature check runs.
// Nothing contacts Stripe: verification with a local secret is pure computation.
const TEST_SECRET = 'whsec_donations_route_spec_secret';
vi.mock('../../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_donations_route_spec_not_mock',
      stripeConnectWebhookSecret: 'whsec_donations_route_spec_secret',
      allowMockPayments: false,
    },
  };
});

import { env } from '../../../../env';
import { FastifyServer } from '../../../../fastify.server';
import { BaseRepository } from '../../../lib/base.repo';
import { STRIPE_ACCOUNT_ID_KEY, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY } from '../stripe-connect';

/**
 * POST /api/donations/webhook (Stripe Connect) through the assembled server. The tenant is derived
 * from `event.account`, so the important properties are: nothing is stored unless the signature
 * verifies, an unknown account is acknowledged but never stored, and a known account's event is
 * stored for THAT tenant only.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const db = (BaseRepository as any)._db;
const URL = '/api/donations/webhook';

describe('donations Connect webhook route (real Stripe signature verification)', () => {
  let server: FastifyServer;
  let app: any;
  let tenantId: string;
  let accountId: string;
  const createdEventIds: string[] = [];

  const makeEvent = (
    account: string | undefined,
    metadata: Record<string, string> = {},
  ): { id: string; payload: string } => {
    const id = `evt_http_connect_${rand()}`;
    createdEventIds.push(id);
    const payload = JSON.stringify({
      id,
      object: 'event',
      api_version: '2025-01-27.acacia',
      created: Math.floor(Date.now() / 1000),
      type: 'checkout.session.completed',
      ...(account ? { account } : {}),
      data: { object: { id: `cs_${rand()}`, object: 'checkout.session', metadata } },
    });
    return { id, payload };
  };

  const sign = (payload: string, secret = TEST_SECRET): string =>
    Stripe.webhooks.generateTestHeaderString({ payload, secret });

  const post = (payload: string, signature?: string) =>
    app.inject({
      method: 'POST',
      url: URL,
      headers: { 'content-type': 'application/json', ...(signature ? { 'stripe-signature': signature } : {}) },
      payload,
    });

  const rowsFor = async (id: string): Promise<any[]> =>
    db.selectFrom('webhook_events').selectAll().where('stripe_event_id', '=', id).execute();

  beforeAll(async () => {
    server = new FastifyServer();
    app = (server as any).server;
    await app.ready();
  });

  beforeEach(async () => {
    tenantId = rand();
    accountId = `acct_http_${rand()}`;
    await db.insertInto('tenants').values({ id: tenantId, name: 'Connect Webhook Route Tenant' }).execute();
    await db
      .insertInto('settings')
      .values({ tenant_id: tenantId, key: STRIPE_ACCOUNT_ID_KEY, value: JSON.stringify(accountId) })
      .execute();
  });

  afterEach(async () => {
    env.stripeConnectWebhookSecret = TEST_SECRET;
    env.allowMockPayments = false;
    if (createdEventIds.length) {
      await db.deleteFrom('webhook_events').where('stripe_event_id', 'in', createdEventIds).execute();
      createdEventIds.length = 0;
    }
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  afterAll(async () => {
    await server.close();
  });

  it('rejects a request with no Stripe-Signature header: 400 and nothing stored', async () => {
    const { id, payload } = makeEvent(accountId);
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('rejects a payload signed with the wrong secret: 400 and nothing stored', async () => {
    const { id, payload } = makeEvent(accountId);
    const res = await post(payload, sign(payload, 'whsec_someone_elses_secret'));
    expect(res.statusCode).toBe(400);
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('fails closed when no secret is configured and mock payments are not allowed', async () => {
    env.stripeConnectWebhookSecret = undefined;
    env.allowMockPayments = false;
    const { id, payload } = makeEvent(accountId);
    const res = await post(payload, sign(payload));
    expect(res.statusCode).toBe(400);
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('acknowledges a validly signed event for an unknown connected account with 200 and stores nothing', async () => {
    const { id, payload } = makeEvent(`acct_unknown_${rand()}`);
    const res = await post(payload, sign(payload));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true });
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('stores a validly signed event for a known connected account once, for that tenant', async () => {
    const { id, payload } = makeEvent(accountId);
    const res = await post(payload, sign(payload));
    expect(res.statusCode).toBe(200);
    const rows = await rowsFor(id);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].tenant_id)).toBe(tenantId);
    expect(rows[0].status).toBe('pending');
    expect(rows[0].max_attempts).toBe(8); // PAY-11: the column default (3) is too few
  });

  // The owner of a connected account writes the metadata of its payments.
  it('stores the event for the workspace of the account, whatever workspace its text names', async () => {
    const otherId = rand();
    await db.insertInto('tenants').values({ id: otherId, name: 'Named In The Metadata' }).execute();
    try {
      const { id, payload } = makeEvent(accountId, { tenantId: otherId });
      expect((await post(payload, sign(payload))).statusCode).toBe(200);
      expect((await rowsFor(id)).map((row) => String(row.tenant_id))).toEqual([tenantId]);
    } finally {
      await db.deleteFrom('webhook_events').where('tenant_id', '=', otherId).execute();
      await db.deleteFrom('tenants').where('id', '=', otherId).execute();
    }
  });

  // A refund or chargeback can arrive after the workspace disconnected Stripe. It must still be
  // stored for that workspace, not acknowledged and dropped.
  it('stores an event for an account the tenant has since disconnected, for that tenant', async () => {
    await db
      .updateTable('settings')
      .set({ key: STRIPE_PREVIOUS_ACCOUNT_IDS_KEY, value: JSON.stringify([`acct_older_${rand()}`, accountId]) })
      .where('tenant_id', '=', tenantId)
      .where('key', '=', STRIPE_ACCOUNT_ID_KEY)
      .execute();
    const { id, payload } = makeEvent(accountId);
    const res = await post(payload, sign(payload));
    expect(res.statusCode).toBe(200);
    const rows = await rowsFor(id);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].tenant_id)).toBe(tenantId);
  });

  it('stores one row when the same event id is delivered twice', async () => {
    const { id, payload } = makeEvent(accountId);
    const first = await post(payload, sign(payload));
    const second = await post(payload, sign(payload));
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(await rowsFor(id)).toHaveLength(1);
  });
});
