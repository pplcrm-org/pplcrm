import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the shared platform client: the worker's Connect paths must never hit the network.
// `invoicePaymentsList` stands in for the one Stripe read the instalment path makes for a new-layout
// invoice; every test asserts how many times it was called.
const platform = vi.hoisted(() => ({ isMockMode: false, invoicePaymentsList: vi.fn() }));
vi.mock('../stripe-platform-client', () => ({
  get isMockMode() {
    return platform.isMockMode;
  },
  getStripe: () => ({
    applicationFees: { createRefund: vi.fn() },
    invoicePayments: { list: platform.invoicePaymentsList },
  }),
}));

import { BaseRepository } from '../base.repo';
import { BillingWebhookService } from '../../modules/billing/services/billing-webhook.service';
import { DonationsController } from '../../modules/donations/controller';
import {
  NEW_LAYOUT_API_VERSION,
  OLD_LAYOUT_API_VERSION,
  newLayoutInvoice,
  newLayoutInvoicePayment,
  newLayoutInvoiceWithPayments,
  newLayoutRefundedCharge,
  oldLayoutInvoice,
  oldLayoutRefundedCharge,
  stripeEventFixture,
} from '../test-utils/stripe-invoice-fixtures';
import { WebhookEventWorker } from './webhook-worker';

const db = (BaseRepository as any)._db;

async function seedTenantWithAdmin(): Promise<{ tenantId: string; userId: string }> {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  const tenantId = rand();
  const userId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant Connect Invoices' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `test-${userId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
  return { tenantId, userId };
}

