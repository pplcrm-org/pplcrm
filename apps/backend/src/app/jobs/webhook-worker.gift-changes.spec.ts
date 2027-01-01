import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Nothing here may reach Stripe's network. The reads made here are replaced.
const stripe = vi.hoisted(() => ({ listRefunds: vi.fn(), retrieveAccount: vi.fn(), retrieveSession: vi.fn() }));
vi.mock('../lib/stripe-platform-client', () => ({
  isMockMode: false,
  getStripe: () => ({
    accounts: { retrieve: stripe.retrieveAccount },
    checkout: { sessions: { retrieve: stripe.retrieveSession } },
    refunds: { list: stripe.listRefunds },
  }),
}));

import { BaseRepository } from '../lib/base.repo';
import { runWithTenant } from '../lib/tenant-context';
import { DonationsController } from '../modules/donations/controller';
import {
  STRIPE_ACCOUNT_ID_KEY,
  STRIPE_ACCOUNT_STATUS_KEY,
  STRIPE_PREVIOUS_ACCOUNT_IDS_KEY,
} from '../modules/donations/stripe-connect';
import { PersonsRepo } from '../modules/persons/repositories/persons.repo';
import {
  OLD_LAYOUT_API_VERSION,
  oldLayoutInvoice,
  stripeEventFixture,
} from '../lib/test-utils/stripe-invoice-fixtures';
import { WebhookEventWorker } from './webhook-worker';
import { STRIPE_EVENT_MAX_ATTEMPTS } from '../lib/jobs/webhook-retry-policy';

