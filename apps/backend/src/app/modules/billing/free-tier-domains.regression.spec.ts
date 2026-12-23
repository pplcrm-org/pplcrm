import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_live_key_not_mock',
      stripeWebhookSecret: 'whsec_test_secret',
      stripePlanMovementPriceId: 'price_test_movement',
      sendgridApiKey: `SG.${'k'.repeat(30)}`,
      sendgridFreeTierSubuser: 'free-tier',
    },
  };
});

const { subscriptionsList } = vi.hoisted(() => ({ subscriptionsList: vi.fn() }));
vi.mock('stripe', () => ({
  default: class MockStripe {
    webhooks = { constructEvent: (payload: string) => JSON.parse(payload) };
    subscriptions = { retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn(), list: subscriptionsList };
    checkout = { sessions: { create: vi.fn() } };
    customers = { create: vi.fn() };
  },
}));

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { BillingController } from './controller';

const db = (BaseRepository as any)._db;

/**
 * mail2-7: every way a workspace becomes Free must queue the job that associates its verified
 * domains with the shared free-tier subuser. Without it the mail goes out unsigned.
 */
describe('moving to the Free plan with a verified sending domain', () => {
  const controller = new BillingController();
  let tenantId: string;
  let subscriptionId: string;

  beforeEach(async () => {
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined as never);
    subscriptionsList.mockReset();
    tenantId = String(Math.floor(Math.random() * 900000000) + 100000000);
    subscriptionId = `sub_${tenantId}`;
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Free Tier Domains',
        subscription_plan: 'movement',
        subscription_status: 'active',
        stripe_customer_id: `cus_${tenantId}`,
        stripe_subscription_id: subscriptionId,
      })
      .execute();
    await setDomains([{ domain: 'vote-jane.org', status: 'verified', domainAuthId: 1, linkBrandingId: 2 }]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function setDomains(domains: unknown[]): Promise<void> {
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db
      .insertInto('settings')
      .values({ tenant_id: tenantId, key: 'communications.verified_domains', value: JSON.stringify(domains) })
      .execute();
  }

  async function queued(): Promise<number> {
    const jobs = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    return jobs.filter((job: any) => job.payload.type === 'associate_free_tier_domains').length;
  }

  const subscription = (status: string): Record<string, unknown> => ({
    id: subscriptionId,
    customer: `cus_${tenantId}`,
    status,
    items: { data: [{ id: 'si_1', price: { id: 'price_test_movement' }, quantity: 1, current_period_end: null }] },
  });
  const stripeEvent = (type: string, status: string): Promise<void> =>
    controller.processWebhookEvent({
      id: `evt_${status}_${tenantId}`,
      type,
      created: 1_700_000_000,
      data: { object: subscription(status) },
    } as never);

  const ROUTES: [string, () => Promise<unknown>][] = [
    [
      'choosing Free',
      async () => {
        await db
          .updateTable('tenants')
          .set({ stripe_subscription_id: null, subscription_status: 'canceled' })
          .where('id', '=', tenantId)
          .execute();
        await controller.selectFreePlan({ tenant_id: tenantId });
      },
    ],
    [
      'the billing page finding no live subscription',
      () => {
        subscriptionsList.mockResolvedValue({ data: [] });
        return controller.syncSubscriptionFromStripe({ tenant_id: tenantId });
      },
    ],
    [
      'the billing page finding an unpaid subscription',
      () => {
        subscriptionsList.mockResolvedValue({ data: [subscription('unpaid')] });
        return controller.syncSubscriptionFromStripe({ tenant_id: tenantId });
      },
    ],
    ['the subscription being deleted', () => stripeEvent('customer.subscription.deleted', 'canceled')],
    ['the subscription becoming unpaid', () => stripeEvent('customer.subscription.updated', 'unpaid')],
  ];

  it.each(ROUTES)('queues the job once after %s', async (_label, route) => {
    await route();
    const tenant = await db
      .selectFrom('tenants')
      .select('subscription_plan')
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    expect(tenant.subscription_plan).toBe('free');
    expect(await queued()).toBe(1);
  });

  it('queues nothing while the workspace stays on a paid plan', async () => {
    await stripeEvent('customer.subscription.updated', 'active');
    expect(await queued()).toBe(0);
  });

  it('queues nothing when no verified domain still needs it', async () => {
    await setDomains([
      { domain: 'a.org', status: 'verified', subuserAssociated: true },
      { domain: 'b.org', status: 'pending' },
    ]);
    await stripeEvent('customer.subscription.deleted', 'canceled');
    expect(await queued()).toBe(0);
  });
});
