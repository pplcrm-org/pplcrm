import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock env BEFORE importing controller to disable mock mode in controller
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

// Spy on Stripe constructor and webhooks constructEvent. `vi.mock` factories are hoisted above
// module-level const declarations, so the mock fns themselves must go through `vi.hoisted` —
// referencing a plain outer `const` here throws "Cannot access before initialization".
const {
  stripeSubscriptionsRetrieve,
  stripeSubscriptionsUpdate,
  stripeSubscriptionsList,
  stripeCheckoutSessionsCreate,
  stripeCustomersCreate,
  stripePortalSessionsCreate,
  subscribers,
} = vi.hoisted(() => ({
  stripeSubscriptionsRetrieve: vi.fn(),
  stripeSubscriptionsUpdate: vi.fn(),
  stripeSubscriptionsList: vi.fn(),
  stripeCheckoutSessionsCreate: vi.fn(),
  stripeCustomersCreate: vi.fn(),
  stripePortalSessionsCreate: vi.fn(),
  /** Set to pretend the workspace has this many; null counts the real people. */
  subscribers: { count: null as number | null },
}));
vi.mock('./subscriber-count', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./subscriber-count')>();
  return {
    countEmailableSubscribers: (...args: Parameters<typeof actual.countEmailableSubscribers>) =>
      subscribers.count === null ? actual.countEmailableSubscribers(...args) : Promise.resolve(subscribers.count),
  };
});
vi.mock('stripe', () => ({
  default: class MockStripe {
    webhooks = {
      constructEvent: (payload: string) => JSON.parse(payload),
    };
    subscriptions = {
      retrieve: stripeSubscriptionsRetrieve,
      update: stripeSubscriptionsUpdate,
      list: stripeSubscriptionsList,
    };
    checkout = {
      sessions: {
        create: stripeCheckoutSessionsCreate,
      },
    };
    customers = {
      create: stripeCustomersCreate,
    };
    billingPortal = {
      sessions: {
        create: stripePortalSessionsCreate,
      },
    };
  },
}));

import { BillingController } from './controller';
import { BaseRepository } from '../../lib/base.repo';
import { WebhookEventWorker } from '../../lib/jobs/webhook-worker';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { syncSubscriptionQuantity } from './subscription-sync';

describe('Billing Webhook Async Processing Integration', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let _worker: WebhookEventWorker;

  // webhook_events is a single shared queue and spec files run in parallel (the Connect worker
  // spec uses it too), so every query/cleanup here is scoped to THIS spec's event ids — never a
  // blanket deleteFrom or an unfiltered count.
  const EVENT_IDS = ['evt_test_123', 'evt_test_dup'];

  beforeEach(async () => {
    controller = new BillingController();
    _worker = new WebhookEventWorker();
    vi.restoreAllMocks();
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsUpdate.mockReset();

    await db.deleteFrom('webhook_events').where('stripe_event_id', 'in', EVENT_IDS).execute();
  });

  afterEach(async () => {
    await db.deleteFrom('webhook_events').where('stripe_event_id', 'in', EVENT_IDS).execute();
  });

  it('should immediately persist Stripe event payload to webhook_events as pending', async () => {
    const mockEvent = {
      id: 'evt_test_123',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_session',
          customer: 'cus_123',
          subscription: 'sub_123',
        },
      },
    };

    const payloadStr = JSON.stringify(mockEvent);

    // Call handleWebhook (simulating Stripe HTTP Post)
    await controller.handleWebhook(payloadStr, 'sig_header');

    // Verify it is saved in the database
    const events = await db
      .selectFrom('webhook_events')
      .selectAll()
      .where('stripe_event_id', '=', 'evt_test_123')
      .execute();
    expect(events.length).toBe(1);
    expect(events[0].stripe_event_id).toBe('evt_test_123');
    expect(events[0].type).toBe('checkout.session.completed');
    expect(events[0].status).toBe('pending');
    expect(events[0].attempts).toBe(0);
  });

  it('should ignore duplicate webhook event inserts on conflict and not crash', async () => {
    const mockEvent = {
      id: 'evt_test_dup',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_session',
        },
      },
    };

    const payloadStr = JSON.stringify(mockEvent);

    // Call handleWebhook twice with the same event id
    await controller.handleWebhook(payloadStr, 'sig_header');
    await controller.handleWebhook(payloadStr, 'sig_header');

    // Only one row should be present
    const events = await db
      .selectFrom('webhook_events')
      .selectAll()
      .where('stripe_event_id', '=', 'evt_test_dup')
      .execute();
    expect(events.length).toBe(1);
    expect(events[0].stripe_event_id).toBe('evt_test_dup');
  });
});

/** Seeds a minimal billable tenant row (no admin user — the invoice.paid/subscription-changed
 * email paths no-op without one, keeping these tests focused on the quantity persistence). */
async function seedBillingTenant(
  db: any,
  overrides: Record<string, unknown> = {},
): Promise<{ tenantId: string; customerId: string }> {
  const tenantId = String(Math.floor(Math.random() * 100000000) + 1000000);
  const customerId = `cus_${tenantId}`;
  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Test Tenant Webhook Quantity',
      subscription_plan: 'grassroots',
      subscription_status: 'active',
      subscription_quantity: 1,
      stripe_customer_id: customerId,
      stripe_subscription_id: `sub_${tenantId}`,
      ...overrides,
    })
    .execute();
  return { tenantId, customerId };
}