/**
 * REVIEW12: what Stripe reports about a gift after the donor opened the checkout page. The donor's
 * record can be gone (item 19), the bank can take back part of the gift (item 124), a refund can fail
 * (item 201), the account can change (item 135), and the donor can cancel (item 237).
 *
 * The worker opens its own transactions, so rows are committed under a random workspace and deleted
 * afterwards. Every claim names its own event row.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);

const ACCOUNT = 'acct_current';
const GIFT_CENTS = 10_000;
const PAID_AT = 1_780_000_000;

interface Workspace {
  tenantId: string;
  adminId: string;
  campaignId: string;
  householdId: string;
}

async function seedWorkspace(): Promise<Workspace> {
  const tenantId = rand();
  const adminId = rand();
  const audit = { createdby_id: adminId, updatedby_id: adminId };
  await db.insertInto('tenants').values({ id: tenantId, name: 'Gift Changes' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: adminId,
      tenant_id: tenantId,
      email: `gift-changes-${adminId}@example.com`,
      password: 'password',
      first_name: 'Test',
      last_name: 'Admin',
      verified: true,
      ...audit,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: adminId }).where('id', '=', tenantId).execute();
  const campaign = await db
    .insertInto('campaigns')
    .values({ tenant_id: tenantId, admin_id: adminId, name: 'Office', kind: 'office', ...audit })
    .returning('id')
    .executeTakeFirstOrThrow();
  const household = await db
    .insertInto('households')
    .values({ tenant_id: tenantId, campaign_id: campaign.id, ...audit })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { tenantId, adminId, campaignId: String(campaign.id), householdId: String(household.id) };
}

async function addPerson(workspace: Workspace, first_name: string): Promise<string> {
  const row = await db
    .insertInto('persons')
    .values({
      tenant_id: workspace.tenantId,
      campaign_id: workspace.campaignId,
      household_id: workspace.householdId,
      first_name,
      last_name: 'Donor',
      createdby_id: workspace.adminId,
      updatedby_id: workspace.adminId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

async function removeWorkspace(tenantId: string): Promise<void> {
  await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
  for (const table of [
    'webhook_events',
    'background_jobs',
    'notifications',
    'user_activity',
    'donation_receipt_items',
    'donation_receipts',
    'donations',
    'donation_pledges',
    'settings',
    'persons',
    'households',
    'campaigns',
    'authusers',
  ]) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

describe('WebhookEventWorker: what happens to a gift after the checkout page was opened', () => {
  const worker = new WebhookEventWorker();
  let home: Workspace;
  let tenantId: string;
  let personId: string;
  let tag: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    stripe.listRefunds.mockReset();
    stripe.retrieveAccount.mockReset();
    stripe.retrieveSession.mockReset();
    home = await seedWorkspace();
    tenantId = home.tenantId;
    personId = await addPerson(home, 'Dana');
    tag = Math.random().toString(36).slice(2, 10);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeWorkspace(tenantId);
  });

  // ── Events ────────────────────────────────────────────────────────────────

  async function enqueue(type: string, object: object, created: number, account = ACCOUNT): Promise<string> {
    const payload = {
      ...stripeEventFixture({ id: `evt_${rand()}`, type, apiVersion: OLD_LAYOUT_API_VERSION, object, account }),
      created,
    };
    const row = await db
      .insertInto('webhook_events')
      .values({
        tenant_id: tenantId,
        stripe_event_id: `evt_${rand()}_${rand()}`,
        type,
        payload: JSON.stringify(payload),
        status: 'pending',
        max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
        run_at: new Date(Date.now() - 60_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  /** Runs one attempt, as if the event's scheduled time had come, and returns the event's status. */
  async function attempt(eventId: string): Promise<string> {
    await db
      .updateTable('webhook_events')
      .set({ run_at: new Date(Date.now() - 60_000) })
      .where('id', '=', eventId)
      .execute();
    await (worker as any).processNextEvent(eventId);
    const row = await db
      .selectFrom('webhook_events')
      .select('status')
      .where('id', '=', eventId)
      .executeTakeFirstOrThrow();
    return String(row.status);
  }

  const billing = { name: 'Dana Marie Donor', email: 'Dana@Example.com', address: null };

  const oneTimeCheckout = (donorId: string): Promise<string> =>
    enqueue(
      'checkout.session.completed',
      {
        id: `cs_${tag}`,
        payment_intent: `pi_${tag}`,
        currency: 'cad',
        customer_details: billing,
        metadata: { tenantId, personId: donorId, amount: String(GIFT_CENTS), createdBy: home.adminId },
      },
      PAID_AT,
    );

  const monthlyCheckout = (donorId: string): Promise<string> =>
    enqueue(
      'checkout.session.completed',
      {
        id: `cs_${tag}`,
        subscription: `sub_${tag}`,
        customer: 'cus_1',
        currency: 'cad',
        customer_details: billing,
        metadata: {
          tenantId,
          personId: donorId,
          isRecurring: 'true',
          monthlyAmount: String(GIFT_CENTS),
          createdBy: home.adminId,
        },
      },
      PAID_AT,
    );

  const monthlyInvoice = (): Promise<string> =>
    enqueue(
      'invoice.payment_succeeded',
      oldLayoutInvoice({
        invoiceId: `in_${tag}`,
        subscriptionId: `sub_${tag}`,
        paymentIntentId: `pi_${tag}`,
        amountPaidCents: GIFT_CENTS,
      }),
      PAID_AT + 1,
    );

  const refund = (totalRefundedCents: number, created: number): Promise<string> =>
    enqueue(
      'charge.refunded',
      {
        id: `ch_${tag}`,
        amount: GIFT_CENTS,
        amount_refunded: totalRefundedCents,
        refunded: totalRefundedCents === GIFT_CENTS,
        payment_intent: `pi_${tag}`,
        application: 'ca_pplcrm',
      },
      created,
    );

  const dispute = (
    phase: 'created' | 'closed',
    status: string,
    disputedCents: number,
    created: number,
    overrides: Record<string, unknown> = {},
  ): Promise<string> =>
    enqueue(
      `charge.dispute.${phase}`,
      {
        id: `dp_${tag}`,
        amount: disputedCents,
        currency: 'cad',
        status,
        charge: `ch_${tag}`,
        payment_intent: `pi_${tag}`,
        ...overrides,
      },
      created,
    );

  // ── What was written ──────────────────────────────────────────────────────

  const gifts = (): Promise<any[]> =>
    db.selectFrom('donations').selectAll().where('tenant_id', '=', tenantId).execute();
  const pledges = (): Promise<any[]> =>
    db.selectFrom('donation_pledges').selectAll().where('tenant_id', '=', tenantId).execute();

  /** The one gift's status and the amount that counts for the donor. */
  async function giftState(): Promise<{ status: string; kept: number; refunded: number }> {
    const [gift] = await gifts();
    return {
      status: String(gift.status),
      kept: Number(gift.kept_amount),
      refunded: Number(gift.refunded_amount),
    };
  }

  async function payOneTimeGift(): Promise<void> {
    expect(await attempt(await oneTimeCheckout(personId))).toBe('processed');
  }

  // ── Item 19 ───────────────────────────────────────────────────────────────

  describe('the donor was merged into another person while paying (D3:money-1, S2:MONEY-1, X1:FE-01)', () => {
    beforeEach(async () => {
      const keptId = await addPerson(home, 'Kept');
      await new PersonsRepo().mergePersons({
        tenant_id: tenantId,
        target_id: keptId,
        source_id: personId,
        user_id: home.adminId,
      });
    });

    it('records the one-time gift without a person, with the name and email from the payment page', async () => {
      const status = await attempt(await oneTimeCheckout(personId));
      expect({ status, gifts: (await gifts()).length }).toEqual({ status: 'processed', gifts: 1 });
      expect((await gifts())[0]).toMatchObject({
        person_id: null,
        amount: GIFT_CENTS,
        status: 'succeeded',
        first_name: 'Dana Marie',
        last_name: 'Donor',
        email: 'dana@example.com',
      });
    });

    it('records the monthly gift and its first payment', async () => {
      const checkout = await attempt(await monthlyCheckout(personId));
      const invoice = await attempt(await monthlyInvoice());
      expect({ checkout, invoice, pledges: (await pledges()).length, gifts: (await gifts()).length }).toEqual({
        checkout: 'processed',
        invoice: 'processed',
        pledges: 1,
        gifts: 1,
      });
      const donor = { person_id: null, first_name: 'Dana Marie', last_name: 'Donor', email: 'dana@example.com' };
      expect((await pledges())[0]).toMatchObject(donor);
      expect((await gifts())[0]).toMatchObject(donor);
    });
  });

  it('control: a gift of a donor who still exists belongs to that donor and uses the stored name', async () => {
    await payOneTimeGift();
    expect((await gifts())[0]).toMatchObject({ person_id: personId, first_name: 'Dana', last_name: 'Donor' });
  });

  describe('the staff confirmation page records the payment before Stripe reports it', () => {
    const paidPage = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      id: `cs_${tag}`,
      payment_status: 'paid',
      payment_intent: `pi_${tag}`,
      currency: 'cad',
      customer_details: billing,
      metadata: { tenantId, personId, amount: String(GIFT_CENTS) },
      ...overrides,
    });
    const confirm = async (donorId: string): Promise<unknown> => {
      stripe.retrieveSession.mockResolvedValue(
        paidPage({ metadata: { tenantId, personId: donorId, amount: String(GIFT_CENTS) } }),
      );
      // As in a signed-in request: row security hides the people of other workspaces.
      return runWithTenant(tenantId, () =>
        new DonationsController().confirmDonation(tenantId, home.adminId, `cs_${tag}`),
      );
    };

    beforeEach(async () => {
      await db
        .insertInto('settings')
        .values({
          tenant_id: tenantId,
          key: STRIPE_ACCOUNT_ID_KEY,
          value: JSON.stringify(ACCOUNT),
          createdby_id: home.adminId,
          updatedby_id: home.adminId,
        })
        .execute();
    });

    it('as Stripe charged it: the amount, the currency, and the payment that a later refund names', async () => {
      stripe.retrieveSession.mockResolvedValue(paidPage({ currency: 'usd' }));
      const confirmOnce = () =>
        runWithTenant(tenantId, () => new DonationsController().confirmDonation(tenantId, home.adminId, `cs_${tag}`));
      await confirmOnce();
      await confirmOnce(); // the page was loaded again

      expect(await gifts()).toHaveLength(1);
      expect((await gifts())[0]).toMatchObject({
        person_id: personId,
        amount: GIFT_CENTS,
        currency: 'USD',
        stripe_session_id: `cs_${tag}`,
        stripe_payment_intent_id: `pi_${tag}`,
      });
      expect(stripe.retrieveSession).toHaveBeenCalledExactlyOnceWith(`cs_${tag}`, {}, { stripeAccount: ACCOUNT });
    });

    it('but not while Stripe has not confirmed the payment', async () => {
      stripe.retrieveSession.mockResolvedValue(paidPage({ payment_status: 'unpaid' }));
      await expect(
        runWithTenant(tenantId, () => new DonationsController().confirmDonation(tenantId, home.adminId, `cs_${tag}`)),
      ).rejects.toThrow('Stripe has not confirmed this payment yet');
      expect(await gifts()).toHaveLength(0);
    });

    it('without a person when the donor was deleted while paying', async () => {
      await db.deleteFrom('persons').where('tenant_id', '=', tenantId).where('id', '=', personId).execute();
      await confirm(personId);
      expect(await gifts()).toHaveLength(1);
      expect((await gifts())[0]).toMatchObject({
        person_id: null,
        first_name: 'Dana Marie',
        email: 'dana@example.com',
      });
    });

    it('but not for a person of another workspace', async () => {
      const other = await seedWorkspace();
      try {
        const strangerId = await addPerson(other, 'Stranger');
        await expect(confirm(strangerId)).rejects.toThrow('another workspace');
        expect(await gifts()).toHaveLength(0);
      } finally {
        await removeWorkspace(other.tenantId);
      }
    });
  });

  it('refuses a monthly gift that names a person of another workspace', async () => {
    const other = await seedWorkspace();
    try {
      const strangerId = await addPerson(other, 'Stranger');
      expect(await attempt(await monthlyCheckout(strangerId))).toBe('pending');
      expect(await pledges()).toHaveLength(0);
    } finally {
      await removeWorkspace(other.tenantId);
    }
  });

  // ── Item 124 ──────────────────────────────────────────────────────────────

  describe('a chargeback over part of a gift (M1:FIN-07)', () => {
    const PART = 3_000;

    it('control: losing a chargeback over the whole gift removes the whole gift', async () => {
      await payOneTimeGift();
      await attempt(await dispute('created', 'needs_response', GIFT_CENTS, PAID_AT + 10));
      await attempt(await dispute('closed', 'lost', GIFT_CENTS, PAID_AT + 20));
      expect(await giftState()).toMatchObject({ status: 'refunded', kept: 0 });
    });

    it('losing it removes only the disputed amount', async () => {
      await payOneTimeGift();
      await attempt(await dispute('created', 'needs_response', PART, PAID_AT + 10));
      await attempt(await dispute('closed', 'lost', PART, PAID_AT + 20));
      expect(await giftState()).toEqual({ status: 'succeeded', kept: 7_000, refunded: PART });
      expect((await gifts())[0].refunded_at).toBeNull();
    });

    it('losing it removes only the disputed amount when the opening event never arrived', async () => {
      await payOneTimeGift();
      await attempt(await dispute('closed', 'lost', PART, PAID_AT + 20));
      expect(await giftState()).toEqual({ status: 'succeeded', kept: 7_000, refunded: PART });
    });

    it('winning it restores the whole gift', async () => {
      await payOneTimeGift();
      await attempt(await dispute('created', 'needs_response', PART, PAID_AT + 10));
      expect((await giftState()).status).toBe('disputed');
      await attempt(await dispute('closed', 'won', PART, PAID_AT + 20));
      expect(await giftState()).toEqual({ status: 'succeeded', kept: GIFT_CENTS, refunded: 0 });
    });

    it('subtracts the amount once when Stripe reports the same loss twice', async () => {
      await payOneTimeGift();
      await attempt(await dispute('closed', 'lost', PART, PAID_AT + 20));
      await attempt(await dispute('closed', 'lost', PART, PAID_AT + 21));
      expect((await giftState()).kept).toBe(7_000);
    });

    it('subtracts the loss and a later refund, and refunding the rest reverses the gift', async () => {
      await payOneTimeGift();
      await attempt(await dispute('closed', 'lost', PART, PAID_AT + 20));
      // Stripe's refund total for a charge does not include what a bank took back.
      await attempt(await refund(2_000, PAID_AT + 30));
      expect(await giftState()).toEqual({ status: 'succeeded', kept: 5_000, refunded: 5_000 });
      await attempt(await refund(7_000, PAID_AT + 40));
      expect(await giftState()).toMatchObject({ status: 'refunded', kept: 0 });
    });

    it('losing a chargeback over what was left after a partial refund removes the whole gift', async () => {
      await payOneTimeGift();
      await attempt(await refund(2_000, PAID_AT + 5));
      await attempt(await dispute('created', 'needs_response', 8_000, PAID_AT + 10));
      await attempt(await dispute('closed', 'lost', 8_000, PAID_AT + 20));
      expect(await giftState()).toMatchObject({ status: 'refunded', kept: 0 });
    });

    it.each([
      ['a different currency', { currency: 'usd' }],
      ['no amount', { amount: null }],
    ])('treats a loss reported with %s as one over the whole gift', async (_case, overrides) => {
      await payOneTimeGift();
      await attempt(await dispute('closed', 'lost', PART, PAID_AT + 20, overrides));
      expect(await giftState()).toMatchObject({ status: 'refunded', kept: 0 });
    });

    it('asks staff to reissue the receipt for the amount kept', async () => {
      await payOneTimeGift();
      const [gift] = await gifts();
      const receipt = await db
        .insertInto('donation_receipts')
        .values({
          tenant_id: tenantId,
          person_id: personId,
          campaign_id: home.campaignId,
          kind: 'acknowledgement',
          regime: null,
          year: 2026,
          coverage_year: 2026,
          receipt_number: `A-${tag}`,
          serial: 1,
          status: 'issued',
          donor_name: 'Dana Donor',
          amount_cents: GIFT_CENTS,
          eligible_cents: GIFT_CENTS,
          currency: 'CAD',
          issuer_snapshot: JSON.stringify({}),
          createdby_id: home.adminId,
          updatedby_id: home.adminId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('donation_receipt_items')
        .values({
          tenant_id: tenantId,
          receipt_id: receipt.id,
          donation_id: gift.id,
          amount_cents: GIFT_CENTS,
          gift_date: '2026-06-01',
        })
        .execute();

      await attempt(await dispute('created', 'needs_response', PART, PAID_AT + 10));
      await attempt(await dispute('closed', 'lost', PART, PAID_AT + 20));

      const row = await db
        .selectFrom('donation_receipts')
        .select(['status', 'reissue_required'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', receipt.id)
        .executeTakeFirstOrThrow();
      expect(row).toEqual({ status: 'cancelled', reissue_required: true });
    });
  });

  // ── Item 201 ──────────────────────────────────────────────────────────────

  describe('a refund that failed at the donor’s bank (M1:FIN-08)', () => {
    /** The refunds Stripe holds for the charge when the worker asks. */
    function stripeHolds(refunds: Array<{ amount: number; status: string }>): void {
      stripe.listRefunds.mockResolvedValue({ data: refunds });
    }
    const refundFailed = (cents: number, created: number): Promise<string> =>
      enqueue(
        'refund.failed',
        { id: `re_${tag}`, amount: cents, status: 'failed', charge: `ch_${tag}`, payment_intent: `pi_${tag}` },
        created,
      );

    it('puts back a gift that was refunded in full', async () => {
      await payOneTimeGift();
      await attempt(await refund(GIFT_CENTS, PAID_AT + 10));
      expect(await giftState()).toMatchObject({ status: 'refunded', kept: 0 });

      stripeHolds([{ amount: GIFT_CENTS, status: 'failed' }]);
      expect(await attempt(await refundFailed(GIFT_CENTS, PAID_AT + 20))).toBe('processed');
      expect(await giftState()).toEqual({ status: 'succeeded', kept: GIFT_CENTS, refunded: 0 });
      expect((await gifts())[0].refunded_at).toBeNull();
      expect(stripe.listRefunds).toHaveBeenCalledWith(expect.objectContaining({ charge: `ch_${tag}` }), {
        stripeAccount: ACCOUNT,
      });
    });

    it('puts back only the refund that failed when another one went through', async () => {
      await payOneTimeGift();
      await attempt(await refund(1_000, PAID_AT + 10));
      await attempt(await refund(3_000, PAID_AT + 11));

      stripeHolds([
        { amount: 1_000, status: 'succeeded' },
        { amount: 2_000, status: 'failed' },
      ]);
      await attempt(await refundFailed(2_000, PAID_AT + 20));
      expect(await giftState()).toEqual({ status: 'succeeded', kept: 9_000, refunded: 1_000 });
    });

    it('puts the refund back once when Stripe reports the failure twice', async () => {
      await payOneTimeGift();
      await attempt(await refund(3_000, PAID_AT + 10));
      stripeHolds([
        { amount: 1_000, status: 'succeeded' },
        { amount: 2_000, status: 'failed' },
      ]);
      await attempt(await refundFailed(2_000, PAID_AT + 20));
      await attempt(await refundFailed(2_000, PAID_AT + 21));
      expect((await giftState()).kept).toBe(9_000);
    });

    it('ignores the earlier refund event when it arrives after the failure', async () => {
      await payOneTimeGift();
      stripeHolds([{ amount: GIFT_CENTS, status: 'failed' }]);
      await attempt(await refundFailed(GIFT_CENTS, PAID_AT + 20));
      expect(await attempt(await refund(GIFT_CENTS, PAID_AT + 10))).toBe('processed');
      expect(await giftState()).toEqual({ status: 'succeeded', kept: GIFT_CENTS, refunded: 0 });
    });

    it('waits for its gift when the gift is not recorded yet', async () => {
      stripeHolds([{ amount: GIFT_CENTS, status: 'failed' }]);
      const failure = await refundFailed(GIFT_CENTS, PAID_AT + 20);
      expect(await attempt(failure)).toBe('pending');

      await payOneTimeGift();
      await attempt(await refund(GIFT_CENTS, PAID_AT + 10));
      expect(await attempt(failure)).toBe('processed');
      expect(await giftState()).toEqual({ status: 'succeeded', kept: GIFT_CENTS, refunded: 0 });
    });

    it('keeps a second refund whose own event arrives after the failure of the first', async () => {
      await payOneTimeGift();
      stripeHolds([
        { amount: 2_000, status: 'failed' },
        { amount: 1_000, status: 'succeeded' },
      ]);
      await attempt(await refundFailed(2_000, PAID_AT + 20));
      await attempt(await refund(3_000, PAID_AT + 10));
      expect(await giftState()).toEqual({ status: 'succeeded', kept: 9_000, refunded: 1_000 });
    });

    it('keeps the part a bank took back', async () => {
      await payOneTimeGift();
      await attempt(await dispute('closed', 'lost', 3_000, PAID_AT + 5));
      await attempt(await refund(7_000, PAID_AT + 10));
      expect(await giftState()).toMatchObject({ status: 'refunded', kept: 0 });
      stripeHolds([{ amount: 7_000, status: 'failed' }]);
      await attempt(await refundFailed(7_000, PAID_AT + 20));
      expect(await giftState()).toEqual({ status: 'succeeded', kept: 7_000, refunded: 3_000 });
    });

    it('is tried again when Stripe does not answer', async () => {
      await payOneTimeGift();
      await attempt(await refund(GIFT_CENTS, PAID_AT + 10));
      stripe.listRefunds.mockRejectedValueOnce(new Error('Stripe is down'));
      const event = await refundFailed(GIFT_CENTS, PAID_AT + 20);
      expect(await attempt(event)).toBe('pending');
      stripeHolds([{ amount: GIFT_CENTS, status: 'failed' }]);
      expect(await attempt(event)).toBe('processed');
      expect((await giftState()).kept).toBe(GIFT_CENTS);
    });
  });

  // ── Item 135 ──────────────────────────────────────────────────────────────

  // Q2: an event can be handled hours later (retries) or days later (an operator's re-queue). The
  // accounting journal files a return by its date, so the date is Stripe's, as for the gift itself.
  describe('a refund or chargeback is dated when Stripe says it happened, not when it was handled', () => {
    const at = (unixSeconds: number): Date => new Date(unixSeconds * 1000);
    const returnDates = async (): Promise<Array<{ amount: number; kind: string; at: Date }>> =>
      (
        await db
          .selectFrom('donation_returns')
          .select(['amount', 'kind', 'created_at'])
          .where('tenant_id', '=', tenantId)
          .orderBy('id')
          .execute()
      ).map((row: { amount: number; kind: string; created_at: Date }) => ({
        amount: Number(row.amount),
        kind: row.kind,
        at: new Date(row.created_at),
      }));

    it('a full refund', async () => {
      await payOneTimeGift();
      await attempt(await refund(GIFT_CENTS, PAID_AT + 100));
      expect(new Date((await gifts())[0].refunded_at)).toEqual(at(PAID_AT + 100));
      expect(await returnDates()).toEqual([{ amount: GIFT_CENTS, kind: 'refund', at: at(PAID_AT + 100) }]);
    });

    it('two partial refunds, each on its own date', async () => {
      await payOneTimeGift();
      await attempt(await refund(1_000, PAID_AT + 100));
      await attempt(await refund(3_000, PAID_AT + 200));
      expect(await returnDates()).toEqual([
        { amount: 1_000, kind: 'refund', at: at(PAID_AT + 100) },
        { amount: 2_000, kind: 'refund', at: at(PAID_AT + 200) },
      ]);
    });

    it('a chargeback that is opened and then won', async () => {
      await payOneTimeGift();
      await attempt(await dispute('created', 'needs_response', GIFT_CENTS, PAID_AT + 100));
      expect(new Date((await gifts())[0].refunded_at)).toEqual(at(PAID_AT + 100));
      await attempt(await dispute('closed', 'won', GIFT_CENTS, PAID_AT + 200));
      expect(await returnDates()).toEqual([
        { amount: GIFT_CENTS, kind: 'chargeback', at: at(PAID_AT + 100) },
        { amount: -GIFT_CENTS, kind: 'chargeback', at: at(PAID_AT + 200) },
      ]);
    });

    it('a chargeback that is lost without its opening event', async () => {
      await payOneTimeGift();
      await attempt(await dispute('closed', 'lost', 3_000, PAID_AT + 200));
      expect(await returnDates()).toEqual([{ amount: 3_000, kind: 'chargeback', at: at(PAID_AT + 200) }]);
    });

    it('a refund that failed at the donor’s bank', async () => {
      await payOneTimeGift();
      await attempt(await refund(GIFT_CENTS, PAID_AT + 100));
      stripe.listRefunds.mockResolvedValue({ data: [{ amount: GIFT_CENTS, status: 'failed' }] });
      await attempt(
        await enqueue(
          'refund.failed',
          { id: `re_${tag}`, amount: GIFT_CENTS, status: 'failed', charge: `ch_${tag}`, payment_intent: `pi_${tag}` },
          PAID_AT + 300,
        ),
      );
      expect(await returnDates()).toEqual([
        { amount: GIFT_CENTS, kind: 'refund', at: at(PAID_AT + 100) },
        { amount: -GIFT_CENTS, kind: 'refund', at: at(PAID_AT + 300) },
      ]);
    });
  });

  describe('changes to the connected Stripe account (M1:FIN-03)', () => {
    const PREVIOUS_ACCOUNT = 'acct_previous';

    async function setSetting(key: string, value: unknown): Promise<void> {
      await db
        .insertInto('settings')
        .values({
          tenant_id: tenantId,
          key,
          value: JSON.stringify(value),
          createdby_id: home.adminId,
          updatedby_id: home.adminId,
        })
        .execute();
    }
    async function storedStatus(): Promise<unknown> {
      const row = await db
        .selectFrom('settings')
        .select('value')
        .where('tenant_id', '=', tenantId)
        .where('key', '=', STRIPE_ACCOUNT_STATUS_KEY)
        .executeTakeFirstOrThrow();
      return row.value;
    }
    const accountEvent = (account: string, enabled: boolean, created: number): Promise<string> =>
      enqueue('account.updated', { id: account, details_submitted: true, charges_enabled: enabled }, created, account);
    const stripeSays = (enabled: boolean): void => {
      stripe.retrieveAccount.mockResolvedValue({ details_submitted: true, charges_enabled: enabled });
    };
    const OPEN = { detailsSubmitted: true, chargesEnabled: true };

    beforeEach(async () => {
      await setSetting(STRIPE_ACCOUNT_ID_KEY, ACCOUNT);
      await setSetting(STRIPE_PREVIOUS_ACCOUNT_IDS_KEY, [PREVIOUS_ACCOUNT]);
      await setSetting(STRIPE_ACCOUNT_STATUS_KEY, OPEN);
    });

    it('control: a change to the current account is stored', async () => {
      stripeSays(false);
      expect(await attempt(await accountEvent(ACCOUNT, false, PAID_AT))).toBe('processed');
      expect(await storedStatus()).toEqual({ detailsSubmitted: true, chargesEnabled: false });
      expect(stripe.retrieveAccount).toHaveBeenCalledWith(ACCOUNT);
    });

    it('an event for the previous account does not switch donations off', async () => {
      stripeSays(false);
      expect(await attempt(await accountEvent(PREVIOUS_ACCOUNT, false, PAID_AT))).toBe('processed');
      expect(await storedStatus()).toEqual(OPEN);
    });

    it('an older event for the current account does not undo a newer one', async () => {
      stripeSays(true);
      await attempt(await accountEvent(ACCOUNT, true, PAID_AT));
      await attempt(await accountEvent(ACCOUNT, false, PAID_AT - 3_600));
      expect(await storedStatus()).toEqual(OPEN);
    });
  });

  // ── Item 237 ──────────────────────────────────────────────────────────────

  describe('the staff notice that a donor cancelled a monthly gift (J1:BG-6)', () => {
    beforeEach(async () => {
      expect(await attempt(await monthlyCheckout(personId))).toBe('processed');
    });

    async function notices(): Promise<number> {
      const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
      return rows.filter((row: any) => row.payload.type === 'notify-donor-pledge-cancelled').length;
    }

    const cancellations: Array<[string, string]> = [
      ['customer.subscription.deleted', 'canceled'],
      ['customer.subscription.updated', 'canceled'],
    ];

    it.each(cancellations)('control: %s queues it once', async (type, status) => {
      const event = await enqueue(type, { id: `sub_${tag}`, status, metadata: { tenantId } }, PAID_AT + 10);
      expect(await attempt(event)).toBe('processed');
      expect((await pledges())[0].status).toBe('cancelled');
      expect(await notices()).toBe(1);
    });

    it.each(cancellations)('%s: the retry queues it when the first attempt could not', async (type, status) => {
      // The database refuses the first notice: it names a workspace that does not exist.
      const queue = (worker as any).enqueuePledgeCancelledNotifications.bind(worker);
      vi.spyOn(worker as any, 'enqueuePledgeCancelledNotifications').mockImplementationOnce((trx: any, rows: any) =>
        queue(
          trx,
          rows.map((row: any) => ({ ...row, tenant_id: rand() })),
        ),
      );
      const event = await enqueue(type, { id: `sub_${tag}`, status, metadata: { tenantId } }, PAID_AT + 10);
      expect(await attempt(event)).toBe('pending');
      // The two writes stand or fall together.
      expect((await pledges())[0].status).toBe('active');
      expect(await attempt(event)).toBe('processed');
      expect((await pledges())[0].status).toBe('cancelled');
      expect(await notices()).toBe(1);
    });
  });
});
