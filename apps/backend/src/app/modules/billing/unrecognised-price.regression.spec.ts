/**
 * Regression for commit 4d610886 (REVIEW7 B1, the Stripe-price part). When a subscription's price id
 * is not one of the configured STRIPE_PLAN_*_PRICE_ID values, the plan is a fallback guess (the
 * tenant's stored plan, worst case 'free' with a ladder max of 1). Clamping the paid seat quantity
 * against that guess and pushing it to Stripe would cut a paying customer's billed quantity because
 * an env var is missing. An unrecognised price must keep the stored plan, store the raw Stripe
 * quantity, and never write to the customer's Stripe subscription.
 *
 * The commit changed the subscription paths (customer.subscription.updated webhook and
 * syncSubscriptionFromStripe); it did not touch invoice handling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_live_key_not_mock',
      stripeWebhookSecret: 'whsec_test_secret',
      stripePlanGrassrootsPriceId: 'price_test_grassroots',
      stripePlanMovementPriceId: 'price_test_movement',
      stripePlanGrassrootsAnnualPriceId: 'price_test_grassroots_annual',
      stripePlanMovementAnnualPriceId: 'price_test_movement_annual',
    },
  };
});

const { subsRetrieve, subsUpdate, subsList } = vi.hoisted(() => ({
  subsRetrieve: vi.fn(),
  subsUpdate: vi.fn(),
  subsList: vi.fn(),
}));
vi.mock('stripe', () => ({
  default: class MockStripe {
    webhooks = { constructEvent: (payload: string) => JSON.parse(payload) };
    subscriptions = { retrieve: subsRetrieve, update: subsUpdate, cancel: vi.fn(), list: subsList };
    checkout = { sessions: { create: vi.fn() } };
    customers = { create: vi.fn() };
  },
}));

import { maxQuantity } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import { BillingController } from './controller';

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('an unrecognised Stripe price never clamps or downgrades a paying tenant', () => {
  const controller = new BillingController();
  let tenantId: string;
  let customerId: string;
  let subscriptionId: string;

  async function seed(plan: string, quantity: number): Promise<void> {
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Unrecognised Price Tenant',
        subscription_plan: plan,
        subscription_status: 'active',
        subscription_quantity: quantity,
        subscription_interval: 'month',
        stripe_customer_id: customerId,
        stripe_subscription_id: subscriptionId,
      })
      .execute();
  }

  async function readTenant(): Promise<any> {
    return db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
  }

  function liveSubscription(priceId: string, quantity: number): any {
    return {
      id: subscriptionId,
      customer: customerId,
      status: 'active',
      items: { data: [{ id: 'si_1', price: { id: priceId }, quantity, current_period_end: null }] },
    };
  }

  function updatedEvent(priceId: string, quantity: number): any {
    return {
      id: `evt_price_${tenantId}`,
      type: 'customer.subscription.updated',
      created: 1_700_000_000,
      data: { object: liveSubscription(priceId, quantity) },
    };
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    subsRetrieve.mockReset();
    subsUpdate.mockReset().mockResolvedValue({});
    subsList.mockReset();
    tenantId = rand();
    customerId = `cus_price_${tenantId}`;
    subscriptionId = `sub_price_${tenantId}`;
  });

  afterEach(async () => {
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('customer.subscription.updated webhook', () => {
    it('stored plan "free" (ladder max 1): keeps the plan and the raw quantity, writes nothing to Stripe', async () => {
      await seed('free', 1);

      await controller.processWebhookEvent(updatedEvent('price_not_in_our_plan_table', 7));

      const tenant = await readTenant();
      expect(tenant.subscription_plan).toBe('free');
      expect(tenant.subscription_quantity).toBe(7);
      expect(subsRetrieve).not.toHaveBeenCalled();
      expect(subsUpdate).not.toHaveBeenCalled();
    });

    it('stored paid plan: quantity above that plan’s ladder is stored raw and Stripe is not lowered', async () => {
      await seed('grassroots', 3);
      const aboveLadder = maxQuantity('grassroots') + 4;

      await controller.processWebhookEvent(updatedEvent('price_not_in_our_plan_table', aboveLadder));

      const tenant = await readTenant();
      expect(tenant.subscription_plan).toBe('grassroots');
      expect(tenant.subscription_quantity).toBe(aboveLadder);
      expect(subsUpdate).not.toHaveBeenCalled();
    });

    it('control: a RECOGNISED price with a quantity above its ladder is clamped and pushed to Stripe', async () => {
      await seed('grassroots', 3);
      const aboveLadder = maxQuantity('grassroots') + 4;
      subsRetrieve.mockResolvedValue(liveSubscription('price_test_grassroots', aboveLadder));

      await controller.processWebhookEvent(updatedEvent('price_test_grassroots', aboveLadder));

      expect((await readTenant()).subscription_quantity).toBe(maxQuantity('grassroots'));
      expect(subsUpdate).toHaveBeenCalledTimes(1);
    });
  });

  describe('syncSubscriptionFromStripe (billing page return)', () => {
    it('keeps the stored plan and raw quantity and writes nothing to Stripe', async () => {
      await seed('free', 1);
      subsList.mockResolvedValue({ data: [liveSubscription('price_not_in_our_plan_table', 7)] });

      const result = await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

      expect(result).toEqual({ synced: true, plan: 'free' });
      const tenant = await readTenant();
      expect(tenant.subscription_plan).toBe('free');
      expect(tenant.subscription_quantity).toBe(7);
      expect(subsUpdate).not.toHaveBeenCalled();
    });

    it('control: a RECOGNISED price with a quantity above its ladder is clamped and pushed to Stripe', async () => {
      await seed('grassroots', 3);
      const aboveLadder = maxQuantity('grassroots') + 4;
      const live = liveSubscription('price_test_grassroots', aboveLadder);
      subsList.mockResolvedValue({ data: [live] });
      subsRetrieve.mockResolvedValue(live);

      await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

      expect((await readTenant()).subscription_quantity).toBe(maxQuantity('grassroots'));
      expect(subsUpdate).toHaveBeenCalledTimes(1);
    });
  });
});