async function seedPerson(tenantId: string, userId: string): Promise<string> {
  const household = await db
    .insertInto('households')
    .values({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId })
    .returning('id')
    .executeTakeFirstOrThrow();
  const person = await db
    .insertInto('persons')
    .values({
      tenant_id: tenantId,
      household_id: household.id,
      first_name: 'Donor',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(person.id);
}

async function cleanTenant(tenantId: string): Promise<void> {
  await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donation_pledges').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

const insertedEventRowIds: string[] = [];

async function enqueueEvent(tenantId: string | null, event: Record<string, unknown>): Promise<string> {
  const row = await db
    .insertInto('webhook_events')
    .values({
      tenant_id: tenantId,
      stripe_event_id: `${String(event['id'])}_${Math.random().toString(36).slice(2, 9)}`,
      type: String(event['type']),
      payload: JSON.stringify(event),
      status: 'pending',
      processed_at: null,
      run_at: new Date(Date.now() - 60_000),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const rowId = String(row.id);
  insertedEventRowIds.push(rowId);
  return rowId;
}

const CONNECTED_ACCOUNT = 'acct_inv_1';
const INSTALMENT_CENTS = 2500;

type InvoiceLayout = 'old' | 'new';
const BOTH_LAYOUTS: Array<{ layout: InvoiceLayout; apiVersion: string }> = [
  { layout: 'old', apiVersion: OLD_LAYOUT_API_VERSION },
  { layout: 'new', apiVersion: NEW_LAYOUT_API_VERSION },
];

describe('WebhookEventWorker — Connect subscription invoices (donation instalments)', () => {
  const worker = new WebhookEventWorker();
  let tenantId: string;
  let adminId: string;
  let personId: string;
  let subId: string;
  let invoiceId: string;
  let paymentIntentId: string;
  let billingSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    platform.isMockMode = false;
    platform.invoicePaymentsList.mockReset();
    billingSpy = vi.spyOn(BillingWebhookService.prototype, 'processWebhookEvent').mockResolvedValue(undefined as any);
    ({ tenantId, userId: adminId } = await seedTenantWithAdmin());
    personId = await seedPerson(tenantId, adminId);
    // recordNewPledge / recordSuccessfulDonation resolve the tenant's office campaign (kind defaults to 'office').
    await db
      .insertInto('campaigns')
      .values({
        id: String(Math.floor(Math.random() * 100000000) + 1000000),
        tenant_id: tenantId,
        admin_id: adminId,
        name: 'Invoice Test Campaign',
        createdby_id: adminId,
        updatedby_id: adminId,
      })
      .execute();
    const suffix = Math.random().toString(36).slice(2, 10);
    subId = `sub_inv_${suffix}`;
    invoiceId = `in_inv_${suffix}`;
    paymentIntentId = `pi_inv_${suffix}`;
  });

  afterEach(async () => {
    if (insertedEventRowIds.length) {
      await db.deleteFrom('webhook_events').where('id', 'in', insertedEventRowIds.splice(0)).execute();
    }
    await cleanTenant(tenantId);
  });

  async function createPledge(): Promise<string> {
    await new DonationsController().recordNewPledge(
      tenantId,
      personId,
      INSTALMENT_CENTS,
      subId,
      'cus_inv_1',
      'ON',
      'CA',
      adminId,
    );
    const pledge = await db
      .selectFrom('donation_pledges')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('stripe_subscription_id', '=', subId)
      .executeTakeFirstOrThrow();
    return String(pledge.id);
  }

  async function pledgeStatus(): Promise<string> {
    const pledge = await db
      .selectFrom('donation_pledges')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .where('stripe_subscription_id', '=', subId)
      .executeTakeFirstOrThrow();
    return String(pledge.status);
  }

  /** Every donation the tenant holds for this invoice, reduced to the fields the instalment path writes. */
  async function donationsForInvoice(): Promise<Array<Record<string, unknown>>> {
    const rows: Array<Record<string, unknown>> = await db
      .selectFrom('donations')
      .select(['amount', 'person_id', 'pledge_id', 'stripe_session_id', 'stripe_payment_intent_id', 'status', 'method'])
      .where('tenant_id', '=', tenantId)
      .where('stripe_session_id', '=', invoiceId)
      .execute();
    return rows.map((row) => ({
      amount: Number(row['amount']),
      personId: String(row['person_id']),
      pledgeId: String(row['pledge_id']),
      invoiceId: row['stripe_session_id'],
      paymentIntentId: row['stripe_payment_intent_id'],
      status: row['status'],
      method: row['method'],
    }));
  }

  async function eventRow(eventId: string): Promise<{ status: string; error: string | null }> {
    const row = await db
      .selectFrom('webhook_events')
      .select(['status', 'error'])
      .where('id', '=', eventId)
      .executeTakeFirstOrThrow();
    return { status: String(row.status), error: row.error == null ? null : String(row.error) };
  }

  /** The Stripe list response for this invoice's single paid payment (new layout only). */
  function paidInvoicePaymentsList(): Record<string, unknown> {
    return {
      object: 'list',
      has_more: false,
      url: '/v1/invoice_payments',
      data: [
        newLayoutInvoicePayment({ invoiceId, paymentIntentId, amountPaidCents: INSTALMENT_CENTS, status: 'paid' }),
      ],
    };
  }

  /** The same subscription invoice, in the layout the named API version delivers. */
  function invoiceEvent(layout: InvoiceLayout, type: string, account: string | null = CONNECTED_ACCOUNT) {
    const input = { invoiceId, subscriptionId: subId, amountPaidCents: INSTALMENT_CENTS };
    return stripeEventFixture({
      id: `evt_${invoiceId}`,
      type,
      apiVersion: layout === 'old' ? OLD_LAYOUT_API_VERSION : NEW_LAYOUT_API_VERSION,
      object: layout === 'old' ? oldLayoutInvoice({ ...input, paymentIntentId }) : newLayoutInvoice(input),
      ...(account ? { account } : {}),
    });
  }

  function expectedDonation(pledgeId: string, expectedPaymentIntentId: string | null): Record<string, unknown> {
    return {
      amount: INSTALMENT_CENTS,
      personId,
      pledgeId,
      invoiceId,
      paymentIntentId: expectedPaymentIntentId,
      status: 'succeeded',
      method: 'card',
    };
  }

  it('old layout: a paid instalment invoice is recorded as exactly one donation, without asking Stripe', async () => {
    const pledgeId = await createPledge();
    const eventId = await enqueueEvent(tenantId, invoiceEvent('old', 'invoice.payment_succeeded'));

    await (worker as any).processNextEvent(eventId);

    expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, paymentIntentId)]);
    expect((await eventRow(eventId)).status).toBe('processed');
    expect(platform.invoicePaymentsList).not.toHaveBeenCalled();
  });

  it('an invoice of nothing, such as one paid by a credit, records no gift', async () => {
    await createPledge();
    const object = oldLayoutInvoice({ invoiceId, subscriptionId: subId, paymentIntentId, amountPaidCents: 0 });
    const event = stripeEventFixture({
      id: `evt_${invoiceId}`,
      type: 'invoice.payment_succeeded',
      apiVersion: OLD_LAYOUT_API_VERSION,
      object,
      account: CONNECTED_ACCOUNT,
    });
    const eventId = await enqueueEvent(tenantId, event);

    await (worker as any).processNextEvent(eventId);

    expect((await eventRow(eventId)).status).toBe('processed');
    expect(await donationsForInvoice()).toEqual([]);
  });

  // Regression for PAY-1 (REVIEW9.md / REVIEW10.md). More cases in webhook-worker.ordering.spec.ts.
  it('PAY-1: an invoice that arrives before its pledge is recorded once the pledge exists', async () => {
    const eventId = await enqueueEvent(tenantId, invoiceEvent('old', 'invoice.payment_succeeded'));
    await (worker as any).processNextEvent(eventId); // no pledge yet
    await createPledge();
    // The worker rescheduled the event; bring it due the way the clock would.
    await db
      .updateTable('webhook_events')
      .set({ run_at: new Date(Date.now() - 60_000) })
      .where('id', '=', eventId)
      .execute();
    await (worker as any).processNextEvent(eventId);

    expect(await donationsForInvoice()).toHaveLength(1);
  });

  // Regression for PAY-2 (REVIEW9.md / REVIEW10.md): the worker read `invoice.subscription` and
  // `invoice.payment_intent`, which the new layout does not have, so a paid instalment delivered in
  // that layout was acknowledged and never recorded.
  it('PAY-2: a new-layout invoice records the same donation, after one lookup on the connected account', async () => {
    const pledgeId = await createPledge();
    platform.invoicePaymentsList.mockResolvedValue(paidInvoicePaymentsList());
    const eventId = await enqueueEvent(tenantId, invoiceEvent('new', 'invoice.payment_succeeded'));

    await (worker as any).processNextEvent(eventId);

    // Field for field the row the old layout produces: amount, donor, pledge, invoice id, payment intent.
    expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, paymentIntentId)]);
    expect((await eventRow(eventId)).status).toBe('processed');
    expect(platform.invoicePaymentsList).toHaveBeenCalledTimes(1);
    expect(platform.invoicePaymentsList).toHaveBeenCalledWith(
      { invoice: invoiceId, limit: 10 },
      { stripeAccount: CONNECTED_ACCOUNT },
    );
  });

  it('PAY-2: a new-layout invoice that already lists its payments is recorded without asking Stripe', async () => {
    const pledgeId = await createPledge();
    const invoice = newLayoutInvoiceWithPayments(
      { invoiceId, subscriptionId: subId, amountPaidCents: INSTALMENT_CENTS },
      [newLayoutInvoicePayment({ invoiceId, paymentIntentId, amountPaidCents: INSTALMENT_CENTS, status: 'paid' })],
    );
    const eventId = await enqueueEvent(
      tenantId,
      stripeEventFixture({
        id: `evt_${invoiceId}`,
        type: 'invoice.payment_succeeded',
        apiVersion: NEW_LAYOUT_API_VERSION,
        account: CONNECTED_ACCOUNT,
        object: invoice,
      }),
    );

    await (worker as any).processNextEvent(eventId);

    expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, paymentIntentId)]);
    expect(platform.invoicePaymentsList).not.toHaveBeenCalled();
  });

  for (const { layout, apiVersion } of BOTH_LAYOUTS) {
    it(`${layout} layout (${apiVersion}): the same invoice delivered twice is recorded once`, async () => {
      const pledgeId = await createPledge();
      platform.invoicePaymentsList.mockResolvedValue(paidInvoicePaymentsList());
      const firstDelivery = await enqueueEvent(tenantId, invoiceEvent(layout, 'invoice.payment_succeeded'));
      const secondDelivery = await enqueueEvent(tenantId, invoiceEvent(layout, 'invoice.payment_succeeded'));

      await (worker as any).processNextEvent(firstDelivery);
      await (worker as any).processNextEvent(secondDelivery);

      expect((await eventRow(secondDelivery)).status).toBe('processed');
      expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, paymentIntentId)]);
      // The second delivery stops at the already-recorded check, before any Stripe call.
      expect(platform.invoicePaymentsList).toHaveBeenCalledTimes(layout === 'new' ? 1 : 0);
    });

    it(`${layout} layout (${apiVersion}): a failed instalment marks the pledge past due`, async () => {
      await createPledge();
      expect(await pledgeStatus()).toBe('active');
      const eventId = await enqueueEvent(tenantId, invoiceEvent(layout, 'invoice.payment_failed'));

      await (worker as any).processNextEvent(eventId);

      expect(await pledgeStatus()).toBe('past_due');
      expect((await eventRow(eventId)).status).toBe('processed');
      expect(platform.invoicePaymentsList).not.toHaveBeenCalled();
      const alerts = async (): Promise<number> =>
        (
          await db
            .selectFrom('background_jobs')
            .select('id')
            .where('tenant_id', '=', tenantId)
            .where(sql`payload->>'type'`, '=', 'notify-donor-pledge-failed')
            .execute()
        ).length;
      expect(await alerts()).toBe(1);

      // Stripe tries the card again and reports each failure. Only the first is news.
      const again = await enqueueEvent(tenantId, invoiceEvent(layout, 'invoice.payment_failed'));
      await (worker as any).processNextEvent(again);
      expect(await alerts()).toBe(1);
    });

    it(`${layout} layout (${apiVersion}): a platform invoice.payment_failed still reaches the BillingController`, async () => {
      const eventId = await enqueueEvent(null, invoiceEvent(layout, 'invoice.payment_failed', null));

      await (worker as any).processNextEvent(eventId);

      expect(billingSpy).toHaveBeenCalledTimes(1);
      expect((await eventRow(eventId)).status).toBe('processed');
    });
  }

  it('PAY-2: a failed lookup records nothing and retries; the retry records the donation once', async () => {
    const pledgeId = await createPledge();
    platform.invoicePaymentsList.mockRejectedValueOnce(new Error('stripe is unreachable'));
    const eventId = await enqueueEvent(tenantId, invoiceEvent('new', 'invoice.payment_succeeded'));

    await (worker as any).processNextEvent(eventId);

    expect(await eventRow(eventId)).toEqual({ status: 'pending', error: 'stripe is unreachable' });
    expect(await donationsForInvoice()).toEqual([]);

    // The worker reschedules with a backoff; bring the row due again the way the clock would.
    await db
      .updateTable('webhook_events')
      .set({ run_at: new Date(Date.now() - 60_000) })
      .where('id', '=', eventId)
      .execute();
    platform.invoicePaymentsList.mockResolvedValue(paidInvoicePaymentsList());
    await (worker as any).processNextEvent(eventId);

    expect((await eventRow(eventId)).status).toBe('processed');
    expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, paymentIntentId)]);
    expect(platform.invoicePaymentsList).toHaveBeenCalledTimes(2);
  });

  it('PAY-2: in mock mode a new-layout invoice is recorded without a payment intent and without Stripe', async () => {
    const pledgeId = await createPledge();
    platform.isMockMode = true;
    const eventId = await enqueueEvent(tenantId, invoiceEvent('new', 'invoice.payment_succeeded'));

    await (worker as any).processNextEvent(eventId);

    expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, null)]);
    expect(platform.invoicePaymentsList).not.toHaveBeenCalled();
  });

  it('PAY-2: a new-layout invoice for a subscription that is not a pledge makes no Stripe call', async () => {
    // A tenant's own plan invoice (platform account, no `account`) matches no donation pledge.
    const eventId = await enqueueEvent(null, invoiceEvent('new', 'invoice.payment_succeeded', null));

    await (worker as any).processNextEvent(eventId);

    expect((await eventRow(eventId)).status).toBe('processed');
    expect(await donationsForInvoice()).toEqual([]);
    expect(platform.invoicePaymentsList).not.toHaveBeenCalled();
  });

  it('new layout: a full refund reverses the instalment by the payment intent the lookup stored', async () => {
    const pledgeId = await createPledge();
    platform.invoicePaymentsList.mockResolvedValue(paidInvoicePaymentsList());
    const paidEvent = await enqueueEvent(tenantId, invoiceEvent('new', 'invoice.payment_succeeded'));
    await (worker as any).processNextEvent(paidEvent);
    expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, paymentIntentId)]);

    // A new-layout charge has no `invoice` field; the payment intent is the only link to the gift.
    const refundEvent = await enqueueEvent(
      tenantId,
      stripeEventFixture({
        id: `evt_refund_${invoiceId}`,
        type: 'charge.refunded',
        apiVersion: NEW_LAYOUT_API_VERSION,
        account: CONNECTED_ACCOUNT,
        object: newLayoutRefundedCharge({ chargeId: 'ch_inv_new', amountCents: INSTALMENT_CENTS, paymentIntentId }),
      }),
    );
    await (worker as any).processNextEvent(refundEvent);

    expect((await eventRow(refundEvent)).status).toBe('processed');
    expect(await donationsForInvoice()).toEqual([
      { ...expectedDonation(pledgeId, paymentIntentId), status: 'refunded' },
    ]);
  });

  it.each([
    ['names only the invoice', false],
    ['also names a payment that the gift was stored without', true],
  ])('old layout: a full refund reverses an instalment by its invoice when the charge %s', async (_name, named) => {
    const pledgeId = await createPledge();
    // An instalment stored without a payment intent can only be found through the invoice id.
    const paidEvent = await enqueueEvent(
      tenantId,
      stripeEventFixture({
        id: `evt_${invoiceId}`,
        type: 'invoice.payment_succeeded',
        apiVersion: OLD_LAYOUT_API_VERSION,
        account: CONNECTED_ACCOUNT,
        object: oldLayoutInvoice({
          invoiceId,
          subscriptionId: subId,
          amountPaidCents: INSTALMENT_CENTS,
          paymentIntentId: null,
        }),
      }),
    );
    await (worker as any).processNextEvent(paidEvent);
    expect(await donationsForInvoice()).toEqual([expectedDonation(pledgeId, null)]);

    const refundEvent = await enqueueEvent(
      tenantId,
      stripeEventFixture({
        id: `evt_refund_${invoiceId}`,
        type: 'charge.refunded',
        apiVersion: OLD_LAYOUT_API_VERSION,
        account: CONNECTED_ACCOUNT,
        object: oldLayoutRefundedCharge({
          chargeId: 'ch_inv_old',
          amountCents: INSTALMENT_CENTS,
          paymentIntentId: named ? paymentIntentId : null,
          invoiceId,
        }),
      }),
    );
    await (worker as any).processNextEvent(refundEvent);

    expect((await eventRow(refundEvent)).status).toBe('processed');
    expect(await donationsForInvoice()).toEqual([{ ...expectedDonation(pledgeId, null), status: 'refunded' }]);
    expect(platform.invoicePaymentsList).not.toHaveBeenCalled();
  });
});