async function cleanBillingTenant(db: any, tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('BillingController.processWebhookEvent — subscription_quantity persistence', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let tenantId: string;
  let customerId: string;

  beforeEach(async () => {
    controller = new BillingController();
    vi.restoreAllMocks();
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsUpdate.mockReset();
  });

  afterEach(async () => {
    await cleanBillingTenant(db, tenantId);
  });

  it('persists the Stripe item quantity on customer.subscription.updated', async () => {
    ({ tenantId, customerId } = await seedBillingTenant(db));

    await controller.processWebhookEvent({
      id: 'evt_sub_updated',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: `sub_${tenantId}`,
          customer: customerId,
          status: 'active',
          items: { data: [{ price: { id: 'price_unknown' }, quantity: 4, current_period_end: null }] },
        },
      },
    } as any);

    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_quantity).toBe(4);
    // Unknown price id → interval falls back to the stored value ('month' seed default).
    expect(tenant.subscription_interval).toBe('month');
  });

  it('persists the annual interval when the Stripe price is an annual price id', async () => {
    ({ tenantId, customerId } = await seedBillingTenant(db));

    await controller.processWebhookEvent({
      id: 'evt_sub_updated_annual',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: `sub_${tenantId}`,
          customer: customerId,
          status: 'active',
          items: { data: [{ price: { id: 'price_test_grassroots_annual' }, quantity: 2, current_period_end: null }] },
        },
      },
    } as any);

    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_plan).toBe('grassroots');
    expect(tenant.subscription_quantity).toBe(2);
    expect(tenant.subscription_interval).toBe('year');
  });

  it('resets subscription_quantity to 1 and the interval to month on customer.subscription.deleted', async () => {
    ({ tenantId, customerId } = await seedBillingTenant(db, {
      subscription_quantity: 7,
      subscription_interval: 'year',
    }));

    await controller.processWebhookEvent({
      id: 'evt_sub_deleted',
      type: 'customer.subscription.deleted',
      data: { object: { id: `sub_${tenantId}`, customer: customerId } },
    } as any);

    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_quantity).toBe(1);
    expect(tenant.subscription_plan).toBe('free');
    expect(tenant.subscription_interval).toBe('month');
  });

  it('keeps the paid quantity on invoice.paid when the emailable count has dropped', async () => {
    // M1:FIN-01. Nobody is seeded, so the list needs bracket 1. The invoice just paid was for bracket
    // 5: lowering the size here came after the charge and took away what it paid for. The daily usage
    // check lowers the size shortly before the next renewal instead (renewal-size.spec.ts).
    ({ tenantId, customerId } = await seedBillingTenant(db, { subscription_quantity: 5 }));
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: { data: [{ id: 'si_1', quantity: 5, price: { id: 'price_test_grassroots' } }] },
    });

    await controller.processWebhookEvent({
      id: 'evt_invoice_paid',
      type: 'invoice.paid',
      data: {
        object: {
          customer: customerId,
          amount_paid: 4900,
          hosted_invoice_url: 'https://stripe.example.com/invoice',
          lines: { data: [] },
        },
      },
    } as any);

    expect(stripeSubscriptionsUpdate).not.toHaveBeenCalled();
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_quantity).toBe(5);
  });

  it('does not sync on invoice.paid when the billed quantity is already at (or below) the current bracket', async () => {
    ({ tenantId, customerId } = await seedBillingTenant(db, { subscription_quantity: 1 }));

    await controller.processWebhookEvent({
      id: 'evt_invoice_paid_noop',
      type: 'invoice.paid',
      data: {
        object: {
          customer: customerId,
          amount_paid: 2900,
          hosted_invoice_url: 'https://stripe.example.com/invoice',
          lines: { data: [] },
        },
      },
    } as any);

    expect(stripeSubscriptionsUpdate).not.toHaveBeenCalled();
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_quantity).toBe(1);
  });
});

describe('BillingController.syncSubscriptionFromStripe — webhook-independent reconciliation', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let tenantId: string;

  beforeEach(() => {
    controller = new BillingController();
    stripeSubscriptionsList.mockReset();
  });

  afterEach(async () => {
    await cleanBillingTenant(db, tenantId);
  });

  it('mirrors the live subscription (plan, quantity, interval, period end) onto the tenant', async () => {
    ({ tenantId } = await seedBillingTenant(db));
    const periodEnd = 1799999999; // seconds
    stripeSubscriptionsList.mockResolvedValue({
      data: [
        {
          id: 'sub_live_movement',
          status: 'active',
          items: {
            data: [{ price: { id: 'price_test_movement' }, quantity: 3, current_period_end: periodEnd }],
          },
        },
      ],
    });

    const res = await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

    expect(res).toEqual({ synced: true, plan: 'movement' });
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_plan).toBe('movement');
    expect(tenant.subscription_status).toBe('active');
    expect(tenant.subscription_quantity).toBe(3);
    expect(tenant.subscription_interval).toBe('month');
    expect(tenant.stripe_subscription_id).toBe('sub_live_movement');
    expect(new Date(tenant.subscription_ends_at).getTime()).toBe(periodEnd * 1000);
  });

  it('keeps the stored plan when the live price id matches no configured price, but still syncs status/quantity', async () => {
    ({ tenantId } = await seedBillingTenant(db, { subscription_quantity: 1 }));
    stripeSubscriptionsList.mockResolvedValue({
      data: [
        {
          id: 'sub_live_unknown_price',
          status: 'past_due',
          items: { data: [{ price: { id: 'price_from_another_mode' }, quantity: 2, current_period_end: null }] },
        },
      ],
    });

    const res = await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

    expect(res).toEqual({ synced: true, plan: 'grassroots' });
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_plan).toBe('grassroots');
    expect(tenant.subscription_status).toBe('past_due');
    expect(tenant.subscription_quantity).toBe(2);
  });

  it('downgrades to free when the customer has no live subscription but one was stored', async () => {
    ({ tenantId } = await seedBillingTenant(db, { subscription_quantity: 4, subscription_interval: 'year' }));
    stripeSubscriptionsList.mockResolvedValue({ data: [{ id: 'sub_old', status: 'canceled', items: { data: [] } }] });

    const res = await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

    expect(res).toEqual({ synced: true, plan: 'free' });
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_plan).toBe('free');
    expect(tenant.subscription_status).toBe('canceled');
    expect(tenant.subscription_quantity).toBe(1);
    expect(tenant.subscription_interval).toBe('month');
  });

  it('does not touch a tenant that has a Stripe customer but never subscribed', async () => {
    ({ tenantId } = await seedBillingTenant(db, {
      subscription_plan: 'free',
      subscription_status: 'inactive',
      stripe_subscription_id: null,
    }));
    stripeSubscriptionsList.mockResolvedValue({ data: [] });

    const res = await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

    expect(res).toEqual({ synced: false, plan: 'free' });
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_status).toBe('inactive');
  });
});

