import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock env BEFORE importing the controller so the module is not in Stripe mock mode.
vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_not_a_real_key',
      stripeWebhookSecret: 'whsec_test_secret',
      stripePlanGrassrootsPriceId: 'price_size_grassroots',
      stripePlanMovementPriceId: 'price_size_movement',
      stripePlanGrassrootsAnnualPriceId: 'price_size_grassroots_annual',
      stripePlanMovementAnnualPriceId: 'price_size_movement_annual',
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
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { loadSendingTenant, monthlyEmailCap } from '../newsletters/send-guards';
import { BillingController } from './controller';
import { checkTenantUsage } from './usage-limits';
import { subscribeEveryone } from '../../lib/test-utils/subscribe-everyone';

/**
 * M1:FIN-01. What a workspace is charged, and how much it may send, after its list shrinks. A small
 * in-memory Stripe keeps the subscription and writes the invoices as Stripe does: the renewal charges
 * the quantity it holds at that moment, and `always_invoice` charges the difference between the
 * quantity it holds and the new one, for the days left.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Published monthly Grassroots prices: up to 1,000 subscribers, up to 2,500, up to 5,000. */
const PRICE_BY_QUANTITY: Record<number, number> = { 1: 29, 2: 49, 3: 69 };
const IN_FIRST_BRACKET = 500;
const IN_SECOND_BRACKET = 1_001;
const IN_THIRD_BRACKET = 2_501;
/** Monthly Grassroots allowances of the first two brackets: 6 emails per subscriber. */
const FIRST_ALLOWANCE = 6_000;
const SECOND_ALLOWANCE = 15_000;

