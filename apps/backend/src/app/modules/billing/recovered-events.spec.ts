import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as { env: Record<string, unknown> };
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_live_key_not_mock',
      stripeWebhookSecret: 'whsec_test_secret',
      stripePlanGrassrootsPriceId: 'price_test_grassroots',
      stripePlanMovementPriceId: 'price_test_movement',
    },
  };
});

const stripe = vi.hoisted(() => ({ subscription: vi.fn(), invoice: vi.fn() }));
vi.mock('stripe', () => ({
  default: class MockStripe {
    subscriptions = { retrieve: stripe.subscription };
    invoices = { retrieve: stripe.invoice };
  },
}));

import { BaseRepository } from '../../lib/base.repo';
import { markRecovered } from '../../lib/jobs/stripe-recovered-event';
import type { SendMailOptions } from '../../lib/mail/transactional-mail.service';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { BillingController } from './controller';

/**
 * The daily check for missed events can find a plan event that is weeks old. It is applied with what Stripe
 * says now, so that an owner gets no email about a state that has passed.
 */
// Untyped like the sibling specs: the fixtures set only the columns that the tests are about.
const db = BaseRepository.dbInstance as any;
const rand = (): string => String(Math.floor(Math.random() * 900_000_000) + 100_000_000);

describe('a plan event found by the daily check', () => {
  const controller = new BillingController();
  let tenantId: string;
  let otherTenantId: string;
  let sendMail: MockInstance<(options: SendMailOptions) => Promise<void>>;

  beforeEach(async () => {
    stripe.subscription.mockReset();
    stripe.invoice.mockReset();
    sendMail = vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    [tenantId, otherTenantId] = [rand(), rand()];
    for (const id of [tenantId, otherTenantId]) {
      await db
        .insertInto('tenants')
        .values({
          id,
          name: 'Recovered events',
          subscription_plan: 'grassroots',
          subscription_status: 'active',
          subscription_quantity: 3,
          subscription_interval: 'month',
          stripe_customer_id: `cus_${id}`,
          stripe_subscription_id: `sub_${id}`,
        })
        .execute();
      await db
        .insertInto('authusers')
        .values({
          id,
          tenant_id: id,
          email: `owner-${id}@example.com`,
          password: 'x',
          first_name: 'Owner',
          last_name: 'Person',
          verified: true,
          createdby_id: id,
          updatedby_id: id,
        })
        .execute();
      await db.updateTable('tenants').set({ admin_id: id }).where('id', '=', id).execute();
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const ids = [tenantId, otherTenantId];
    await db.updateTable('tenants').set({ admin_id: null }).where('id', 'in', ids).execute();
    for (const table of ['background_jobs', 'settings', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', 'in', ids).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', ids).execute();
  });

  const subscription = (plan: 'grassroots' | 'movement', quantity: number, status = 'active') => ({
    id: `sub_${tenantId}`,
    customer: `cus_${tenantId}`,
    status,
    metadata: {},
    items: { data: [{ id: 'si_1', price: { id: `price_test_${plan}` }, quantity, current_period_end: null }] },
  });
  const invoice = (status: string) => ({
    id: `in_${tenantId}`,
    customer: `cus_${tenantId}`,
    status,
    amount_due: 4900,
    amount_paid: status === 'paid' ? 4900 : 0,
  });
  const event = (type: string, object: object): any => ({
    id: `evt_${rand()}`,
    type,
    created: 1_780_000_000,
    data: { object },
  });

  const plan = (id: string) =>
    db
      .selectFrom('tenants')
      .select(['subscription_plan as plan', 'subscription_quantity as quantity', 'subscription_status as status'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  it('stores the plan that Stripe has now, and sends no email about one that has passed', async () => {
    stripe.subscription.mockResolvedValue(subscription('grassroots', 7));

    await controller.processWebhookEvent(
      markRecovered(event('customer.subscription.updated', subscription('movement', 3))),
    );

    expect(await plan(tenantId)).toEqual({ plan: 'grassroots', quantity: 7, status: 'active' });
    expect(await plan(otherTenantId)).toEqual({ plan: 'grassroots', quantity: 3, status: 'active' });
    expect(sendMail).not.toHaveBeenCalled();
    expect(stripe.subscription).toHaveBeenCalledTimes(1);
  });

  it('stores and announces a missed plan change that still holds', async () => {
    stripe.subscription.mockResolvedValue(subscription('movement', 3));

    await controller.processWebhookEvent(
      markRecovered(event('customer.subscription.updated', subscription('movement', 3))),
    );

    expect(await plan(tenantId)).toMatchObject({ plan: 'movement' });
    expect(sendMail.mock.calls.map(([mail]) => mail.subject)).toEqual(["You're on the Movement plan"]);
  });

  it('leaves a subscription that has ended since to its own event', async () => {
    stripe.subscription.mockResolvedValue(subscription('movement', 3, 'canceled'));

    await controller.processWebhookEvent(
      markRecovered(event('customer.subscription.updated', subscription('movement', 3))),
    );

    expect(await plan(tenantId)).toEqual({ plan: 'grassroots', quantity: 3, status: 'active' });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'open', emails: 1 },
    { status: 'paid', emails: 0 },
    { status: 'void', emails: 0 },
  ])('a missed failed payment whose invoice is now $status sends $emails emails', async ({ status, emails }) => {
    stripe.invoice.mockResolvedValue(invoice(status));

    await controller.processWebhookEvent(markRecovered(event('invoice.payment_failed', invoice('open'))));

    expect(stripe.invoice).toHaveBeenCalledWith(`in_${tenantId}`);
    expect(sendMail).toHaveBeenCalledTimes(emails);
  });

  it('a delivered event is applied as it is, without asking Stripe', async () => {
    await controller.processWebhookEvent(event('customer.subscription.updated', subscription('grassroots', 5)));
    await controller.processWebhookEvent(event('invoice.payment_failed', invoice('open')));

    expect(await plan(tenantId)).toMatchObject({ quantity: 5 });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(stripe.subscription).not.toHaveBeenCalled();
    expect(stripe.invoice).not.toHaveBeenCalled();
  });
});