describe('syncSubscriptionQuantity (live mode) — idempotency + proration_behavior', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsUpdate.mockReset();
    ({ tenantId } = await seedBillingTenant(db));
  });

  afterEach(async () => {
    await cleanBillingTenant(db, tenantId);
  });

  it('is a no-op (does not call subscriptions.update) when the live quantity already matches', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: { data: [{ id: 'si_1', quantity: 3, price: { id: 'price_test_grassroots' } }] },
    });

    await syncSubscriptionQuantity(tenantId, 3);

    expect(stripeSubscriptionsUpdate).not.toHaveBeenCalled();
  });

  // money2-4: callers tell the workspace it was charged only when this is true.
  it('reports whether the subscription is now at the requested quantity', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: { data: [{ id: 'si_1', quantity: 3, price: { id: 'price_test_grassroots' } }] },
    });
    expect(await syncSubscriptionQuantity(tenantId, 3)).toBe(true);
    expect(await syncSubscriptionQuantity(tenantId, 6)).toBe(true);

    stripeSubscriptionsRetrieve.mockResolvedValue({ items: { data: [] } });
    expect(await syncSubscriptionQuantity(tenantId, 7)).toBe(false);

    await db.updateTable('tenants').set({ stripe_subscription_id: null }).where('id', '=', tenantId).execute();
    expect(await syncSubscriptionQuantity(tenantId, 7)).toBe(false);
    expect(stripeSubscriptionsUpdate).toHaveBeenCalledTimes(1);
  });

  it('calls subscriptions.update when the quantity differs, and writes the column optimistically', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: { data: [{ id: 'si_1', quantity: 2, price: { id: 'price_test_grassroots' } }] },
    });

    await syncSubscriptionQuantity(tenantId, 6);

    expect(stripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_' + tenantId, {
      items: [{ id: 'si_1', quantity: 6 }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
    });
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_quantity).toBe(6);
  });

  // Q3: the larger size is the larger email allowance, so it is stored only when it was paid for.
  it('keeps the stored size and reports false when the payment for a larger size fails', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: { data: [{ id: 'si_1', quantity: 2, price: { id: 'price_test_grassroots' } }] },
    });
    stripeSubscriptionsUpdate.mockRejectedValue(
      Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError', statusCode: 402 }),
    );
    const before = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();

    expect(await syncSubscriptionQuantity(tenantId, 6)).toBe(false);

    const after = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(after.subscription_quantity).toBe(before.subscription_quantity);
  });

  it('calling it twice in a row with the same target quantity only updates Stripe once (idempotent)', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValueOnce({
      items: { data: [{ id: 'si_1', quantity: 1, price: { id: 'price_test_grassroots' } }] },
    });
    await syncSubscriptionQuantity(tenantId, 8);
    expect(stripeSubscriptionsUpdate).toHaveBeenCalledTimes(1);

    // Second call: the "live" retrieve now reflects the already-applied quantity.
    stripeSubscriptionsRetrieve.mockResolvedValueOnce({
      items: { data: [{ id: 'si_1', quantity: 8, price: { id: 'price_test_grassroots' } }] },
    });
    await syncSubscriptionQuantity(tenantId, 8);
    expect(stripeSubscriptionsUpdate).toHaveBeenCalledTimes(1);
  });

  it('invoices a quantity INCREASE on an annual subscription immediately (proration always_invoice)', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: {
        data: [{ id: 'si_1', quantity: 2, price: { id: 'price_test_grassroots', recurring: { interval: 'year' } } }],
      },
    });

    await syncSubscriptionQuantity(tenantId, 6);

    expect(stripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_' + tenantId, {
      items: [{ id: 'si_1', quantity: 6 }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
    });
  });

  it('keeps proration "none" for a quantity DECREASE on an annual subscription', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: {
        data: [{ id: 'si_1', quantity: 6, price: { id: 'price_test_grassroots', recurring: { interval: 'year' } } }],
      },
    });

    await syncSubscriptionQuantity(tenantId, 2);

    expect(stripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_' + tenantId, {
      items: [{ id: 'si_1', quantity: 2 }],
      proration_behavior: 'none',
    });
  });

  it('invoices a quantity INCREASE on a monthly subscription immediately too (proration always_invoice)', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      items: {
        data: [{ id: 'si_1', quantity: 2, price: { id: 'price_test_grassroots', recurring: { interval: 'month' } } }],
      },
    });

    await syncSubscriptionQuantity(tenantId, 6);

    expect(stripeSubscriptionsUpdate).toHaveBeenCalledWith('sub_' + tenantId, {
      items: [{ id: 'si_1', quantity: 6 }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
    });
  });
});

