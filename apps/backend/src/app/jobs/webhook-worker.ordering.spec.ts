import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The worker must never reach Stripe's network from here.
const platform = vi.hoisted(() => ({ applicationFeeRefund: vi.fn() }));
vi.mock('../lib/stripe-platform-client', () => ({
  isMockMode: false,
  getStripe: () => ({ applicationFees: { createRefund: platform.applicationFeeRefund } }),
}));
const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/node', () => sentry);

import { sql } from 'kysely';
import { BaseRepository } from '../lib/base.repo';
import { BillingWebhookService } from '../modules/billing/services/billing-webhook.service';
import { DonationsController } from '../modules/donations/controller';
import { DonationsService } from '../modules/donations/services/donations.service';
import { DonationRelatedRepo } from '../modules/donations/repositories/donation-related.repo';
import { DonationsRepo } from '../modules/donations/repositories/donations.repo';
import { dateColumnString } from '../lib/pdf/pdf-common';
import {
  OLD_LAYOUT_API_VERSION,
  oldLayoutInvoice,
  stripeEventFixture,
} from '../lib/test-utils/stripe-invoice-fixtures';
import { WebhookEventWorker, WebhookExecutionTimeoutError, webhookRetryDelayAfterFailureMs } from './webhook-worker';
import { listFailedWebhookEvents, requeueFailedWebhookEvents } from '../lib/jobs/webhook-requeue';
import { STRIPE_EVENT_MAX_ATTEMPTS, webhookRetryDelayMs } from '../lib/jobs/webhook-retry-policy';

