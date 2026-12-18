import Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Stripe must look "configured" (not mock mode) with a webhook secret, so the route verifies the
// signature for real. Unlike the other billing specs, `stripe` is NOT mocked here: the actual
// `stripe.webhooks.constructEvent` runs, and payloads are signed with the library's own
// `generateTestHeaderString`. Nothing contacts Stripe — verification is local computation.
const TEST_SECRET = 'whsec_billing_route_spec_secret';
vi.mock('../../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_billing_route_spec_not_mock',
      stripeWebhookSecret: 'whsec_billing_route_spec_secret',
    },
  };
});

import { env } from '../../../../env';
import { FastifyServer } from '../../../../fastify.server';
import { BaseRepository } from '../../../lib/base.repo';

/**
 * POST /api/billing/webhook through the assembled server, so the exact-path raw-body content-type
 * parser in fastify.server.ts is in the loop: the signature is computed over the original bytes,
 * and a parser that handed the handler a parsed object would fail every valid delivery.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const db = (BaseRepository as any)._db;
const URL = '/api/billing/webhook';

describe('billing webhook route (real Stripe signature verification)', () => {
  let server: FastifyServer;
  let app: any;
  const createdEventIds: string[] = [];

  const makeEvent = (): { id: string; payload: string } => {
    const id = `evt_http_billing_${rand()}`;
    createdEventIds.push(id);
    const payload = JSON.stringify({
      id,
      object: 'event',
      api_version: '2025-01-27.acacia',
      created: Math.floor(Date.now() / 1000),
      type: 'customer.created',
      data: { object: { id: `cus_${rand()}`, object: 'customer' } },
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
    expect(env.stripeWebhookSecret).toBe(TEST_SECRET);
    server = new FastifyServer();
    app = (server as any).server;
    await app.ready();
  });

  afterEach(async () => {
    env.stripeWebhookSecret = TEST_SECRET;
    if (createdEventIds.length) {
      await db.deleteFrom('webhook_events').where('stripe_event_id', 'in', createdEventIds).execute();
      createdEventIds.length = 0;
    }
  });

  afterAll(async () => {
    await server.close();
  });

  it('rejects a request with no Stripe-Signature header: 400 and nothing stored', async () => {
    const { id, payload } = makeEvent();
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('rejects a payload signed with the wrong secret: 400 and nothing stored', async () => {
    const { id, payload } = makeEvent();
    const res = await post(payload, sign(payload, 'whsec_someone_elses_secret'));
    expect(res.statusCode).toBe(400);
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('rejects a payload altered after it was signed: 400 and nothing stored', async () => {
    const { id, payload } = makeEvent();
    const signature = sign(payload);
    const res = await post(payload.replace('customer.created', 'customer.deleted'), signature);
    expect(res.statusCode).toBe(400);
    expect(await rowsFor(id)).toHaveLength(0);
  });

  it('accepts a correctly signed event: 200 and exactly one stored pending event', async () => {
    const { id, payload } = makeEvent();
    const res = await post(payload, sign(payload));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true });
    const rows = await rowsFor(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe('customer.created');
    expect(rows[0].status).toBe('pending');
    expect(rows[0].max_attempts).toBe(8); // PAY-11: the column default (3) is too few
  });

  it('stores one row when the same event id is delivered twice', async () => {
    const { id, payload } = makeEvent();
    const first = await post(payload, sign(payload));
    const second = await post(payload, sign(payload));
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(await rowsFor(id)).toHaveLength(1);
  });

  it('refuses an unsigned body that would only be accepted in mock mode, when a secret is configured', async () => {
    // Mock mode parses the body without verifying it; with a secret set that path must be closed.
    const { id, payload } = makeEvent();
    const res = await post(payload);
    expect(res.statusCode).toBe(400);
    expect(await rowsFor(id)).toHaveLength(0);
  });
});