describe('BillingController.createCheckoutSession — Stripe Tax parameters', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let tenantId: string;
  let customerId: string;

  beforeEach(async () => {
    controller = new BillingController();
    vi.restoreAllMocks();
    stripeCheckoutSessionsCreate.mockReset();
    stripeCustomersCreate.mockReset();
    // Checkout is the first-time-subscriber path: it refuses while a subscription is live, so
    // these tests seed a tenant with a Stripe customer but no subscription.
    ({ tenantId, customerId } = await seedBillingTenant(db, {
      subscription_plan: 'free',
      subscription_status: null,
      stripe_subscription_id: null,
    }));
  });

  afterEach(async () => {
    await cleanBillingTenant(db, tenantId);
  });

  it('refuses to create a Checkout session while a subscription is live (double-billing guard)', async () => {
    await db
      .updateTable('tenants')
      .set({ subscription_plan: 'grassroots', subscription_status: 'active', stripe_subscription_id: 'sub_live_1' })
      .where('id', '=', tenantId)
      .execute();

    await expect(
      controller.createCheckoutSession({ tenant_id: tenantId, user_id: tenantId }, 'movement'),
    ).rejects.toThrow(/already has an active subscription/);
    expect(stripeCheckoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('creates the Checkout session with automatic tax, address collection, and tax ID collection', async () => {
    stripeCheckoutSessionsCreate.mockResolvedValue({ url: 'https://checkout.stripe.example/session' });

    const result = await controller.createCheckoutSession({ tenant_id: tenantId, user_id: tenantId }, 'grassroots');

    expect(result.url).toBe('https://checkout.stripe.example/session');
    // Tenant already has a Stripe customer, so no new Customer is created.
    expect(stripeCustomersCreate).not.toHaveBeenCalled();
    expect(stripeCheckoutSessionsCreate).toHaveBeenCalledTimes(1);
    expect(stripeCheckoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: customerId,
        mode: 'subscription',
        line_items: [{ price: 'price_test_grassroots', quantity: 1 }],
        automatic_tax: { enabled: true },
        billing_address_collection: 'required',
        customer_update: { address: 'auto', name: 'auto' },
        tax_id_collection: { enabled: true },
      }),
    );
  });

  it('uses the annual price id when checkout is created with the year interval', async () => {
    stripeCheckoutSessionsCreate.mockResolvedValue({ url: 'https://checkout.stripe.example/session' });

    await controller.createCheckoutSession({ tenant_id: tenantId, user_id: tenantId }, 'movement', 'year');

    expect(stripeCheckoutSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [{ price: 'price_test_movement_annual', quantity: 1 }],
      }),
    );
  });
});

describe('BillingController.switchPlan — in-place subscription change', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let tenantId: string;

  beforeEach(async () => {
    controller = new BillingController();
    vi.restoreAllMocks();
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsUpdate.mockReset();
    stripeCheckoutSessionsCreate.mockReset();
    // Grassroots monthly, live subscription — the switch candidate.
    ({ tenantId } = await seedBillingTenant(db, { subscription_interval: 'month' }));
  });

  afterEach(async () => {
    await cleanBillingTenant(db, tenantId);
  });

  it('updates the existing subscription in place — never a second Checkout', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      id: `sub_${tenantId}`,
      items: { data: [{ id: 'si_switch', price: { id: 'price_test_grassroots' }, current_period_end: 1_900_000_000 }] },
    });
    stripeSubscriptionsUpdate.mockResolvedValue({
      id: `sub_${tenantId}`,
      status: 'active',
      items: { data: [{ id: 'si_switch', price: { id: 'price_test_grassroots' }, current_period_end: 1_900_000_000 }] },
    });

    const result = await controller.switchPlan({ tenant_id: tenantId, user_id: tenantId }, 'movement');

    expect(result.plan).toBe('movement');
    expect(stripeCheckoutSessionsCreate).not.toHaveBeenCalled();
    expect(stripeSubscriptionsUpdate).toHaveBeenCalledWith(`sub_${tenantId}`, {
      items: [{ id: 'si_switch', price: 'price_test_movement', quantity: 1 }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
      cancel_at_period_end: false,
    });

    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_plan).toBe('movement');
    expect(tenant.subscription_quantity).toBe(1);
    expect(tenant.subscription_interval).toBe('month');
  });

  it('switches the billing interval of the same plan using the annual price id', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      id: `sub_${tenantId}`,
      items: { data: [{ id: 'si_switch', price: { id: 'price_test_grassroots' }, current_period_end: 1_900_000_000 }] },
    });
    stripeSubscriptionsUpdate.mockResolvedValue({
      id: `sub_${tenantId}`,
      status: 'active',
      items: { data: [{ id: 'si_switch', price: { id: 'price_test_grassroots' }, current_period_end: 1_900_000_000 }] },
    });

    await controller.switchPlan({ tenant_id: tenantId, user_id: tenantId }, 'grassroots', 'year');

    expect(stripeSubscriptionsUpdate).toHaveBeenCalledWith(
      `sub_${tenantId}`,
      expect.objectContaining({
        items: [{ id: 'si_switch', price: 'price_test_grassroots_annual', quantity: 1 }],
      }),
    );

    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_interval).toBe('year');
  });

  // Q3: with `error_if_incomplete` Stripe refuses the change when it cannot take the payment.
  it('stores nothing and says why when the card is declined', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      id: `sub_${tenantId}`,
      items: { data: [{ id: 'si_switch', price: { id: 'price_test_grassroots' }, current_period_end: 1_900_000_000 }] },
    });
    stripeSubscriptionsUpdate.mockRejectedValue(
      Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError', statusCode: 402 }),
    );
    const before = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    const mail = vi.spyOn(TransactionalEmailService.prototype, 'enqueueMail');

    await expect(controller.switchPlan({ tenant_id: tenantId, user_id: tenantId }, 'movement')).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('Your card was declined, so the plan was not changed'),
    });

    const after = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(after).toEqual(before);
    expect(mail).not.toHaveBeenCalled();
  });

  it('passes on a Stripe failure that is not about the payment', async () => {
    stripeSubscriptionsRetrieve.mockResolvedValue({
      id: `sub_${tenantId}`,
      items: { data: [{ id: 'si_switch', price: { id: 'price_test_grassroots' }, current_period_end: 1_900_000_000 }] },
    });
    stripeSubscriptionsUpdate.mockRejectedValue(Object.assign(new Error('Stripe is down'), { statusCode: 503 }));
    await expect(controller.switchPlan({ tenant_id: tenantId, user_id: tenantId }, 'movement')).rejects.toThrow(
      'Stripe is down',
    );
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant.subscription_plan).toBe('grassroots');
  });

  it('refuses without a live subscription', async () => {
    await db
      .updateTable('tenants')
      .set({ subscription_status: 'canceled', stripe_subscription_id: null })
      .where('id', '=', tenantId)
      .execute();

    await expect(controller.switchPlan({ tenant_id: tenantId, user_id: tenantId }, 'movement')).rejects.toThrow(
      /no active subscription/,
    );
    expect(stripeSubscriptionsUpdate).not.toHaveBeenCalled();
  });

  it('refuses a switch to the plan and interval already subscribed', async () => {
    await expect(
      controller.switchPlan({ tenant_id: tenantId, user_id: tenantId }, 'grassroots', 'month'),
    ).rejects.toThrow(/already on this plan/);
    expect(stripeSubscriptionsUpdate).not.toHaveBeenCalled();
  });

  it('sends one welcome email, keeps the synced inbox, and stays silent when Stripe reports the same change', async () => {
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);
    const ownerId = String(Math.floor(Math.random() * 100000000) + 1000000);
    await db
      .insertInto('authusers')
      .values({
        id: ownerId,
        tenant_id: tenantId,
        email: `switch-${ownerId}@example.com`,
        password: 'x',
        role: 'owner',
      })
      .execute();
    await db
      .updateTable('tenants')
      .set({ inbox_purge_scheduled_at: new Date('2099-01-01T00:00:00Z') })
      .where('id', '=', tenantId)
      .execute();
    const item = {
      id: 'si_switch',
      price: { id: 'price_test_movement' },
      quantity: 1,
      current_period_end: 1_900_000_000,
    };
    const live = {
      id: `sub_${tenantId}`,
      customer: `cus_${tenantId}`,
      status: 'active',
      items: { data: [item] },
    };
    stripeSubscriptionsRetrieve.mockResolvedValue(live);
    stripeSubscriptionsUpdate.mockResolvedValue(live);

    try {
      await controller.switchPlan({ tenant_id: tenantId, user_id: ownerId }, 'movement');
      await controller.processWebhookEvent({
        id: `evt_switch_${tenantId}`,
        type: 'customer.subscription.updated',
        created: 1_800_000_000,
        data: { object: live },
      } as never);

      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(sendMail.mock.calls[0]?.[0]).toMatchObject({
        to: `switch-${ownerId}@example.com`,
        subject: expect.stringContaining('Movement plan'),
      });
      const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
      expect(tenant.inbox_purge_scheduled_at).toBeNull();
    } finally {
      await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    }
  });
});

