/**
 * Regression for commit 00523648: `customer.subscription.updated` fires for far more than a plan
 * change (cancel-at-period-end, resume, seat-bracket quantity bumps). Every one of those used to
 * send a "Welcome to the <plan> plan" email and clear the limit-alert dedup flags. Only a real plan
 * change may do either.
 */
import { sql } from 'kysely';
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

const { stripeSubscriptionsRetrieve, stripeSubscriptionsUpdate } = vi.hoisted(() => ({
  stripeSubscriptionsRetrieve: vi.fn(),
  stripeSubscriptionsUpdate: vi.fn(),
}));
vi.mock('stripe', () => ({
  default: class MockStripe {
    webhooks = { constructEvent: (payload: string) => JSON.parse(payload) };
    subscriptions = {
      retrieve: stripeSubscriptionsRetrieve,
      update: stripeSubscriptionsUpdate,
      cancel: vi.fn(),
      list: vi.fn(),
    };
    checkout = { sessions: { create: vi.fn() } };
    customers = { create: vi.fn() };
  },
}));

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { BillingController } from './controller';

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const ALERT_KEY = 'billing.limit_alerts_sent';

describe('customer.subscription.updated only notifies on a real plan change', () => {
  const controller = new BillingController();
  let tenantId: string;
  let userId: string;
  let customerId: string;
  let subscriptionId: string;
  let sendMail: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsUpdate.mockReset();
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);

    tenantId = rand();
    userId = rand();
    customerId = `cus_notify_${tenantId}`;
    subscriptionId = `sub_notify_${tenantId}`;
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Subscription Notify Tenant',
        subscription_plan: 'grassroots',
        subscription_status: 'active',
        subscription_quantity: 3,
        subscription_interval: 'month',
        stripe_customer_id: customerId,
        stripe_subscription_id: subscriptionId,
      })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `owner-${userId}@example.com`,
        password: 'password',
        first_name: 'Owner',
        last_name: 'Person',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('settings')
      .values({
        tenant_id: tenantId,
        key: ALERT_KEY,
        value: JSON.stringify({ subscribers_80: true, emails_80: true }),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  function updatedEvent(priceId: string, quantity: number, extra: Record<string, unknown> = {}): any {
    return {
      id: `evt_notify_${tenantId}`,
      type: 'customer.subscription.updated',
      created: 1_700_000_000,
      data: {
        object: {
          id: subscriptionId,
          customer: customerId,
          status: 'active',
          items: { data: [{ id: 'si_1', price: { id: priceId }, quantity, current_period_end: null }] },
          ...extra,
        },
      },
    };
  }

  async function alertRow(): Promise<{ value: unknown } | undefined> {
    return db
      .selectFrom('settings')
      .select('value')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', ALERT_KEY)
      .executeTakeFirst();
  }

  it('same plan (cancel at period end / resume): no email, alert flags untouched', async () => {
    await controller.processWebhookEvent(updatedEvent('price_test_grassroots', 3, { cancel_at_period_end: true }));
    await controller.processWebhookEvent(updatedEvent('price_test_grassroots', 3, { cancel_at_period_end: false }));

    expect(sendMail).not.toHaveBeenCalled();
    expect(await alertRow()).toBeDefined();
  });

  it('same plan, seat-bracket quantity bump: no email, alert flags untouched, quantity still mirrored', async () => {
    await controller.processWebhookEvent(updatedEvent('price_test_grassroots', 5));

    expect(sendMail).not.toHaveBeenCalled();
    expect(await alertRow()).toBeDefined();
    const tenant = await db
      .selectFrom('tenants')
      .select('subscription_quantity')
      .where('id', '=', tenantId)
      .executeTakeFirst();
    expect(tenant.subscription_quantity).toBe(5);
  });

  it('different plan: exactly one welcome email and the alert flags are reset', async () => {
    await controller.processWebhookEvent(updatedEvent('price_test_movement', 3));

    expect(sendMail).toHaveBeenCalledTimes(1);
    const msg = sendMail.mock.calls[0][0] as { to: string; subject: string };
    expect(msg.to).toBe(`owner-${userId}@example.com`);
    expect(msg.subject).toBe("You're on the Movement plan");
    expect(sendMail.mock.calls[0][0].text).not.toContain('shared inbox is closed');
    expect(await alertRow()).toBeUndefined();

    // The event replayed now sees the new plan as "previous": no second email.
    await controller.processWebhookEvent(updatedEvent('price_test_movement', 3));
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  // The Stripe portal switches plans without a warning, so this email is where the owner learns of it.
  it('a move from Movement to Grassroots says when the synced mail will be deleted', async () => {
    const deletion = new Date('2027-01-29T12:00:00.000Z');
    await db
      .updateTable('tenants')
      .set({ subscription_plan: 'movement', inbox_purge_scheduled_at: deletion })
      .where('id', '=', tenantId)
      .execute();

    await controller.processWebhookEvent(updatedEvent('price_test_grassroots', 3));

    const msg = sendMail.mock.calls[0][0] as { subject: string; text: string };
    expect(msg.subject).toBe("You're on the Grassroots plan");
    expect(msg.text).toContain('The shared inbox is closed.');
    expect(msg.text).toContain('January 29, 2027');
  });

  it('a subscription change queues the addresses marked "Not geocoded" on Movement or with the add-on, once', async () => {
    await db
      .insertInto('households')
      .values({
        tenant_id: tenantId,
        street1: 'Main St',
        geocoding_status: 'skipped',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const lookups = (): Promise<unknown[]> =>
      db
        .selectFrom('background_jobs')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where(sql`payload->>'type'`, '=', 'geocode_household')
        .execute();

    await controller.processWebhookEvent(updatedEvent('price_test_grassroots', 5));
    expect(await lookups()).toHaveLength(0);
    // On Movement alone this job reads only the free address files.
    await controller.processWebhookEvent(updatedEvent('price_test_movement', 3));
    expect(await lookups()).toHaveLength(1);
    await db.updateTable('tenants').set({ campaign_addon_status: 'active' }).where('id', '=', tenantId).execute();

    await controller.processWebhookEvent(updatedEvent('price_test_grassroots', 5));
    await controller.processWebhookEvent(updatedEvent('price_test_movement', 3));
    expect(await lookups()).toHaveLength(1);
  });
});
