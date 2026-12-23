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

const { stripeSubscriptionsRetrieve, stripeSubscriptionsCancel, stripeSubscriptionsList } = vi.hoisted(() => ({
  stripeSubscriptionsRetrieve: vi.fn(),
  stripeSubscriptionsCancel: vi.fn(),
  stripeSubscriptionsList: vi.fn(),
}));
vi.mock('stripe', () => ({
  default: class MockStripe {
    webhooks = { constructEvent: (payload: string) => JSON.parse(payload) };
    subscriptions = {
      retrieve: stripeSubscriptionsRetrieve,
      update: vi.fn(),
      cancel: stripeSubscriptionsCancel,
      list: stripeSubscriptionsList,
    };
    checkout = { sessions: { create: vi.fn() } };
    customers = { create: vi.fn() };
  },
}));

import { PreconditionFailedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { BillingController } from './controller';
import { assertPlanFeature } from '../../lib/plan-gate';

/**
 * What a workspace gets while its payment is failing: paid features stay while Stripe retries
 * (`past_due`), and it is on the Free plan once Stripe gives up (`unpaid`) until someone pays.
 */

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('a subscription whose payment fails', () => {
  const controller = new BillingController();
  let tenantId: string;
  let customerId: string;
  let subscriptionId: string;
  let sendMail: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    stripeSubscriptionsRetrieve.mockReset();
    stripeSubscriptionsCancel.mockReset().mockResolvedValue({});
    stripeSubscriptionsList.mockReset();
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);

    tenantId = rand();
    const userId = rand();
    customerId = `cus_unpaid_${tenantId}`;
    subscriptionId = `sub_unpaid_${tenantId}`;
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Unpaid Subscription Tenant',
        subscription_plan: 'movement',
        subscription_status: 'active',
        subscription_quantity: 3,
        subscription_interval: 'year',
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
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  function subscription(status: string): Record<string, unknown> {
    const item = { id: 'si_1', price: { id: 'price_test_movement' }, quantity: 3, current_period_end: null };
    return { id: subscriptionId, customer: customerId, status, items: { data: [item] } };
  }

  function stripeSays(status: string): Promise<void> {
    return controller.processWebhookEvent({
      id: `evt_${status}_${tenantId}`,
      type: status === 'canceled' ? 'customer.subscription.deleted' : 'customer.subscription.updated',
      created: 1_700_000_000,
      data: { object: subscription(status) },
    } as never);
  }

  const tenant = () => db.selectFrom('tenants').selectAll().where('id', '=', tenantId).executeTakeFirstOrThrow();
  const hasAutomations = (): Promise<boolean> =>
    assertPlanFeature(db, tenantId, 'automations').then(
      () => true,
      () => false,
    );

  it('keeps the plan and its features while Stripe is retrying', async () => {
    await stripeSays('past_due');

    expect(await tenant()).toMatchObject({ subscription_plan: 'movement', subscription_status: 'past_due' });
    expect(await hasAutomations()).toBe(true);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('moves to Free when Stripe gives up, tells the owner once, and shows it on the billing page', async () => {
    await stripeSays('past_due');
    await stripeSays('unpaid');
    await stripeSays('unpaid');

    expect(await tenant()).toMatchObject({
      subscription_plan: 'free',
      subscription_status: 'unpaid',
      subscription_quantity: 1,
      subscription_interval: 'month',
      stripe_subscription_id: subscriptionId, // kept, so that paying restores the plan
    });
    expect(await hasAutomations()).toBe(false);

    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0][0] as { subject: string; text: string };
    expect(mail.subject).toBe('Your workspace is now on the Free plan — here is what changed');
    expect(mail.text).toContain('Stripe could not collect your subscription payment and has stopped trying');
    expect(mail.text).toContain('pay the latest invoice');

    const details = await controller.getBillingDetails({ tenant_id: tenantId });
    expect(details).toMatchObject({ plan: 'free', status: 'unpaid', hasActiveSubscription: false });
    expect(details.canModifySubscription).toBe(false);
  });

  it('restores the plan, seats and interval when the invoice is paid', async () => {
    await stripeSays('unpaid');
    await stripeSays('active');

    expect(await tenant()).toMatchObject({
      subscription_plan: 'movement',
      subscription_status: 'active',
      subscription_quantity: 3,
      stripe_subscription_id: subscriptionId,
    });
    expect(await hasAutomations()).toBe(true);
  });

  it('gives the same result when the billing page asks Stripe directly', async () => {
    stripeSubscriptionsList.mockResolvedValue({ data: [subscription('unpaid')] });
    expect(await controller.syncSubscriptionFromStripe({ tenant_id: tenantId })).toEqual({
      synced: true,
      plan: 'free',
    });
    expect(await tenant()).toMatchObject({ subscription_status: 'unpaid', stripe_subscription_id: subscriptionId });

    stripeSubscriptionsList.mockResolvedValue({ data: [subscription('active')] });
    expect(await controller.syncSubscriptionFromStripe({ tenant_id: tenantId })).toMatchObject({ plan: 'movement' });
  });

  it('does not email again when the unpaid subscription is later cancelled', async () => {
    await stripeSays('unpaid');
    await stripeSays('canceled');

    expect(await tenant()).toMatchObject({ subscription_status: 'canceled', stripe_subscription_id: null });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  describe('when the owner chooses Free', () => {
    it('cancels the unpaid subscription in Stripe, and its late event does not undo the choice', async () => {
      await stripeSays('unpaid');
      await controller.selectFreePlan({ tenant_id: tenantId });
      expect(stripeSubscriptionsCancel).toHaveBeenCalledExactlyOnceWith(subscriptionId);

      await stripeSays('canceled');
      expect(await tenant()).toMatchObject({
        subscription_plan: 'free',
        subscription_status: 'active',
        stripe_subscription_id: null,
      });
      expect(sendMail).toHaveBeenCalledTimes(1);
    });

    it('changes nothing when Stripe does not cancel it', async () => {
      await stripeSays('unpaid');
      stripeSubscriptionsCancel.mockRejectedValue(new Error('timeout'));
      await expect(controller.selectFreePlan({ tenant_id: tenantId })).rejects.toBeInstanceOf(PreconditionFailedError);
      expect(await tenant()).toMatchObject({ subscription_status: 'unpaid', stripe_subscription_id: subscriptionId });
    });
  });

  it('cancels the unpaid subscription when the owner buys a plan again', async () => {
    await stripeSays('unpaid');
    stripeSubscriptionsRetrieve.mockResolvedValue({ ...subscription('active'), id: 'sub_bought_again' });
    await controller.processWebhookEvent({
      id: `evt_checkout_${tenantId}`,
      type: 'checkout.session.completed',
      created: 1_700_000_100,
      data: { object: { metadata: { tenantId }, subscription: 'sub_bought_again', customer: customerId } },
    } as never);

    expect(stripeSubscriptionsCancel).toHaveBeenCalledExactlyOnceWith(subscriptionId);
    expect(await tenant()).toMatchObject({
      subscription_plan: 'movement',
      subscription_status: 'active',
      stripe_subscription_id: 'sub_bought_again',
    });
  });

  /** money2-7: the billing page can ask Stripe before the checkout webhook is processed. */
  describe('when the billing page syncs before the checkout webhook arrives', () => {
    const checkoutCompleted = (): Promise<void> =>
      controller.processWebhookEvent({
        id: `evt_checkout_late_${tenantId}`,
        type: 'checkout.session.completed',
        created: 1_700_000_100,
        data: { object: { metadata: { tenantId }, subscription: 'sub_bought_again', customer: customerId } },
      } as never);

    it.each(['unpaid', 'active'])('cancels the replaced subscription once when it is %s', async (oldStatus) => {
      await stripeSays(oldStatus);
      const bought = { ...subscription('active'), id: 'sub_bought_again' };
      stripeSubscriptionsList.mockResolvedValue({ data: [bought, subscription(oldStatus)] });
      stripeSubscriptionsRetrieve.mockResolvedValue(bought);

      await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });
      await checkoutCompleted();

      expect(stripeSubscriptionsCancel).toHaveBeenCalledExactlyOnceWith(subscriptionId);
      expect(await tenant()).toMatchObject({
        subscription_plan: 'movement',
        subscription_status: 'active',
        stripe_subscription_id: 'sub_bought_again',
      });
    });

    it('cancels nothing when the stored subscription is already the live one', async () => {
      stripeSubscriptionsList.mockResolvedValue({
        data: [subscription('active'), { ...subscription('canceled'), id: 'sub_older' }],
      });

      await controller.syncSubscriptionFromStripe({ tenant_id: tenantId });

      expect(stripeSubscriptionsCancel).not.toHaveBeenCalled();
      expect(await tenant()).toMatchObject({ stripe_subscription_id: subscriptionId });
    });
  });
});