describe('BillingController.processWebhookEvent — receipt email tax line', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let tenantId: string;
  let customerId: string;
  let adminId: string;

  beforeEach(async () => {
    controller = new BillingController();
    vi.restoreAllMocks();
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsUpdate.mockReset();
    ({ tenantId, customerId } = await seedBillingTenant(db));
    adminId = String(Math.floor(Math.random() * 100000000) + 1000000);
    await db
      .insertInto('authusers')
      .values({
        id: adminId,
        tenant_id: tenantId,
        email: `billing-admin-${adminId}@example.com`,
        password: 'password',
        first_name: 'Billing',
        last_name: 'Admin',
        verified: true,
        createdby_id: adminId,
        updatedby_id: adminId,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: adminId }).where('id', '=', tenantId).execute();
  });

  afterEach(async () => {
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('id', '=', adminId).execute();
    await cleanBillingTenant(db, tenantId);
  });

  function invoicePaidEvent(overrides: Record<string, unknown> = {}): any {
    return {
      id: `evt_invoice_paid_${Math.random().toString(36).substring(7)}`,
      type: 'invoice.paid',
      data: {
        object: {
          customer: customerId,
          amount_paid: 5150,
          hosted_invoice_url: 'https://stripe.example.com/invoice',
          lines: { data: [{ description: 'Grassroots plan', amount: 4900, quantity: 1 }] },
          ...overrides,
        },
      },
    };
  }

  it('includes a tax line when the invoice carries a non-zero total_taxes amount', async () => {
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as any);

    await controller.processWebhookEvent(invoicePaidEvent({ total_taxes: [{ amount: 250 }] }));

    expect(sendMail).toHaveBeenCalledTimes(1);
    const msg = sendMail.mock.calls[0][0] as { text: string; html: string };
    expect(msg.text).toContain('Tax: $2.50');
    expect(String(msg.html)).toContain('$2.50');
    expect(msg.text).toContain('Total paid: $51.50');
  });

  it('omits the tax line when the invoice has no tax', async () => {
    const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as any);

    await controller.processWebhookEvent(invoicePaidEvent({ total_taxes: null }));

    expect(sendMail).toHaveBeenCalledTimes(1);
    const msg = sendMail.mock.calls[0][0] as { text: string; html: string };
    expect(msg.text).not.toContain('Tax:');
    expect(String(msg.html)).not.toContain('Tax');
  });
});

/**
 * Free is not purchasable, so it never arrives from Stripe. Without an explicit path a tenant
 * sits at subscription_status = NULL forever, which is what strands them in demo mode.
 */
/**
 * `getDowngradeImpact` is the only thing standing between a downgrade and a campaign discovering,
 * days later, that its website form quietly stopped collecting names. If it under-reports, the
 * billing page shows no warning and the cut-off happens silently — which is precisely the outcome
 * the warning exists to prevent. So the counts are worth pinning.
 */