/**
 * PAY-1, PAY-6, PAY-11 and N-9 (REVIEW10.md row 16): related Stripe events that arrive in the wrong
 * order, twice, or while something is down. Every claim names its own row, and an event is brought
 * due by moving its `run_at`, so nothing here waits for or depends on real time.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);

const ACCOUNT = 'acct_ordering';
const GIFT_CENTS = 2500;
const CREATED_UNIX = 1_780_000_000;
const HOUR_MS = 3_600_000;

describe('webhook retry schedule', () => {
  it('makes eight attempts, with delays that grow and add up to more than ten hours', () => {
    const delays = Array.from({ length: STRIPE_EVENT_MAX_ATTEMPTS - 1 }, (_, i) => webhookRetryDelayMs(i + 1));
    expect(STRIPE_EVENT_MAX_ATTEMPTS).toBe(8);
    expect(delays).toEqual([...new Set(delays)].sort((a, b) => a - b));
    expect(delays.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(10 * HOUR_MS);
    expect(webhookRetryDelayMs(99)).toBe(6 * HOUR_MS);
  });
});

describe('retry after a handler timeout', () => {
  // The timed-out handler cannot be stopped and may still be running, so the retry waits at least
  // as long as stale-event recovery (30 minutes) instead of the usual 30 seconds.
  it('waits at least 30 minutes after a timeout, and the normal delay after any other failure', () => {
    const timeout = new WebhookExecutionTimeoutError('1', 'checkout.session.completed');
    expect(webhookRetryDelayAfterFailureMs(timeout, 1)).toBe(30 * 60_000);
    expect(webhookRetryDelayAfterFailureMs(timeout, 6)).toBe(webhookRetryDelayMs(6));
    expect(webhookRetryDelayAfterFailureMs(new Error('down'), 1)).toBe(webhookRetryDelayMs(1));
  });
});

describe('WebhookEventWorker — events out of order, repeated, or failing', () => {
  const worker = new WebhookEventWorker();
  const eventIds: string[] = [];
  let tenantId: string;
  let adminId: string;
  let personId: string;
  let suffix: string;
  let subscriptionId: string;
  let invoiceId: string;
  let sessionId: string;
  let paymentIntentId: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    platform.applicationFeeRefund.mockReset();
    sentry.captureException.mockReset();
    vi.spyOn(BillingWebhookService.prototype, 'processWebhookEvent').mockResolvedValue(undefined as any);

    tenantId = rand();
    adminId = rand();
    suffix = Math.random().toString(36).slice(2, 10);
    subscriptionId = `sub_${suffix}`;
    invoiceId = `in_${suffix}`;
    sessionId = `cs_${suffix}`;
    paymentIntentId = `pi_${suffix}`;

    const audit = { createdby_id: adminId, updatedby_id: adminId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Webhook Ordering' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: adminId,
        tenant_id: tenantId,
        email: `ordering-${adminId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...audit,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: adminId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('campaigns')
      .values({ id: rand(), tenant_id: tenantId, admin_id: adminId, name: 'Office', ...audit })
      .execute();
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await db
      .insertInto('persons')
      .values({ tenant_id: tenantId, household_id: household.id, first_name: 'Donor', ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    personId = String(person.id);
  });

  afterEach(async () => {
    if (eventIds.length) await db.deleteFrom('webhook_events').where('id', 'in', eventIds.splice(0)).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'user_activity',
      'donations',
      'donation_pledges',
      'persons',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  // ── Queue helpers ─────────────────────────────────────────────────────────

  async function enqueue(
    type: string,
    object: object,
    opts: { account?: string | null; created?: number } = {},
  ): Promise<string> {
    const account = opts.account === undefined ? ACCOUNT : opts.account;
    const event = {
      ...stripeEventFixture({
        id: `evt_${type}`,
        type,
        apiVersion: OLD_LAYOUT_API_VERSION,
        object,
        ...(account ? { account } : {}),
      }),
      created: opts.created ?? CREATED_UNIX,
    };
    const row = await db
      .insertInto('webhook_events')
      .values({
        tenant_id: account ? tenantId : null,
        stripe_event_id: `evt_${rand()}_${rand()}`,
        type,
        payload: JSON.stringify(event),
        status: 'pending',
        max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
        run_at: new Date(Date.now() - 60_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    eventIds.push(String(row.id));
    return String(row.id);
  }

  async function eventRow(id: string): Promise<any> {
    return db.selectFrom('webhook_events').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

  /** Run one attempt, as if the event's scheduled time had come. */
  async function attempt(id: string, by: WebhookEventWorker = worker): Promise<void> {
    await db
      .updateTable('webhook_events')
      .set({ run_at: new Date(Date.now() - 60_000) })
      .where('id', '=', id)
      .execute();
    await (by as any).processNextEvent(id);
  }

  /** Queued returns of the platform fee. */
  async function feeRefundJobs(): Promise<number> {
    const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    return rows.filter((row: any) => row.payload.type === 'refund-application-fee').length;
  }

  async function exhaust(id: string): Promise<void> {
    for (let i = 0; i < STRIPE_EVENT_MAX_ATTEMPTS; i++) await attempt(id);
  }

  // ── Stripe objects ────────────────────────────────────────────────────────

  const ourSubscriptionMetadata = () => ({ tenantId, personId, monthlyAmount: String(GIFT_CENTS) });

  const enqueueInvoice = (
    opts: { account?: string | null; subscriptionMetadata?: Record<string, string> } = {},
  ): Promise<string> =>
    enqueue(
      'invoice.payment_succeeded',
      oldLayoutInvoice({
        invoiceId,
        subscriptionId,
        paymentIntentId,
        amountPaidCents: GIFT_CENTS,
        subscriptionMetadata: opts.subscriptionMetadata ?? ourSubscriptionMetadata(),
      }),
      opts,
    );

  const enqueueOneTimeCheckout = (metadata: Record<string, unknown> = {}): Promise<string> =>
    enqueue('checkout.session.completed', {
      id: sessionId,
      payment_intent: paymentIntentId,
      metadata: { tenantId, personId, amount: String(GIFT_CENTS), createdBy: adminId, ...metadata },
    });

  const enqueueRecurringCheckout = (metadata: Record<string, unknown> = {}): Promise<string> =>
    enqueue('checkout.session.completed', {
      id: sessionId,
      subscription: subscriptionId,
      customer: 'cus_ordering',
      metadata: { ...ourSubscriptionMetadata(), isRecurring: 'true', createdBy: adminId, ...metadata },
    });

  const enqueueRefund = (charge: Record<string, unknown> = {}): Promise<string> =>
    enqueue('charge.refunded', {
      id: `ch_${suffix}`,
      amount: GIFT_CENTS,
      amount_refunded: GIFT_CENTS,
      refunded: true,
      payment_intent: paymentIntentId,
      application: 'ca_pplcrm',
      application_fee: `fee_${suffix}`,
      ...charge,
    });

  const enqueueDispute = (
    phase: 'created' | 'funds_withdrawn' | 'closed',
    status: string,
    created = CREATED_UNIX,
  ): Promise<string> =>
    enqueue(
      `charge.dispute.${phase}`,
      { id: `dp_${suffix}`, status, charge: `ch_${suffix}`, payment_intent: paymentIntentId },
      { created },
    );

  // ── What was written ──────────────────────────────────────────────────────

  async function gifts(): Promise<Array<{ amount: number; status: string; sessionId: string; createdAt: number }>> {
    const rows = await db.selectFrom('donations').selectAll().where('tenant_id', '=', tenantId).execute();
    return rows.map((r: any) => ({
      amount: Number(r.amount),
      status: String(r.status),
      sessionId: String(r.stripe_session_id),
      createdAt: new Date(r.created_at).getTime(),
    }));
  }

  async function pledgeRows(): Promise<any[]> {
    return db.selectFrom('donation_pledges').selectAll().where('tenant_id', '=', tenantId).execute();
  }

  async function acknowledgementJobs(): Promise<number> {
    const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    return rows
      .map((r: any) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload))
      .filter((p: any) => p.type === 'issue-donation-acknowledgement').length;
  }

  // ── PAY-11 ────────────────────────────────────────────────────────────────

  it('PAY-11: an event that fails seven times is recorded on the eighth attempt', async () => {
    const record = vi.spyOn(DonationsService.prototype, 'recordSuccessfulDonation');
    for (let i = 0; i < 7; i++) record.mockRejectedValueOnce(new Error('database is restarting'));
    const id = await enqueueOneTimeCheckout();

    for (let n = 1; n <= 7; n++) {
      const before = Date.now();
      await attempt(id);
      const row = await eventRow(id);
      expect([row.status, row.attempts, row.error]).toEqual(['pending', n, 'database is restarting']);
      // Same JavaScript clock on both sides, so this holds however slow the run is.
      const runAt = new Date(row.run_at).getTime();
      expect(runAt).toBeGreaterThanOrEqual(before + webhookRetryDelayMs(n));
      expect(runAt).toBeLessThanOrEqual(Date.now() + webhookRetryDelayMs(n));
    }
    expect(await gifts()).toHaveLength(0);

    await attempt(id);
    expect((await eventRow(id)).status).toBe('processed');
    expect(await gifts()).toHaveLength(1);
  });

  it('PAY-11: an event that fails every attempt ends failed, and is dated by the payment when re-queued', async () => {
    const record = vi
      .spyOn(DonationsService.prototype, 'recordSuccessfulDonation')
      .mockRejectedValue(new Error('still down'));
    const id = await enqueueOneTimeCheckout();
    await exhaust(id);
    expect((await eventRow(id)).status).toBe('failed');
    expect((await listFailedWebhookEvents(db)).map((e) => String(e.id))).toContain(id);

    record.mockRestore();
    expect(await requeueFailedWebhookEvents(db, [id])).toEqual([id]);
    expect(await eventRow(id)).toMatchObject({
      status: 'pending',
      attempts: 0,
      max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
    });
    await attempt(id);

    expect((await eventRow(id)).status).toBe('processed');
    expect(await gifts()).toEqual([
      { amount: GIFT_CENTS, status: 'succeeded', sessionId, createdAt: CREATED_UNIX * 1000 },
    ]);
  });

  it('re-queue leaves events alone unless they are failed', async () => {
    const pending = await enqueueOneTimeCheckout();
    const processed = await enqueueOneTimeCheckout();
    await attempt(processed);

    expect(await requeueFailedWebhookEvents(db, [pending, processed])).toEqual([]);
    expect(await requeueFailedWebhookEvents(db, [])).toEqual([]);
    expect((await eventRow(processed)).status).toBe('processed');
  });

  it('a run that no longer holds the event cannot overwrite its outcome', async () => {
    const id = await enqueueOneTimeCheckout();
    // While the handler is busy, another run takes the row over and finishes it.
    vi.spyOn(DonationsService.prototype, 'recordSuccessfulDonation').mockImplementation(async () => {
      await db
        .updateTable('webhook_events')
        .set({ status: 'processed', locked_by: null })
        .where('id', '=', id)
        .execute();
      throw new Error('late failure');
    });
    await attempt(id);
    expect((await eventRow(id)).status).toBe('processed');
  });

  // ── PAY-1 ─────────────────────────────────────────────────────────────────

  it('PAY-1: an invoice before its checkout waits quietly, then records one gift', async () => {
    const invoice = await enqueueInvoice();
    await attempt(invoice);
    const waiting = await eventRow(invoice);
    expect(waiting.status).toBe('pending');
    expect(waiting.error).toContain('Waiting: No pledge');
    expect(sentry.captureException).not.toHaveBeenCalled();

    await attempt(await enqueueRecurringCheckout());
    await attempt(invoice);

    expect(await eventRow(invoice)).toMatchObject({ status: 'processed', error: null });
    expect(await gifts()).toEqual([
      { amount: GIFT_CENTS, status: 'succeeded', sessionId: invoiceId, createdAt: CREATED_UNIX * 1000 },
    ]);

    // The same invoice delivered again records nothing more.
    const again = await enqueueInvoice();
    await attempt(again);
    expect((await eventRow(again)).status).toBe('processed');
    expect(await gifts()).toHaveLength(1);
  });

  it('PAY-1: a platform invoice (a workspace paying for pplCRM) is processed at once', async () => {
    const id = await enqueueInvoice({ account: null });
    await attempt(id);
    expect(await eventRow(id)).toMatchObject({ status: 'processed', attempts: 1, error: null });
  });

  it('PAY-1: an invoice for a subscription pplCRM did not create closes without an alert', async () => {
    const id = await enqueueInvoice({ subscriptionMetadata: { plan: 'gym' } });
    await attempt(id);
    expect((await eventRow(id)).status).toBe('pending');
    for (let n = 2; n <= STRIPE_EVENT_MAX_ATTEMPTS; n++) await attempt(id);

    const row = await eventRow(id);
    expect(row.status).toBe('processed');
    expect(row.error).toContain('Closed without action');
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('PAY-1: an invoice for our own subscription that never finds its pledge ends failed, reported once', async () => {
    const id = await enqueueInvoice();
    await exhaust(id);
    expect((await eventRow(id)).status).toBe('failed');
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
  });

  // ── N-9 ───────────────────────────────────────────────────────────────────

  it('N-9: a refund before its gift waits, then reverses the gift and returns the fee once', async () => {
    const refund = await enqueueRefund();
    await attempt(refund);
    expect((await eventRow(refund)).status).toBe('pending');
    expect(await feeRefundJobs()).toBe(0);

    await attempt(await enqueueOneTimeCheckout());
    await attempt(refund);

    expect((await eventRow(refund)).status).toBe('processed');
    expect((await gifts()).map((g) => g.status)).toEqual(['refunded']);
    expect(await feeRefundJobs()).toBe(1);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('N-9: a refund of a charge pplCRM did not create closes without an alert', async () => {
    const id = await enqueueRefund({ application: null, application_fee: null });
    await exhaust(id);
    expect((await eventRow(id)).status).toBe('processed');
    expect(sentry.captureException).not.toHaveBeenCalled();
    expect(await feeRefundJobs()).toBe(0);
  });

  it('N-9: a refund of our charge that never finds its gift ends failed, and returns the fee once', async () => {
    const id = await enqueueRefund();
    await exhaust(id);
    expect((await eventRow(id)).status).toBe('failed');
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(await feeRefundJobs()).toBe(1);
  });

  it('N-9: a dispute before its gift waits, then marks the gift disputed', async () => {
    const dispute = await enqueueDispute('created', 'needs_response');
    await attempt(dispute);
    expect((await eventRow(dispute)).status).toBe('pending');
    await attempt(await enqueueOneTimeCheckout());
    await attempt(dispute);
    expect((await gifts()).map((g) => g.status)).toEqual(['disputed']);
  });

  for (const [outcome, finalStatus] of [
    ['won', 'succeeded'],
    ['lost', 'refunded'],
  ] as const) {
    it(`N-9: a dispute opened late does not undo its own ${outcome} result`, async () => {
      const opened = await enqueueDispute('created', 'needs_response');
      await attempt(opened); // no gift yet
      await attempt(await enqueueOneTimeCheckout());
      await attempt(await enqueueDispute('closed', outcome, CREATED_UNIX + 100));
      await attempt(opened);

      expect((await eventRow(opened)).status).toBe('processed');
      expect((await gifts()).map((g) => g.status)).toEqual([finalStatus]);
    });
  }

  it('leaves the gift alone for a bank inquiry, and marks it disputed if the bank then takes the money', async () => {
    await attempt(await enqueueOneTimeCheckout());
    const inquiry = await enqueueDispute('created', 'warning_needs_response');
    await attempt(inquiry);
    expect((await eventRow(inquiry)).status).toBe('processed');
    expect((await gifts()).map((g) => g.status)).toEqual(['succeeded']);

    await attempt(await enqueueDispute('funds_withdrawn', 'needs_response', CREATED_UNIX + 50));
    expect((await gifts()).map((g) => g.status)).toEqual(['disputed']);
  });

  it('leaves the gift alone when a bank inquiry is closed', async () => {
    await attempt(await enqueueOneTimeCheckout());
    await attempt(await enqueueDispute('created', 'warning_needs_response'));
    await attempt(await enqueueDispute('closed', 'warning_closed', CREATED_UNIX + 100));
    expect((await gifts()).map((g) => g.status)).toEqual(['succeeded']);
  });

  describe('a chargeback on a gift that was already refunded in full', () => {
    async function giftState(): Promise<Record<string, unknown>> {
      const row = await db
        .selectFrom('donations')
        .select(['status', 'refunded_at', 'kept_amount'])
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();
      return { status: row.status, hasRefundDate: row.refunded_at !== null, kept: Number(row.kept_amount) };
    }
    const REFUNDED = { status: 'refunded', hasRefundDate: true, kept: 0 };

    it.each(['created', 'funds_withdrawn'] as const)(
      'dispute event %s, then won: the gift stays refunded and counts for nothing',
      async (opening) => {
        await attempt(await enqueueOneTimeCheckout());
        await attempt(await enqueueRefund());
        expect(await giftState()).toEqual(REFUNDED);

        const opened = await enqueueDispute(opening, 'needs_response');
        await attempt(opened);
        expect(await giftState()).toEqual(REFUNDED);
        expect((await eventRow(opened)).status).toBe('processed');

        const won = await enqueueDispute('closed', 'won', CREATED_UNIX + 100);
        await attempt(won);
        expect(await giftState()).toEqual(REFUNDED);
        expect((await eventRow(won)).status).toBe('processed');
      },
    );

    /** Save a full refund between an event's first read of the gift and its write. */
    function refundAfterFirstRead(): void {
      const find = DonationsRepo.prototype.findByPaymentIntentOrInvoice;
      vi.spyOn(DonationsRepo.prototype, 'findByPaymentIntentOrInvoice').mockImplementationOnce(async function (
        this: DonationsRepo,
        ...args
      ) {
        const beforeRefund = await find.apply(this, args);
        await db
          .updateTable('donations')
          .set({ status: 'refunded', refunded_at: new Date() })
          .where('tenant_id', '=', tenantId)
          .execute();
        return beforeRefund;
      });
    }

    it('a refund saved while the dispute event is being handled is not overwritten', async () => {
      await attempt(await enqueueOneTimeCheckout());
      refundAfterFirstRead();
      await attempt(await enqueueDispute('created', 'needs_response'));
      expect(await giftState()).toEqual(REFUNDED);
    });

    it('a refund saved while a won dispute is being handled is not overwritten', async () => {
      await attempt(await enqueueOneTimeCheckout());
      await attempt(await enqueueDispute('created', 'needs_response'));
      expect((await giftState())['status']).toBe('disputed');
      refundAfterFirstRead();
      await attempt(await enqueueDispute('closed', 'won', CREATED_UNIX + 100));
      expect(await giftState()).toEqual(REFUNDED);
    });
  });

  describe('subscription events and the pledge they belong to', () => {
    // 16 January 2027, 01:00 UTC, which is the evening of 15 January in Toronto.
    const PERIOD_END_UNIX = Date.UTC(2027, 0, 16, 1) / 1000;
    const PERIOD_END_DAY = '2027-01-15';

    const enqueueSubscription = (
      phase: 'updated' | 'deleted',
      opts: { metadata?: Record<string, string>; created?: number } = {},
    ): Promise<string> =>
      enqueue(
        `customer.subscription.${phase}`,
        {
          id: subscriptionId,
          status: phase === 'deleted' ? 'canceled' : 'active',
          current_period_end: PERIOD_END_UNIX,
          metadata: opts.metadata ?? ourSubscriptionMetadata(),
        },
        { created: opts.created ?? CREATED_UNIX },
      );

    const enqueuePaidInvoice = (id: string, periodEndUnix: number): Promise<string> =>
      enqueue('invoice.payment_succeeded', {
        ...oldLayoutInvoice({ invoiceId: id, subscriptionId, paymentIntentId, amountPaidCents: GIFT_CENTS }),
        lines: { data: [{ period: { start: CREATED_UNIX, end: periodEndUnix } }] },
      });

    const nextBillingDay = async (): Promise<string | null> => {
      const [pledge] = await pledgeRows();
      return pledge.next_billing_date ? dateColumnString(pledge.next_billing_date) : null;
    };

    async function cancelNotices(): Promise<number> {
      const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
      return rows.filter((row: any) => row.payload.type === 'notify-donor-pledge-cancelled').length;
    }

    it('a cancellation before the checkout waits, then cancels the pledge and tells staff once', async () => {
      const deleted = await enqueueSubscription('deleted');
      await attempt(deleted);
      expect((await eventRow(deleted)).status).toBe('pending');

      await attempt(await enqueueRecurringCheckout());
      await attempt(deleted);
      expect((await eventRow(deleted)).status).toBe('processed');
      expect((await pledgeRows()).map((p) => p.status)).toEqual(['cancelled']);
      expect(await cancelNotices()).toBe(1);

      // Another cancellation of the same pledge has nothing left to do.
      const again = await enqueueSubscription('deleted', { created: CREATED_UNIX + 100 });
      await attempt(again);
      expect((await eventRow(again)).status).toBe('processed');
      expect(await cancelNotices()).toBe(1);
    });

    it('an update before the checkout waits, then stores the next payment day', async () => {
      const updated = await enqueueSubscription('updated');
      await attempt(updated);
      expect((await eventRow(updated)).status).toBe('pending');

      await attempt(await enqueueRecurringCheckout());
      await attempt(updated);
      expect((await eventRow(updated)).status).toBe('processed');
      expect(await nextBillingDay()).toBe(PERIOD_END_DAY);
    });

    it.each(['updated', 'deleted'] as const)(
      '%s for one of our monthly gifts ends failed and is reported when the pledge never appears',
      async (phase) => {
        const id = await enqueueSubscription(phase);
        await exhaust(id);
        expect((await eventRow(id)).status).toBe('failed');
        expect(sentry.captureException).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['updated', 'deleted'] as const)(
      '%s for a subscription pplCRM did not create closes without an alert',
      async (phase) => {
        const id = await enqueueSubscription(phase, { metadata: { plan: 'gym' } });
        await attempt(id);
        expect((await eventRow(id)).status).toBe('processed');
        expect(sentry.captureException).not.toHaveBeenCalled();
      },
    );

    it('a paid invoice stores the next payment day, and an older invoice does not move it back', async () => {
      await attempt(await enqueueRecurringCheckout());
      await attempt(await enqueuePaidInvoice(invoiceId, PERIOD_END_UNIX));
      expect(await nextBillingDay()).toBe(PERIOD_END_DAY);

      await attempt(await enqueuePaidInvoice(`${invoiceId}_older`, PERIOD_END_UNIX - 31 * 24 * 3600));
      expect(await gifts()).toHaveLength(2);
      expect(await nextBillingDay()).toBe(PERIOD_END_DAY);
    });
  });

  describe('gifts from a campaign’s donation form', () => {
    let electionId: string;

    beforeEach(async () => {
      const row = await db
        .insertInto('campaigns')
        .values({
          tenant_id: tenantId,
          admin_id: adminId,
          name: 'Ward 4 election',
          kind: 'election',
          createdby_id: adminId,
          updatedby_id: adminId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      electionId = String(row.id);
    });

    const giftCampaigns = async (): Promise<string[]> => {
      const rows = await db.selectFrom('donations').select('campaign_id').where('tenant_id', '=', tenantId).execute();
      return rows.map((r: any) => String(r.campaign_id));
    };

    it('records a one-time gift under the campaign, even one archived since', async () => {
      await db.updateTable('campaigns').set({ status: 'archived' }).where('id', '=', electionId).execute();
      await attempt(await enqueueOneTimeCheckout({ campaignId: electionId }));
      expect(await giftCampaigns()).toEqual([electionId]);
    });

    it('records a monthly gift and its payments under the campaign', async () => {
      await attempt(await enqueueRecurringCheckout({ campaignId: electionId }));
      expect((await pledgeRows()).map((p) => String(p.campaign_id))).toEqual([electionId]);
      await attempt(await enqueueInvoice());
      expect(await giftCampaigns()).toEqual([electionId]);
    });

    it.each(['999999999999', 'not-an-id'])('ignores %j, which is not a campaign of this workspace', async (id) => {
      await attempt(await enqueueOneTimeCheckout({ campaignId: id }));
      const [campaign] = await giftCampaigns();
      expect(campaign).toBeDefined();
      expect(campaign).not.toBe(electionId);
      expect(campaign).not.toBe(id);
    });

    it('records a payment on a monthly gift whose donor was deleted', async () => {
      await attempt(await enqueueRecurringCheckout({ campaignId: electionId }));
      await db.updateTable('donation_pledges').set({ person_id: null }).where('tenant_id', '=', tenantId).execute();
      await attempt(await enqueueInvoice());
      const rows = await db.selectFrom('donations').selectAll().where('tenant_id', '=', tenantId).execute();
      expect(rows).toHaveLength(1);
      expect(rows[0].person_id).toBeNull();
      expect(rows[0].status).toBe('succeeded');
    });
  });

  it('N-9: an unmatched dispute closes quietly, but fails when the event for its gift also failed', async () => {
    const stranger = await enqueueDispute('created', 'needs_response');
    await exhaust(stranger);
    expect((await eventRow(stranger)).status).toBe('processed');

    const checkout = await enqueueOneTimeCheckout();
    await db.updateTable('webhook_events').set({ status: 'failed' }).where('id', '=', checkout).execute();
    const ours = await enqueueDispute('closed', 'lost');
    await exhaust(ours);
    expect((await eventRow(ours)).status).toBe('failed');
  });

  it('a failed instalment retried after the invoice was paid does not mark the pledge past due', async () => {
    await attempt(await enqueueRecurringCheckout());
    await attempt(await enqueueInvoice());
    const failedInvoice = oldLayoutInvoice({ invoiceId, subscriptionId, paymentIntentId, amountPaidCents: 0 });
    await attempt(await enqueue('invoice.payment_failed', failedInvoice, { created: CREATED_UNIX - 100 }));
    expect((await pledgeRows()).map((p) => p.status)).toEqual(['active']);

    await attempt(await enqueue('invoice.payment_failed', failedInvoice, { created: CREATED_UNIX + 100 }));
    expect((await pledgeRows()).map((p) => p.status)).toEqual(['past_due']);
  });

  it('a failed instalment processed after the pledge was cancelled leaves it cancelled', async () => {
    await attempt(await enqueueRecurringCheckout());
    await attempt(await enqueueInvoice());
    await attempt(await enqueue('customer.subscription.deleted', { id: subscriptionId, status: 'canceled' }));
    expect((await pledgeRows()).map((p) => p.status)).toEqual(['cancelled']);

    const failedInvoice = oldLayoutInvoice({ invoiceId, subscriptionId, paymentIntentId, amountPaidCents: 0 });
    const failed = await enqueue('invoice.payment_failed', failedInvoice, { created: CREATED_UNIX + 100 });
    await attempt(failed);
    expect((await eventRow(failed)).status).toBe('processed');
    expect((await pledgeRows()).map((p) => p.status)).toEqual(['cancelled']);
  });

  it('a failed instalment does not move an unpaid pledge back to past due', async () => {
    await attempt(await enqueueRecurringCheckout());
    await db.updateTable('donation_pledges').set({ status: 'unpaid' }).where('tenant_id', '=', tenantId).execute();
    const failedInvoice = oldLayoutInvoice({ invoiceId, subscriptionId, paymentIntentId, amountPaidCents: 0 });
    await attempt(await enqueue('invoice.payment_failed', failedInvoice, { created: CREATED_UNIX + 100 }));
    expect((await pledgeRows()).map((p) => p.status)).toEqual(['unpaid']);
  });

  it('a handler timeout reschedules the event past the stale-recovery window', async () => {
    vi.spyOn(DonationsService.prototype, 'recordSuccessfulDonation').mockRejectedValueOnce(
      new WebhookExecutionTimeoutError('x', 'checkout.session.completed'),
    );
    const id = await enqueueOneTimeCheckout();
    const before = Date.now();
    await attempt(id);
    const row = await eventRow(id);
    expect(row.status).toBe('pending');
    expect(new Date(row.run_at).getTime()).toBeGreaterThanOrEqual(before + 30 * 60_000);
  });

  // A failed statement aborts a Postgres transaction, so a caught error in the activity insert
  // used to make COMMIT roll back the gift, refund or chargeback while the event ended processed.
  describe('when the activity entry cannot be written', () => {
    beforeEach(() => {
      vi.spyOn(DonationRelatedRepo.prototype, 'insertGiftActivity').mockImplementation(async (_input, trx) => {
        // A real database error on the caller's transaction, not a thrown JavaScript error.
        await sql`SELECT 1 / 0`.execute(trx ?? db);
      });
    });

    it('the gift and its acknowledgement are still recorded', async () => {
      const id = await enqueueOneTimeCheckout();
      await attempt(id);
      expect((await eventRow(id)).status).toBe('processed');
      expect((await gifts()).map((g) => g.status)).toEqual(['succeeded']);
      expect(await acknowledgementJobs()).toBe(1);
    });

    it('a refund still reverses the gift', async () => {
      await attempt(await enqueueOneTimeCheckout());
      const refund = await enqueueRefund();
      await attempt(refund);
      expect((await eventRow(refund)).status).toBe('processed');
      expect((await gifts()).map((g) => g.status)).toEqual(['refunded']);
    });

    it('a chargeback still marks the gift disputed, and a won one restores it', async () => {
      await attempt(await enqueueOneTimeCheckout());
      await attempt(await enqueueDispute('created', 'needs_response'));
      expect((await gifts()).map((g) => g.status)).toEqual(['disputed']);
      await attempt(await enqueueDispute('closed', 'won', CREATED_UNIX + 100));
      expect((await gifts()).map((g) => g.status)).toEqual(['succeeded']);
    });
  });

  // ── PAY-6 ─────────────────────────────────────────────────────────────────

  it('PAY-6: a checkout the confirmation page already recorded ends processed, with one gift', async () => {
    const controller = new DonationsController();
    const confirmed = await controller.recordSuccessfulDonation(
      tenantId,
      personId,
      GIFT_CENTS,
      sessionId,
      'ON',
      'CA',
      adminId,
    );
    const id = await enqueueOneTimeCheckout();
    await attempt(id);

    expect(await eventRow(id)).toMatchObject({ status: 'processed', attempts: 1, error: null });
    expect(await gifts()).toHaveLength(1);
    expect(await acknowledgementJobs()).toBe(1);

    // The other way round: the page finds the recorded gift and returns it.
    const second = await controller.recordSuccessfulDonation(
      tenantId,
      personId,
      GIFT_CENTS,
      sessionId,
      'ON',
      'CA',
      adminId,
    );
    expect(String(second.id)).toBe(String(confirmed.id));
  });

  it('PAY-6: two workers on the same one-time checkout record it once and both succeed', async () => {
    const ids = [await enqueueOneTimeCheckout(), await enqueueOneTimeCheckout()];
    await Promise.all(ids.map((id) => attempt(id, new WebhookEventWorker())));
    for (const id of ids) expect(await eventRow(id)).toMatchObject({ status: 'processed', attempts: 1 });
    expect(await gifts()).toHaveLength(1);
    expect(await acknowledgementJobs()).toBe(1);
  });

  it('PAY-6: two workers on the same recurring checkout, then the same invoice, record each once', async () => {
    const checkouts = [await enqueueRecurringCheckout(), await enqueueRecurringCheckout()];
    await Promise.all(checkouts.map((id) => attempt(id, new WebhookEventWorker())));
    expect(await pledgeRows()).toHaveLength(1);

    const invoices = [await enqueueInvoice(), await enqueueInvoice()];
    await Promise.all(invoices.map((id) => attempt(id, new WebhookEventWorker())));
    for (const id of [...checkouts, ...invoices]) {
      expect(await eventRow(id)).toMatchObject({ status: 'processed', attempts: 1 });
    }
    expect(await gifts()).toHaveLength(1);
    expect(await acknowledgementJobs()).toBe(1);
  });

  it('PAY-6: a session id already recorded by another workspace is an error, not a success', async () => {
    const id = await enqueueOneTimeCheckout();
    const otherTenant = rand();
    await db.insertInto('tenants').values({ id: otherTenant, name: 'Other Workspace' }).execute();
    try {
      const { admin_id } = await db
        .selectFrom('campaigns')
        .select('admin_id')
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();
      const campaign = await db
        .insertInto('campaigns')
        .values({
          tenant_id: otherTenant,
          admin_id,
          name: 'Other campaign',
          createdby_id: admin_id,
          updatedby_id: admin_id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('donations')
        .values({
          tenant_id: otherTenant,
          campaign_id: campaign.id,
          amount: 1,
          status: 'succeeded',
          stripe_session_id: sessionId,
        })
        .execute();
      await attempt(id);
      expect((await eventRow(id)).status).toBe('pending');
      expect(await gifts()).toHaveLength(0);
    } finally {
      await db.deleteFrom('donations').where('tenant_id', '=', otherTenant).execute();
      await db.deleteFrom('campaigns').where('tenant_id', '=', otherTenant).execute();
      await db.deleteFrom('tenants').where('id', '=', otherTenant).execute();
    }
  });
});
