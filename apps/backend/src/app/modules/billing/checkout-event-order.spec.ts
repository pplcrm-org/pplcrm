import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_not_a_real_key',
      stripeWebhookSecret: 'whsec_test_secret',
      stripePlanGrassrootsPriceId: 'price_order_grassroots',
      stripePlanMovementPriceId: 'price_order_movement',
      stripePlanGrassrootsAnnualPriceId: 'price_order_grassroots_annual',
      stripePlanMovementAnnualPriceId: 'price_order_movement_annual',
    },
  };
});

const stripeCalls = vi.hoisted(() => ({ retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn(), list: vi.fn() }));
vi.mock('stripe', () => ({
  default: class MockStripe {
    subscriptions = stripeCalls;
    checkout = { sessions: { create: vi.fn() } };
    customers = { create: vi.fn() };
  },
}));

import { BaseRepository } from '../../lib/base.repo';
import { WebhookEventWorker } from '../../lib/jobs/webhook-worker';
import { BillingController } from './controller';

/**
 * D3:money-6, M1:FIN-02, M1:FIN-11, S2:MONEY-4. `checkout.session.completed` can be handled late: Stripe
 * delivers events out of order, and a failed attempt is repeated later. It must neither cancel the
 * subscription the workspace bought afterwards, nor bring back one that has ended.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const BOUGHT_AT = 1_700_000_000;

interface FakeSubscription {
  id: string;
  status: string;
  created: number;
  price: string;
}

describe('checkout.session.completed handled late', () => {
  const controller = new BillingController();
  const worker = new WebhookEventWorker();
  let tenantId: string;
  let customerId: string;
  let first: string;
  let second: string;
  let subscriptions: Map<string, FakeSubscription>;
  let eventIds: string[];

  const add = (id: string, created: number, price = 'price_order_grassroots'): void => {
    subscriptions.set(id, { id, status: 'active', created, price });
  };
  const statusOf = (id: string): string | undefined => subscriptions.get(id)?.status;
  const asStripe = ({ price, ...subscription }: FakeSubscription) => ({
    ...subscription,
    customer: customerId,
    items: { data: [{ id: 'si_1', price: { id: price }, quantity: 1, current_period_end: null }] },
  });

  beforeEach(async () => {
    tenantId = rand();
    customerId = `cus_order_${tenantId}`;
    first = `sub_first_${tenantId}`;
    second = `sub_second_${tenantId}`;
    subscriptions = new Map();
    eventIds = [];
    add(first, BOUGHT_AT);
    add(second, BOUGHT_AT + 60, 'price_order_movement');

    stripeCalls.retrieve.mockReset().mockImplementation((id: string) => {
      const found = subscriptions.get(id);
      return found
        ? Promise.resolve(asStripe(found))
        : Promise.reject(Object.assign(new Error(`No such subscription: '${id}'`), { code: 'resource_missing' }));
    });
    // Stripe lists the newest first.
    stripeCalls.list
      .mockReset()
      .mockImplementation(() => Promise.resolve({ data: [...subscriptions.values()].reverse().map(asStripe) }));
    stripeCalls.cancel.mockReset().mockImplementation((id: string) => {
      const found = subscriptions.get(id);
      if (found) found.status = 'canceled';
      return Promise.resolve({});
    });
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Checkout Order', stripe_customer_id: customerId })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (eventIds.length > 0) await db.deleteFrom('webhook_events').where('id', 'in', eventIds).execute();
    for (const table of ['background_jobs', 'settings']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const tenant = () => db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirstOrThrow();
  const event = (type: string, object: object, created = BOUGHT_AT) => ({
    id: `evt_${rand()}`,
    type,
    created,
    data: { object },
  });
  const checkout = (id: string) =>
    event('checkout.session.completed', {
      id: `cs_${id}`,
      metadata: { tenantId },
      subscription: id,
      customer: customerId,
    });
  const completed = (id: string): Promise<void> => controller.processWebhookEvent(checkout(id) as any);
  const ended = async (id: string): Promise<void> => {
    const found = subscriptions.get(id);
    if (found) found.status = 'canceled';
    await controller.processWebhookEvent(event('customer.subscription.deleted', { id, customer: customerId }) as any);
  };

  it('control: events in order leave the second subscription running and cancel the first', async () => {
    await completed(first);
    await completed(second);
    expect({ first: statusOf(first), second: statusOf(second) }).toEqual({ first: 'canceled', second: 'active' });
    expect(await tenant()).toMatchObject({ stripe_subscription_id: second, subscription_plan: 'movement' });
  });

  it('a late event for the first checkout keeps the second subscription and stops the first', async () => {
    await completed(second);
    await completed(first);
    expect({ first: statusOf(first), second: statusOf(second) }).toEqual({ first: 'canceled', second: 'active' });
    expect(await tenant()).toMatchObject({ stripe_subscription_id: second, subscription_plan: 'movement' });
  });

  it('keeps the second subscription when the first event is repeated by the worker after a Stripe outage', async () => {
    const handle = async (stored: string): Promise<string> => {
      const due = { run_at: new Date(Date.now() - 60_000) };
      await db.updateTable('webhook_events').set(due).where('id', '=', stored).execute();
      await (worker as any).processNextEvent(stored);
      const row = await db.selectFrom('webhook_events').select('status').where('id', '=', stored).executeTakeFirst();
      return String(row?.status);
    };
    const store = async (id: string): Promise<string> => {
      const stripeEvent = checkout(id);
      const row = await db
        .insertInto('webhook_events')
        .values({
          stripe_event_id: stripeEvent.id,
          type: stripeEvent.type,
          payload: JSON.stringify(stripeEvent),
          status: 'pending',
          max_attempts: 8,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      eventIds.push(String(row.id));
      return String(row.id);
    };

    stripeCalls.retrieve.mockRejectedValueOnce(new Error('Stripe is unavailable'));
    const older = await store(first);
    expect(await handle(older)).toBe('pending');
    expect(await handle(await store(second))).toBe('processed');
    expect(await handle(older)).toBe('processed');
    expect(statusOf(second)).toBe('active');
    expect(await tenant()).toMatchObject({ stripe_subscription_id: second, subscription_plan: 'movement' });
  });

  it('the billing page sync, then both events in order, leaves one subscription running', async () => {
    const bought = subscriptions.get(second);
    subscriptions.delete(second);
    await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });
    if (bought) subscriptions.set(second, bought);
    await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

    await completed(first);
    await completed(second);
    expect({ first: statusOf(first), second: statusOf(second) }).toEqual({ first: 'canceled', second: 'active' });
    expect((await tenant()).stripe_subscription_id).toBe(second);
  });

  it('does not give a paid plan for a subscription that has ended', async () => {
    await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });
    await ended(second);
    expect((await tenant()).subscription_plan).toBe('free');
    await completed(second);
    expect(await tenant()).toMatchObject({
      subscription_plan: 'free',
      subscription_status: 'canceled',
      stripe_subscription_id: null,
    });
  });

  it('does not give a paid plan for a subscription that is no longer being paid', async () => {
    const unpaid = subscriptions.get(second);
    if (unpaid) unpaid.status = 'unpaid';
    await completed(second);
    expect(await tenant()).toMatchObject({
      subscription_plan: 'free',
      subscription_status: 'unpaid',
      stripe_subscription_id: second,
    });
  });

  it.each(['canceled', 'missing'])('takes over from a stored subscription that is %s in Stripe', async (state) => {
    await completed(second);
    if (state === 'missing') subscriptions.delete(second);
    else await ended(second);
    await db.updateTable('tenants').set({ stripe_subscription_id: second }).where('id', '=', tenantId).execute();

    await completed(first);
    expect(statusOf(first)).toBe('active');
    expect(await tenant()).toMatchObject({ stripe_subscription_id: first, subscription_plan: 'grassroots' });
  });

  it('is tried again, and changes nothing, when Stripe cannot say which subscription is newer', async () => {
    await completed(second);
    stripeCalls.retrieve
      .mockResolvedValueOnce(
        asStripe({ id: first, status: 'active', created: BOUGHT_AT, price: 'price_order_movement' }),
      )
      .mockRejectedValueOnce(new Error('Stripe is unavailable'));
    await expect(completed(first)).rejects.toThrow('Stripe is unavailable');
    expect(stripeCalls.cancel).not.toHaveBeenCalled();
    expect((await tenant()).stripe_subscription_id).toBe(second);
  });
});