describe('BillingController.getDowngradeImpact', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let tenantId: string;
  let campaignId: string;
  let userId: string;

  beforeEach(async () => {
    controller = new BillingController();
    ({ tenantId } = await seedBillingTenant(db));
    userId = String(Math.floor(Math.random() * 100000000) + 1000000);
    campaignId = String(Math.floor(Math.random() * 100000000) + 1000000);
    await db
      .insertInto('authusers')
      .values({ id: userId, tenant_id: tenantId, email: `impact-${userId}@example.com`, password: 'x' })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, createdby_id: userId, name: 'Impact spec' })
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('boundary_sets').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('workflows').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('events').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('volunteer_events').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('web_forms').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('workspace_api_keys').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await cleanBillingTenant(db, tenantId);
  });

  async function addForm(name: string, status: 'draft' | 'published' | 'archived'): Promise<void> {
    await db
      .insertInto('web_forms')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name,
        slug: `${name}-${Math.floor(Math.random() * 1e6)}`,
        status,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }

  const by = () => ({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId });
  const times = (ended: boolean) =>
    ended
      ? { start_time: '2020-06-10T18:00:00Z', end_time: '2020-06-10T20:00:00Z' }
      : { start_time: '2099-06-10T18:00:00Z', end_time: '2099-06-10T20:00:00Z' };

  async function addEvent(name: string, { is_published = true, ended = false } = {}): Promise<void> {
    await db
      .insertInto('events')
      .values({ ...by(), ...times(ended), campaign_id: campaignId, name, slug: name, is_published })
      .execute();
  }

  async function addShift(name: string, ended = false): Promise<void> {
    await db
      .insertInto('volunteer_events')
      .values({ ...by(), ...times(ended), name, slug: name })
      .execute();
  }

  async function addWorkflow(name: string, status: 'draft' | 'active' | 'paused'): Promise<void> {
    await db
      .insertInto('workflows')
      .values({ tenant_id: tenantId, name, trigger_type: 'manual', status, createdby_id: userId, updatedby_id: userId })
      .execute();
  }

  async function addMap(source: 'drawn' | 'upload' | 'import'): Promise<void> {
    await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: `${source}-map`,
        label: source,
        jurisdiction: 'other',
        role: 'seat_area',
        source,
        createdby_id: userId,
      })
      .execute();
  }

  it('reports nothing to lose for a workspace using none of the gated features', async () => {
    // A zero result is what suppresses the warning dialog entirely, so it has to be reachable —
    // otherwise every card update nags.
    expect(await controller.getDowngradeImpact({ tenant_id: tenantId })).toEqual({
      activeAutomations: 0,
      apiKeys: 0,
      boundaryMaps: 0,
      openEvents: 0,
      openShifts: 0,
      publishedForms: 0,
    });
  });

  it('counts only PUBLISHED forms — a draft or archived form has no traffic to lose', async () => {
    await addForm('live-one', 'published');
    await addForm('live-two', 'published');
    await addForm('not-live', 'draft');
    await addForm('retired', 'archived');

    const impact = await controller.getDowngradeImpact({ tenant_id: tenantId });
    expect(impact.publishedForms).toBe(2);
  });

  it('counts published events and shifts that have not ended, since their public pages close', async () => {
    await addEvent('coming', { is_published: true });
    await addEvent('not-live', { is_published: false });
    await addEvent('over', { is_published: true, ended: true });
    await addShift('coming');
    await addShift('over', true);

    expect(await controller.getDowngradeImpact({ tenant_id: tenantId })).toMatchObject({
      openEvents: 1,
      openShifts: 1,
    });
  });

  it('counts the maps with outlines, and not the area names that a CSV file brought', async () => {
    for (const source of ['drawn', 'upload', 'import'] as const) await addMap(source);
    expect((await controller.getDowngradeImpact({ tenant_id: tenantId })).boundaryMaps).toBe(2);
  });

  it('counts only ACTIVE automations — a paused or draft one is already not sending', async () => {
    await addWorkflow('running', 'active');
    await addWorkflow('halted', 'paused');
    await addWorkflow('unfinished', 'draft');

    const impact = await controller.getDowngradeImpact({ tenant_id: tenantId });
    expect(impact.activeAutomations).toBe(1);
  });

  it('counts every live API key, since all of them stop resolving at once', async () => {
    for (const slot of [1, 2]) {
      await db
        .insertInto('workspace_api_keys')
        .values({ tenant_id: tenantId, slot, key_hash: `hash-${tenantId}-${slot}`, key_preview: `ws_p${slot}` })
        .execute();
    }

    const impact = await controller.getDowngradeImpact({ tenant_id: tenantId });
    expect(impact.apiKeys).toBe(2);
  });

  it('never counts another tenant rows', async () => {
    const { tenantId: otherId } = await seedBillingTenant(db);
    const otherUser = String(Math.floor(Math.random() * 100000000) + 1000000);
    const otherCampaign = String(Math.floor(Math.random() * 100000000) + 1000000);
    try {
      await db
        .insertInto('authusers')
        .values({ id: otherUser, tenant_id: otherId, email: `other-${otherUser}@example.com`, password: 'x' })
        .execute();
      await db
        .insertInto('campaigns')
        .values({
          id: otherCampaign,
          tenant_id: otherId,
          admin_id: otherUser,
          createdby_id: otherUser,
          name: 'Other',
        })
        .execute();
      await db
        .insertInto('web_forms')
        .values({
          tenant_id: otherId,
          campaign_id: otherCampaign,
          name: 'theirs',
          slug: `theirs-${otherId}`,
          status: 'published',
          createdby_id: otherUser,
          updatedby_id: otherUser,
        })
        .execute();

      // Inflating the warning with someone else's forms would scare a tenant out of a downgrade
      // they are entitled to make.
      expect((await controller.getDowngradeImpact({ tenant_id: tenantId })).publishedForms).toBe(0);
    } finally {
      await db.deleteFrom('web_forms').where('tenant_id', '=', otherId).execute();
      await db.deleteFrom('campaigns').where('tenant_id', '=', otherId).execute();
      await db.deleteFrom('authusers').where('tenant_id', '=', otherId).execute();
      await cleanBillingTenant(db, otherId);
    }
  });

  describe('the email sent when the paid plan ends', () => {
    const end = async (): Promise<string> => {
      const sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);
      await controller.processWebhookEvent({
        id: `evt_end_${tenantId}`,
        type: 'customer.subscription.deleted',
        created: 1_800_000_000,
        data: {
          object: { id: `sub_${tenantId}`, customer: `cus_${tenantId}`, status: 'canceled', items: { data: [] } },
        },
      } as never);
      expect(sendMail).toHaveBeenCalledTimes(1);
      const mail = sendMail.mock.calls[0]?.[0];
      expect(mail?.to).toBe(`impact-${userId}@example.com`);
      return String(mail?.text);
    };

    afterEach(() => {
      subscribers.count = null;
      vi.restoreAllMocks();
    });

    it('names everything that stopped and the day the synced mail is deleted', async () => {
      await addForm('live-one', 'published');
      await addForm('live-two', 'published');
      await addWorkflow('running', 'active');
      await addEvent('coming');
      await addShift('first');
      await addShift('second');
      await addMap('drawn');
      await db
        .insertInto('workspace_api_keys')
        .values({ tenant_id: tenantId, slot: 1, key_hash: `hash-${tenantId}`, key_preview: 'ws_p1' })
        .execute();
      await db
        .updateTable('tenants')
        .set({ inbox_purge_scheduled_at: new Date('2027-03-01T00:30:00Z') })
        .where('id', '=', tenantId)
        .execute();
      subscribers.count = 1001;

      const text = await end();

      expect(text).toContain('You have 1,001 email subscribers and the Free plan allows 1,000');
      expect(text).toContain('delete the email synced from your mailbox on March 1, 2027');
      expect(text).toContain('2 published forms stopped accepting responses.');
      expect(text).toContain('1 published event stopped taking registrations.');
      expect(text).toContain('2 upcoming volunteer shifts stopped taking sign-ups.');
      expect(text).toContain('1 API key stopped working');
      expect(text).toContain('1 automation stopped running.');
      expect(text).toContain('New addresses are not matched to your 1 boundary map.');
    });

    it('claims nothing stopped for a workspace that used none of it and fits the Free plan', async () => {
      subscribers.count = 1000;
      const text = await end();
      expect(text).toContain('Your paid plan has ended');
      expect(text).not.toMatch(/what changed|can't send|delete the email|stopped|boundary map/);
    });
  });
});