describe('the subscription size after the list shrinks', () => {
  let controller: BillingController;
  let tenantId: string;
  let userId: string;
  let householdId: string;
  let subscriptionId: string;
  let customerId: string;
  let stripeSubscription: { status: string; quantity: number; price: string; periodEnd: Date };
  /** Every amount taken, in US dollars, in order. */
  let charged: number[];
  /** Share of the current period still to run, for charges during the period. */
  let periodLeft: number;

  const asStripe = () => ({
    id: subscriptionId,
    customer: customerId,
    status: stripeSubscription.status,
    items: {
      data: [
        {
          id: 'si_1',
          price: { id: stripeSubscription.price },
          quantity: stripeSubscription.quantity,
          current_period_end: Math.floor(stripeSubscription.periodEnd.getTime() / 1000),
        },
      ],
    },
  });

  beforeEach(async () => {
    controller = new BillingController();
    tenantId = rand();
    userId = rand();
    householdId = rand();
    customerId = `cus_size_${tenantId}`;
    subscriptionId = `sub_size_${tenantId}`;
    charged = [];
    periodLeft = 1;

    stripeCalls.retrieve.mockReset().mockImplementation(() => Promise.resolve(asStripe()));
    stripeCalls.update.mockReset().mockImplementation((_id: string, change: any) => {
      const [item] = change.items;
      if (change.proration_behavior === 'always_invoice') {
        charged.push((PRICE_BY_QUANTITY[item.quantity] - PRICE_BY_QUANTITY[stripeSubscription.quantity]) * periodLeft);
      }
      stripeSubscription.quantity = item.quantity;
      if (item.price) stripeSubscription.price = item.price;
      return Promise.resolve(asStripe());
    });

    const audit = { createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Size Test', stripe_customer_id: customerId })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `size-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'Owner',
        role: 'owner',
        verified: true,
        ...audit,
      })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, ...audit })
      .execute();
  });

  afterEach(async () => {
    for (const table of [
      'background_jobs',
      'notifications',
      'settings',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const tenant = () => db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirstOrThrow();

  async function setSubscribers(count: number): Promise<void> {
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    const rows = Array.from({ length: count }, (_, i) => ({
      tenant_id: tenantId,
      household_id: householdId,
      email: `s${i}-${tenantId}@example.com`,
      createdby_id: userId,
      updatedby_id: userId,
    }));
    await db.insertInto('persons').values(rows).execute();
    await subscribeEveryone(db, tenantId, userId);
  }

  async function subscribe(quantity: number, daysToRenewal: number, interval: 'month' | 'year' = 'month') {
    const periodEnd = new Date(Math.floor((Date.now() + daysToRenewal * DAY_MS) / 1000) * 1000);
    stripeSubscription = {
      status: 'active',
      quantity,
      price: interval === 'year' ? 'price_size_grassroots_annual' : 'price_size_grassroots',
      periodEnd,
    };
    await db
      .updateTable('tenants')
      .set({
        subscription_plan: 'grassroots',
        subscription_status: 'active',
        subscription_quantity: quantity,
        subscription_interval: interval,
        subscription_ends_at: periodEnd,
        stripe_subscription_id: subscriptionId,
      })
      .where('id', '=', tenantId)
      .execute();
  }

  const send = (type: string, object: object, previous_attributes?: object): Promise<void> =>
    controller.processWebhookEvent({
      id: `evt_${rand()}`,
      type,
      created: Math.floor(Date.now() / 1000),
      data: { object, previous_attributes },
    } as any);

  const invoicePaid = (reason: 'subscription_cycle' | 'subscription_update'): Promise<void> =>
    send('invoice.paid', {
      id: `in_${rand()}`,
      customer: customerId,
      billing_reason: reason,
      amount_paid: 0,
      currency: 'usd',
    });

  /** The usage check that runs every day. */
  const dailyCheck = (): Promise<void> => checkTenantUsage(tenantId, db);

  /** A new month starts: Stripe charges the quantity it holds, then sends its events. */
  async function renew(): Promise<void> {
    charged.push(PRICE_BY_QUANTITY[stripeSubscription.quantity]);
    stripeSubscription.periodEnd = new Date(Date.now() + 30 * DAY_MS);
    await send('customer.subscription.updated', asStripe());
    await invoicePaid('subscription_cycle');
  }

  const allowance = async (): Promise<number> => {
    const sending = await loadSendingTenant(db, tenantId);
    return monthlyEmailCap(sending.plan, sending.subscription_quantity);
  };

  describe('price', () => {
    it('control: a list that stays in the second bracket is charged its price at each renewal', async () => {
      await setSubscribers(IN_SECOND_BRACKET);
      await subscribe(2, 1);
      await dailyCheck();
      await renew();
      await renew();
      expect(charged).toEqual([49, 49]);
    });

    it('control: growth during a period is charged once, for the days left', async () => {
      await subscribe(1, 15);
      await setSubscribers(IN_SECOND_BRACKET);
      periodLeft = 0.5;
      await dailyCheck();
      await dailyCheck();
      expect(charged).toEqual([10]);
    });

    it.each(['month', 'year'] as const)(
      'charges the lower price at the next renewal, as the terms promise (billed by the %s)',
      async (interval) => {
        await subscribe(2, 1, interval);
        await setSubscribers(IN_FIRST_BRACKET);
        await dailyCheck();
        await renew();
        expect(charged).toEqual([29]);
      },
    );

    it('leaves the size alone until a week before the renewal', async () => {
      await setSubscribers(IN_FIRST_BRACKET);
      await subscribe(2, 8);
      await dailyCheck();
      expect(stripeSubscription.quantity).toBe(2);

      await subscribe(2, 6);
      await dailyCheck();
      expect(stripeSubscription.quantity).toBe(1);
    });

    it('asks Stripe for the renewal date when the stored one has passed', async () => {
      await setSubscribers(IN_FIRST_BRACKET);
      await subscribe(2, 25);
      await db
        .updateTable('tenants')
        .set({ subscription_ends_at: new Date(Date.now() - DAY_MS) })
        .where('id', '=', tenantId)
        .execute();
      await dailyCheck();
      expect(stripeSubscription.quantity).toBe(2);
    });

    it('does not charge again for a bracket this period already paid for', async () => {
      await subscribe(2, 3);
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      expect(stripeSubscription.quantity).toBe(1);

      await setSubscribers(IN_SECOND_BRACKET);
      await dailyCheck();
      expect(charged).toEqual([]);
      const emails = await db
        .selectFrom('background_jobs')
        .select('payload')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(JSON.stringify(emails)).not.toContain('new price bracket');

      await renew();
      expect(charged).toEqual([49]);
    });

    it('charges only the difference with the bracket already paid for', async () => {
      await subscribe(2, 3);
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      await setSubscribers(IN_THIRD_BRACKET);
      await dailyCheck();
      expect(charged).toEqual([20]);
      expect(stripeSubscription.quantity).toBe(3);
    });

    it('charges again for growth once the paid period is over', async () => {
      await subscribe(2, 1);
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      // What the clock does: the period that was paid for ends.
      await db
        .updateTable('tenants')
        .set({ subscription_paid_until: new Date(Date.now() - 1000) })
        .where('id', '=', tenantId)
        .execute();
      await renew();
      await setSubscribers(IN_SECOND_BRACKET);
      await dailyCheck();
      expect(charged).toEqual([29, 20]);
    });

    it('keeps the bracket when the paid invoice was for a change during the period', async () => {
      await subscribe(1, 15);
      await setSubscribers(IN_SECOND_BRACKET);
      await dailyCheck();
      expect((await tenant()).subscription_quantity).toBe(2);
      await setSubscribers(IN_FIRST_BRACKET);
      await invoicePaid('subscription_update');
      expect((await tenant()).subscription_quantity).toBe(2);
    });

    it('gives the full credit when the plan is changed after the size was lowered', async () => {
      await subscribe(2, 3);
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      stripeCalls.update.mockClear();

      await controller.switchPlan({ tenant_id: tenantId, user_id: userId }, 'movement');

      // Stripe credits the size the subscription has when it is changed, so the paid size comes back first.
      expect(stripeCalls.update.mock.calls.map(([, change]) => change)).toEqual([
        { items: [{ id: 'si_1', quantity: 2 }], proration_behavior: 'none' },
        {
          items: [{ id: 'si_1', price: 'price_size_movement', quantity: 1 }],
          proration_behavior: 'always_invoice',
          payment_behavior: 'error_if_incomplete',
          cancel_at_period_end: false,
        },
      ]);
      expect(await tenant()).toMatchObject({ subscription_paid_quantity: null, subscription_paid_until: null });
    });

    // Bringing the paid size back makes Stripe send an event that still names the old plan. It is handled
    // after the change is stored, and Stripe can deliver the two in either order.
    it.each([
      ['in order', [0, 1]],
      ['in the other order', [1, 0]],
    ] as const)('keeps the new plan when the events of that change arrive %s', async (_case, order) => {
      await subscribe(2, 3);
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      stripeCalls.update.mockClear();
      const lowered = asStripe();
      await controller.switchPlan({ tenant_id: tenantId, user_id: userId }, 'movement');
      const steps = await Promise.all(stripeCalls.update.mock.results.map((result) => result.value));
      expect(steps.map((step) => step.items.data[0].price.id)).toEqual([
        'price_size_grassroots',
        'price_size_movement',
      ]);

      const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
      const plans: string[] = [];
      for (const index of order) {
        const before = index === 0 ? lowered : steps[index - 1];
        await send('customer.subscription.updated', steps[index], { items: before.items });
        plans.push((await tenant()).subscription_plan);
      }
      const mails = sendMail.mock.calls.map(([mail]) => mail.subject);
      sendMail.mockRestore();
      expect({ plans, mails }).toEqual({ plans: ['movement', 'movement'], mails: [] });
      expect((await tenant()).subscription_quantity).toBe(1);
    });

    it('control: a plan changed on the pages of Stripe, and a subscription that was paid again, are stored', async () => {
      await subscribe(1, 15);
      const before = asStripe();
      stripeSubscription.price = 'price_size_movement';
      await send('customer.subscription.updated', asStripe(), { items: before.items });
      expect((await tenant()).subscription_plan).toBe('movement');

      await send('customer.subscription.updated', { ...asStripe(), status: 'unpaid' }, { status: 'past_due' });
      expect((await tenant()).subscription_plan).toBe('free');
      await send('customer.subscription.updated', asStripe(), { status: 'unpaid' });
      expect(await tenant()).toMatchObject({ subscription_plan: 'movement', subscription_status: 'active' });
    });
  });

  describe('allowance', () => {
    it('stays at the paid size until the renewal, on the sending limit and on the billing page', async () => {
      await subscribe(2, 3);
      await setSubscribers(IN_FIRST_BRACKET);
      expect(await allowance()).toBe(SECOND_ALLOWANCE);

      await dailyCheck();
      expect(stripeSubscription.quantity).toBe(1);
      expect(await allowance()).toBe(SECOND_ALLOWANCE);
      expect(await controller.getUsage({ tenant_id: tenantId })).toMatchObject({
        billedQuantity: 2,
        subscriberCap: 2_500,
        emailCap: SECOND_ALLOWANCE,
        monthlyPrice: 49,
      });

      await db
        .updateTable('tenants')
        .set({ subscription_paid_until: new Date(Date.now() - 1000) })
        .where('id', '=', tenantId)
        .execute();
      expect(await allowance()).toBe(FIRST_ALLOWANCE);
      expect(await controller.getUsage({ tenant_id: tenantId })).toMatchObject({
        billedQuantity: 1,
        monthlyPrice: 29,
      });
    });

    it('keeps the first, higher size when the size is lowered twice in one period', async () => {
      await subscribe(3, 3);
      await setSubscribers(IN_SECOND_BRACKET);
      await dailyCheck();
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      expect(await tenant()).toMatchObject({
        subscription_quantity: 1,
        subscription_paid_quantity: 3,
        subscription_paid_until: stripeSubscription.periodEnd,
      });
    });

    it('is kept when Stripe reports the lower size before anything else does', async () => {
      await subscribe(2, 3);
      stripeSubscription.quantity = 1;
      await send('customer.subscription.updated', asStripe());
      expect((await tenant()).subscription_quantity).toBe(1);
      expect(await allowance()).toBe(SECOND_ALLOWANCE);

      // The same event again, or another one about the same subscription, changes nothing.
      await send('customer.subscription.updated', asStripe());
      expect(await allowance()).toBe(SECOND_ALLOWANCE);
    });

    it('is kept when the billing page copies the subscription from Stripe', async () => {
      await subscribe(2, 3);
      stripeSubscription.quantity = 1;
      stripeCalls.list.mockResolvedValue({ data: [asStripe()] });
      await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });
      expect(await tenant()).toMatchObject({ subscription_quantity: 1, subscription_paid_quantity: 2 });
    });

    it.each([
      ['the plan changes', () => ({ ...asStripe(), items: movementItem() })],
      ['the subscription is unpaid', () => ({ ...asStripe(), status: 'unpaid' })],
    ])('is not kept when %s', async (_case, subscription) => {
      await subscribe(2, 3);
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      expect((await tenant()).subscription_paid_quantity).toBe(2);
      await send('customer.subscription.updated', subscription());
      expect(await tenant()).toMatchObject({ subscription_paid_quantity: null, subscription_paid_until: null });
    });

    it('is not kept when the subscription ends', async () => {
      await subscribe(2, 3);
      await setSubscribers(IN_FIRST_BRACKET);
      await dailyCheck();
      await send('customer.subscription.deleted', { id: subscriptionId, customer: customerId });
      expect(await tenant()).toMatchObject({ subscription_paid_quantity: null, subscription_paid_until: null });
    });

    const movementItem = () => ({
      data: [{ id: 'si_1', price: { id: 'price_size_movement' }, quantity: 1, current_period_end: null }],
    });
  });
});