describe('BillingController.selectFreePlan', () => {
  const db = (BaseRepository as any)._db;
  let controller: BillingController;
  let tenantId: string;

  const tenantRow = () => db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();

  beforeEach(() => {
    controller = new BillingController();
  });

  afterEach(async () => {
    await cleanBillingTenant(db, tenantId);
  });

  it('records an active status on free for a tenant that never subscribed', async () => {
    ({ tenantId } = await seedBillingTenant(db, {
      subscription_plan: 'free',
      subscription_status: null,
      stripe_customer_id: null,
      stripe_subscription_id: null,
    }));

    const res = await controller.selectFreePlan({ tenant_id: tenantId });

    expect(res).toEqual({ success: true, plan: 'free' });
    const tenant = await tenantRow();
    expect(tenant.subscription_plan).toBe('free');
    // The exact value demo.exit gates on — the whole point of this path.
    expect(tenant.subscription_status).toBe('active');
    expect(tenant.subscription_ends_at).toBeNull();
    expect(tenant.subscription_quantity).toBe(1);
  });

  it('creates no Stripe customer, so a later sync cannot clobber the status', async () => {
    ({ tenantId } = await seedBillingTenant(db, {
      subscription_plan: 'free',
      subscription_status: null,
      stripe_customer_id: null,
      stripe_subscription_id: null,
    }));

    await controller.selectFreePlan({ tenant_id: tenantId });

    const tenant = await tenantRow();
    expect(tenant.stripe_customer_id).toBeNull();
    expect(tenant.stripe_subscription_id).toBeNull();
    // syncSubscriptionFromStripe returns early without a customer id, leaving free/active intact.
    await expect(controller.syncSubscriptionFromStripe({ tenant_id: tenantId })).resolves.toEqual({
      synced: false,
      plan: 'free',
    });
    expect((await tenantRow()).subscription_status).toBe('active');
  });

  it('refuses while a paid subscription is live — that downgrade belongs in the Stripe portal', async () => {
    ({ tenantId } = await seedBillingTenant(db)); // grassroots + active + sub id

    await expect(controller.selectFreePlan({ tenant_id: tenantId })).rejects.toThrow(/Cancel it under Manage/i);

    const tenant = await tenantRow();
    expect(tenant.subscription_plan).toBe('grassroots');
    expect(tenant.subscription_status).toBe('active');
  });

  it('allows free after a paid subscription was canceled', async () => {
    ({ tenantId } = await seedBillingTenant(db, {
      subscription_plan: 'free',
      subscription_status: 'canceled',
      subscription_ends_at: new Date().toISOString(),
    }));

    await controller.selectFreePlan({ tenant_id: tenantId });

    const tenant = await tenantRow();
    expect(tenant.subscription_status).toBe('active');
    expect(tenant.subscription_ends_at).toBeNull();
  });

  it('is idempotent once free is already settled', async () => {
    ({ tenantId } = await seedBillingTenant(db, {
      subscription_plan: 'free',
      subscription_status: 'active',
      stripe_customer_id: null,
      stripe_subscription_id: null,
    }));

    await expect(controller.selectFreePlan({ tenant_id: tenantId })).resolves.toEqual({ success: true, plan: 'free' });
    expect((await tenantRow()).subscription_status).toBe('active');
  });
});

/** Grassroots ends at 100,000 subscribers and Movement at 200,000; each price step is one Stripe unit. */
describe('BillingController — the size a plan is bought at', () => {
  const db = (BaseRepository as any)._db;
  const controller = new BillingController();
  let tenantId: string;
  const auth = () => ({ tenant_id: tenantId, user_id: tenantId });
  const url = 'https://checkout.stripe.example/session';

  const seed = async (row: Record<string, unknown>): Promise<void> => {
    ({ tenantId } = await seedBillingTenant(db, row));
  };
  const NOT_SUBSCRIBED = { subscription_plan: 'free', subscription_status: null, stripe_subscription_id: null };

  beforeEach(() => {
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsUpdate.mockReset();
    stripeCheckoutSessionsCreate.mockReset().mockResolvedValue({ url });
    stripeCustomersCreate.mockReset();
  });

  afterEach(async () => {
    subscribers.count = null;
    await cleanBillingTenant(db, tenantId);
  });

  it.each([
    [1000, 1],
    [1001, 2],
    [100_000, 10],
  ])('a checkout for %d subscribers buys size %d', async (count, quantity) => {
    await seed(NOT_SUBSCRIBED);
    subscribers.count = count;
    await controller.createCheckoutSession(auth(), 'grassroots');
    expect(stripeCheckoutSessionsCreate.mock.calls[0]?.[0].line_items).toEqual([
      { price: 'price_test_grassroots', quantity },
    ]);
  });

  it('a list above the largest size cannot buy the plan, and Stripe is not asked', async () => {
    await seed(NOT_SUBSCRIBED);
    subscribers.count = 100_001;
    await expect(controller.createCheckoutSession(auth(), 'grassroots')).rejects.toThrow(/too large for this plan/);
    expect(stripeCheckoutSessionsCreate).not.toHaveBeenCalled();
  });

  it('a switch is billed for the real list, and refused when the list is too large for the new plan', async () => {
    await seed({ subscription_plan: 'movement', subscription_quantity: 1 });
    const live = {
      id: `sub_${tenantId}`,
      status: 'active',
      items: {
        data: [
          { id: 'si_size', price: { id: 'price_test_grassroots' }, quantity: 1, current_period_end: 1_900_000_000 },
        ],
      },
    };
    stripeSubscriptionsRetrieve.mockResolvedValue(live);
    stripeSubscriptionsUpdate.mockResolvedValue(live);

    subscribers.count = 100_001;
    await expect(controller.switchPlan(auth(), 'grassroots')).rejects.toThrow(/too large for this plan/);
    expect(stripeSubscriptionsUpdate).not.toHaveBeenCalled();

    subscribers.count = 100_000;
    await controller.switchPlan(auth(), 'grassroots');
    expect(stripeSubscriptionsUpdate).toHaveBeenLastCalledWith(
      `sub_${tenantId}`,
      expect.objectContaining({ items: [{ id: 'si_size', price: 'price_test_grassroots', quantity: 10 }] }),
    );
    const tenant = await db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirst();
    expect(tenant).toMatchObject({ subscription_plan: 'grassroots', subscription_quantity: 10 });
  });

  it('makes one Stripe customer for the workspace and uses it for every later checkout', async () => {
    await seed({ ...NOT_SUBSCRIBED, stripe_customer_id: null });
    stripeCustomersCreate.mockResolvedValue({ id: `cus_new_${tenantId}` });

    await controller.createCheckoutSession(auth(), 'grassroots');
    await controller.createCheckoutSession(auth(), 'movement');

    expect(stripeCustomersCreate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: 'Test Tenant Webhook Quantity', metadata: { tenantId } }),
    );
    // The webhook finds the workspace by this id.
    for (const [params] of stripeCheckoutSessionsCreate.mock.calls) {
      expect(params).toMatchObject({
        customer: `cus_new_${tenantId}`,
        metadata: { tenantId },
        subscription_data: { metadata: { tenantId } },
      });
    }
    expect(stripeCheckoutSessionsCreate).toHaveBeenCalledTimes(2);
  });
});

describe('BillingController.createPortalSession', () => {
  const db = (BaseRepository as any)._db;
  const controller = new BillingController();
  let tenantId: string;

  beforeEach(() => {
    stripePortalSessionsCreate.mockReset().mockResolvedValue({ url: 'https://billing.stripe.example/p' });
  });
  afterEach(async () => {
    await cleanBillingTenant(db, tenantId);
  });

  it('opens the portal of the workspace’s own customer and returns to the page that reads the live plan', async () => {
    let customerId: string;
    ({ tenantId, customerId } = await seedBillingTenant(db));

    expect(await controller.createPortalSession({ tenant_id: tenantId })).toEqual({
      url: 'https://billing.stripe.example/p',
    });
    expect(stripePortalSessionsCreate).toHaveBeenCalledExactlyOnceWith({
      customer: customerId,
      return_url: expect.stringMatching(/\/workspace\/billing\?portal_return=true$/),
    });
  });

  it('is refused for a workspace that never bought anything', async () => {
    ({ tenantId } = await seedBillingTenant(db, { stripe_customer_id: null, stripe_subscription_id: null }));
    await expect(controller.createPortalSession({ tenant_id: tenantId })).rejects.toThrow(/subscribe to a plan first/);
    expect(stripePortalSessionsCreate).not.toHaveBeenCalled();
  });
});
