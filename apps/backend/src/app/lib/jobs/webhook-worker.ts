import * as Sentry from '@sentry/node';
import { Client } from 'pg';
import type { Transaction, Updateable } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { BillingWebhookService } from '../../modules/billing/services/billing-webhook.service';
import { WebhookEventsRepo } from '../../modules/billing/repositories/webhook-events.repo';
import { mapStripeBillingAddress } from '../../modules/donations/controller';
import { DonationsService, type DisputeReport } from '../../modules/donations/services/donations.service';
import { refreshAccountStatusAfterChange, updateCachedAccountStatus } from '../../modules/donations/stripe-connect';
import { sql } from 'kysely';
import { isMockMode } from '../stripe-platform-client';
import { enqueueApplicationFeeRefund } from './application-fee-queue';
import { isStaleStripeEvent } from './stripe-event-order';
import {
  chargeOwner,
  hasUnfinishedGiftEvent,
  invoiceSubscriptionOwner,
  isPledgeSubscription,
} from './stripe-event-owner';
import {
  chargeInvoiceId,
  fetchInvoicePaymentIntentId,
  invoicePeriodEndUnix,
  invoiceSubscriptionId,
  readInvoicePaymentIntent,
} from './stripe-invoice-shape';
import { fetchRefundedCents } from './stripe-refunds';
import { webhookRetryDelayMs } from './webhook-retry-policy';
import { logger } from '../../logger';
import { DB_KEEPALIVE_INITIAL_DELAY_MS } from '../db-pool-errors';
import { torontoDateString } from '../pdf/pdf-common';
import { runAcrossTenants } from '../tenant-context';

// A 'processing' webhook event whose lock is older than this is treated as abandoned (its worker
// crashed between claim and completion — OOM, SIGKILL, container replacement mid-deploy). Without a
// reclaim the event wedges in 'processing' forever, so a donor is charged but no donation is ever
// recorded (or a plan is never activated / a refund never reverses) until someone edits the row by hand.
const STALE_EVENT_THRESHOLD_MS = 30 * 60 * 1000;
const STALE_EVENT_RECOVERY_INTERVAL_MS = 5 * 60 * 1000;
/** Refresh `locked_at` well inside STALE_EVENT_THRESHOLD_MS so a live event never looks stale. */
const WEBHOOK_HEARTBEAT_MS = 5 * 60 * 1000;
/**
 * Wall-clock cap per event. Comfortably above any real Stripe handler (the slowest do a handful of
 * API calls plus DB writes) and well under STALE_EVENT_THRESHOLD_MS, so a wedged handler fails and
 * retries through the normal path rather than being reclaimed underneath itself.
 */
const WEBHOOK_TIMEOUT_MS = 2 * 60 * 1000;
/** Longest stop() waits for in-flight events before continuing shutdown; matches the job worker. */
const SHUTDOWN_DRAIN_DEADLINE_MS = 15_000;

/** Pledge statuses a failed invoice may move to 'past_due' (see the invoice.payment_failed branch). */
const PAST_DUE_FROM_STATUSES = ['active'] as const;

/**
 * The handler ran past WEBHOOK_TIMEOUT_MS. The promise race stops waiting for it, but nothing can
 * stop the handler itself, so it may still be sending emails or starting automations.
 */
export class WebhookExecutionTimeoutError extends Error {
  constructor(eventId: string, type: string) {
    super(`Webhook event ${eventId} (${type}) timed out after ${WEBHOOK_TIMEOUT_MS}ms`);
    this.name = 'WebhookExecutionTimeoutError';
  }
}

/**
 * When to try an event again after a failed attempt. After a timeout the first run may still be
 * going, so the retry waits at least as long as stale-event recovery would (the same rule the job
 * worker applies to JobExecutionTimeoutError); the normal 30-second first retry could otherwise run
 * the handler a second time alongside it and send its emails or automations twice.
 */
export function webhookRetryDelayAfterFailureMs(err: unknown, attempt: number): number {
  const delayMs = webhookRetryDelayMs(attempt);
  return err instanceof WebhookExecutionTimeoutError ? Math.max(delayMs, STALE_EVENT_THRESHOLD_MS) : delayMs;
}

/**
 * A connected-account event that refers to a pledge or a gift we do not hold (yet). Stripe does not
 * guarantee delivery order, so the event is tried again later. `isProblem` decides how it ends if no
 * match ever appears: true fails the event and alerts the operator, false closes it without an alert.
 */
interface UnmatchedEvent {
  reason: string;
  isProblem: boolean;
}

/**
 * When Stripe created the event, used as the gift date. An event can be recorded hours after the
 * payment (retries) or days after (an operator re-queue), and the gift date decides the receipt
 * year. Undefined (the column default, now) when the payload has no usable value.
 */
function stripeEventDate(createdUnix: unknown): Date | undefined {
  const createdMs = Number(createdUnix) * 1000;
  return createdMs > 0 && createdMs <= Date.now() ? new Date(createdMs) : undefined;
}

/** The campaign whose donation form started this checkout, or null for one started any other way. */
function metadataCampaignId(session: { metadata?: { campaignId?: unknown } | null }): string | null {
  return session.metadata?.campaignId ? String(session.metadata.campaignId) : null;
}

/** The chargeback an event is about, and how much of the payment it covers. */
function disputeReport(dispute: { id?: unknown; amount?: unknown; currency?: unknown }): DisputeReport {
  const cents = Number(dispute.amount);
  return {
    id: String(dispute.id),
    amountCents: Number.isInteger(cents) && cents > 0 ? cents : null,
    currency: typeof dispute.currency === 'string' ? dispute.currency : null,
  };
}

/** Stripe's dispute statuses for a bank's inquiry: warning_needs_response, _under_review, _closed. */
const DISPUTE_INQUIRY_STATUS_PREFIX = 'warning_';

export class WebhookEventWorker {
  private isRunning = false;
  private timer: NodeJS.Timeout | null = null;
  /** True while a runPollCycle() is executing — enforces the single-poll-loop invariant. */
  private cycleInFlight = false;
  /** A wake arrived mid-cycle; re-poll immediately when the in-flight cycle finishes. */
  private pollAgainAfterCycle = false;
  private activeJobsCount = 0;
  private shutdownResolver: (() => void) | null = null;
  private pgClient: Client | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private recoveryInterval: NodeJS.Timeout | null = null;

  private readonly webhookEventsRepo = new WebhookEventsRepo();
  private readonly db = this.webhookEventsRepo.db; // Kysely DB instance

  public start() {
    if (this.isRunning) return;
    this.isRunning = true;
    logger.info('Webhook Event Worker started.');
    // Stripe events are matched to records by ids that are unique across workspaces, and billing events
    // name no workspace, so this worker is not limited to one. Its writes name the record's workspace.
    runAcrossTenants(() => this.startLoops());
  }

  private startLoops(): void {
    void this.setupListener();

    // Reclaim events abandoned in 'processing' by a crashed worker, on startup and every 5 minutes.
    this.recoverStaleEvents().catch((err) =>
      logger.error({ err }, 'Failed to recover stale webhook events on startup'),
    );
    this.recoveryInterval = setInterval(() => {
      this.recoverStaleEvents().catch((err) => logger.error({ err }, 'Failed to recover stale webhook events'));
    }, STALE_EVENT_RECOVERY_INTERVAL_MS);

    this.poll();
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.recoveryInterval) {
      clearInterval(this.recoveryInterval);
      this.recoveryInterval = null;
    }
    if (this.pgClient) {
      try {
        await this.pgClient.end();
      } catch (err) {
        logger.error({ err }, 'Error closing Postgres listener client on shutdown');
      }
      this.pgClient = null;
    }

    if (this.activeJobsCount > 0) {
      logger.info(
        `Webhook Event Worker: Waiting for ${this.activeJobsCount} active events to process before shutting down...`,
      );
      const drained = new Promise<void>((resolve) => {
        this.shutdownResolver = resolve;
      });

      // Wait for a clean drain, but only up to the deadline. main.ts awaits this stop() BEFORE
      // closing the HTTP server, so a wedged handler with no deadline would block the whole
      // graceful shutdown until shutdown.ts force-exits, killing in-flight HTTP requests too.
      // Events still 'processing' past the deadline are reclaimed by stale-event recovery.
      let deadlineTimer: NodeJS.Timeout | undefined;
      const drainedInTime = await Promise.race([
        drained.then(() => true),
        new Promise<boolean>((resolve) => {
          deadlineTimer = setTimeout(() => resolve(false), SHUTDOWN_DRAIN_DEADLINE_MS);
          if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();
        }),
      ]);
      if (deadlineTimer) clearTimeout(deadlineTimer);

      if (!drainedInTime) {
        logger.warn(
          `Webhook Event Worker: ${this.activeJobsCount} events still processing at the drain deadline; continuing shutdown`,
        );
      }
    }
    logger.info('Webhook Event Worker stopped.');
  }

  private async setupListener() {
    if (!this.isRunning) return;
    try {
      // N-6: TCP keep-alive, so a LISTEN connection the network dropped without closing is detected
      // and the 'error'/'end' listeners below reconnect it.
      this.pgClient = new Client({
        ...env.db,
        keepAlive: true,
        keepAliveInitialDelayMillis: DB_KEEPALIVE_INITIAL_DELAY_MS,
      });
      await this.pgClient.connect();

      this.pgClient.on('notification', (msg) => {
        if (msg.channel === 'webhook_events_channel') {
          logger.debug('Webhook Event Worker received notify, waking up...');
          this.wakeUp();
        }
      });

      this.pgClient.on('error', (err) => {
        logger.error({ err }, 'Postgres listener client error');
        this.reconnectListener();
      });

      this.pgClient.on('end', () => {
        logger.warn('Postgres listener connection closed');
        this.reconnectListener();
      });

      await this.pgClient.query('LISTEN webhook_events_channel');
      logger.info('Listening for webhook_events notifications');
    } catch (err) {
      logger.error({ err }, 'Failed to setup Postgres listener');
      this.reconnectListener();
    }
  }

  private reconnectListener() {
    if (this.pgClient) {
      this.pgClient.end().catch(() => {
        /* noop */
      });
      this.pgClient = null;
    }
    if (!this.isRunning) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      void this.setupListener();
    }, 5000);
  }

  private wakeUp() {
    // A NOTIFY that lands while a cycle is in flight must NOT start a second concurrent cycle:
    // each concurrent cycle's finally block schedules its own timer, and every mid-cycle NOTIFY
    // would add another permanent poll loop. Coalesce into "poll again as soon as this cycle
    // finishes" instead (same coalescing idea as BackgroundJobWorker.scheduleDrain).
    if (this.cycleInFlight) {
      this.pollAgainAfterCycle = true;
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.poll();
  }

  private poll() {
    if (!this.isRunning) return;
    // Replace any pending timer, never stack a second live one.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.runPollCycle();
    }, 0);
  }

  private async runPollCycle(): Promise<void> {
    // A timer can fire in the same tick as a wakeUp()-scheduled poll; if a cycle is already in
    // flight, record that another poll was wanted and let that cycle's finally block handle it.
    if (this.cycleInFlight) {
      this.pollAgainAfterCycle = true;
      return;
    }
    this.cycleInFlight = true;
    let processedAnEvent = false;
    try {
      this.activeJobsCount++;
      processedAnEvent = await runAcrossTenants(() => this.processNextEvent());
    } catch (err) {
      logger.error({ err }, 'Error in webhook event worker poll cycle');
    } finally {
      this.activeJobsCount--;
      this.cycleInFlight = false;

      // If shutdown was requested and no active jobs remain, resolve the stop() promise
      if (!this.isRunning && this.activeJobsCount === 0 && this.shutdownResolver) {
        this.shutdownResolver();
      } else {
        // A wake that arrived mid-cycle re-polls immediately (0ms). Otherwise poll again quickly
        // (10ms) if an event was processed to drain the queue, or back off to 30 seconds.
        const wakeRequested = this.pollAgainAfterCycle;
        this.pollAgainAfterCycle = false;
        const delay = wakeRequested ? 0 : processedAnEvent ? 10 : 30000;
        this.pollWithDelay(delay);
      }
    }
  }

  private pollWithDelay(ms: number) {
    if (!this.isRunning) return;
    // Replace any pending timer, never stack a second live one.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poll(), ms);
  }

  /**
   * `claimEventId` narrows the claim to one specific row — used only by tests, which run in
   * parallel spec files sharing one Postgres queue and must never steal each other's pending rows.
   * Production polling always claims the oldest pending event (no argument).
   */
  private async processNextEvent(claimEventId?: string): Promise<boolean> {
    const workerId = `webhook-worker-${process.pid}-${Math.random().toString(36).slice(2, 9)}`;

    // Try to find and lock a webhook event using SKIP LOCKED
    const eventRecord = await this.db.transaction().execute(async (trx: Transaction<Models>) => {
      let claimQuery = trx
        .selectFrom('webhook_events')
        .selectAll()
        .where('status', '=', 'pending')
        .where('run_at', '<=', new Date())
        .orderBy('id', 'asc')
        .limit(1);
      if (claimEventId !== undefined) {
        claimQuery = claimQuery.where('id', '=', claimEventId);
      }
      const pendingEvent = await claimQuery.forUpdate().skipLocked().executeTakeFirst();

      if (!pendingEvent) return null;

      const updatedEvent = await trx
        .updateTable('webhook_events')
        .set({
          status: 'processing',
          locked_at: new Date(),
          locked_by: workerId,
          attempts: Number(pendingEvent.attempts || 0) + 1,
          updated_at: new Date(),
        })
        .where('id', '=', pendingEvent.id)
        .returningAll()
        .executeTakeFirst();

      return updatedEvent;
    });

    if (!eventRecord) return false;

    logger.info(
      { webhookEventId: eventRecord.id, stripeEventId: eventRecord.stripe_event_id, type: eventRecord.type },
      'Processing webhook event',
    );

    const attempts = Number(eventRecord.attempts || 0);
    const maxAttempts = Number(eventRecord.max_attempts || 3);
    const isLastAttempt = attempts >= maxAttempts;

    const payload = typeof eventRecord.payload === 'string' ? JSON.parse(eventRecord.payload) : eventRecord.payload;

    // Keep this event's lock fresh while it runs. Without it, recoverStaleEvents reclaims a
    // still-running event after STALE_EVENT_THRESHOLD_MS and a second pass processes the same Stripe event
    // concurrently. `donations_stripe_session_id_key` saves the donation path, but the billing
    // handler's subscription/plan mutations have no such guard. Same shape as BackgroundJobWorker.
    const heartbeat = setInterval(() => {
      void this.db
        .updateTable('webhook_events')
        .set({ locked_at: new Date(), updated_at: new Date() })
        .where('id', '=', eventRecord.id)
        .where('status', '=', 'processing')
        .where('locked_by', '=', workerId)
        .execute()
        .catch((err) => logger.error({ err, webhookEventId: eventRecord.id }, 'Webhook heartbeat failed'));
    }, WEBHOOK_HEARTBEAT_MS);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    // Wall-clock cap. This worker processes serially, so one wedged handler (a hung Stripe call)
    // blocked every other webhook indefinitely; the heartbeat above would keep it looking healthy
    // forever. Racing against a timer is what makes that recoverable.
    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        (async () => {
          const stripeObj = payload.data?.object;
          const eventType: string = payload.type;
          let unmatched: UnmatchedEvent | null = null;

          // Helper to resolve an admin userId for the tenant
          const resolveUserId = async (tenantId: string, metaUserId: string | null): Promise<string> => {
            if (metaUserId) return metaUserId;
            const tenantRow = await this.db
              .selectFrom('tenants')
              .select('admin_id')
              .where('id', '=', tenantId)
              .executeTakeFirst();
            if (!tenantRow?.admin_id) throw new Error(`Tenant ${tenantId} has no admin_id.`);
            return String(tenantRow.admin_id);
          };

          /**
           * The only trustworthy owner of a Connect event is `eventRecord.tenant_id`, which the
           * ingest route resolved from `event.account` -> the connected account -> the tenant that
           * owns it (donations-webhook.route.ts). Session `metadata` is set by whoever created the
           * Checkout Session, so a tenant with their own connected account could otherwise point
           * `metadata.tenantId` at a victim and have the donation written into that tenant's
           * financial records. The refund/dispute branches below already use eventRecord.tenant_id;
           * this makes the checkout branches consistent with them.
           *
           * In mock mode the ingest route derives eventRecord.tenant_id from the same metadata, so
           * the check is a no-op there rather than needing an exemption.
           */
          const donationTenantId = (): string => {
            if (!eventRecord.tenant_id) {
              throw new Error(`Stripe event ${eventRecord.id} has no resolved tenant; refusing to write a donation.`);
            }
            const trusted = String(eventRecord.tenant_id);
            const claimed = stripeObj?.metadata?.tenantId ? String(stripeObj.metadata.tenantId) : null;
            if (claimed && claimed !== trusted) {
              logger.error(
                { eventId: eventRecord.id, trustedTenantId: trusted, claimedTenantId: claimed },
                'Stripe session metadata claims a different tenant than the connected account owns; rejecting',
              );
              throw new Error(`Stripe event ${eventRecord.id} metadata tenant does not match the connected account.`);
            }
            return trusted;
          };

          // Stripe Connect events (donations) carry the connected account id; platform-account events
          // (billing) never do. This is the billing/donations discriminator — a Connect event must
          // never fall through to the BillingController.
          const isConnectEvent = typeof payload?.account === 'string' && payload.account.length > 0;
          const isAccountUpdated = eventType === 'account.updated';

          const isOneTimeDonation =
            eventType === 'checkout.session.completed' &&
            stripeObj?.metadata?.personId &&
            stripeObj?.metadata?.isRecurring !== 'true';
          const isRecurringCheckoutComplete =
            eventType === 'checkout.session.completed' &&
            stripeObj?.metadata?.personId &&
            stripeObj?.metadata?.isRecurring === 'true';
          // The subscription id sits in a different place on an invoice depending on the API version
          // of the webhook endpoint that delivered it — see stripe-invoice-shape.ts. Null for any
          // event whose object is not a subscription invoice.
          const invoiceSubscription = invoiceSubscriptionId(stripeObj);
          const isInvoicePaid = eventType === 'invoice.payment_succeeded' && invoiceSubscription !== null;
          // `customer.subscription.updated/deleted` and `invoice.payment_failed` are emitted for BOTH a
          // donation pledge (on the connected account) AND a tenant's own billing subscription (on the
          // platform account). Only the connected-account variant belongs to the donation branches below.
          // Gate them on isConnectEvent so the platform variant falls through to BillingController — without
          // this, a failed renewal never triggers a payment hold and a Stripe-side cancellation never
          // downgrades the tenant (the billing handlers become unreachable via webhook).
          const isSubscriptionUpdated = isConnectEvent && eventType === 'customer.subscription.updated';
          const isSubscriptionDeleted = isConnectEvent && eventType === 'customer.subscription.deleted';
          const isInvoiceFailed =
            isConnectEvent && eventType === 'invoice.payment_failed' && invoiceSubscription !== null;
          const isChargeRefunded = eventType === 'charge.refunded';
          // The bank rejected a refund, so the money is back with the workspace. Stripe is asked what is
          // still refunded; mock mode has no Stripe to ask.
          const isRefundFailed = isConnectEvent && !isMockMode && eventType === 'refund.failed';
          // A bank's question about a payment (status `warning_*`) also arrives as a dispute. No money
          // is taken, so the gift and its receipt stand. If the bank turns it into a chargeback, the
          // money is taken and `charge.dispute.funds_withdrawn` follows for the same dispute.
          const isDisputeInquiry = String(stripeObj?.status ?? '').startsWith(DISPUTE_INQUIRY_STATUS_PREFIX);
          const isDisputeOpened =
            (eventType === 'charge.dispute.created' && !isDisputeInquiry) ||
            eventType === 'charge.dispute.funds_withdrawn';
          const isDisputeClosed = eventType === 'charge.dispute.closed';

          // An OLDER event can run after a newer one for the same Stripe object was already
          // processed (Stripe redelivers, and this worker reschedules for hours); applying it would
          // roll state back to a stale snapshot. Covers subscription changes, a failed invoice that
          // has since been paid, and a dispute that has since been closed. This one check covers
          // BOTH the Connect branches below AND the platform billing fall-through, because the
          // BillingController's webhook handler is only ever invoked from here.
          const isStaleEvent = stripeObj?.id
            ? await isStaleStripeEvent(this.db, {
                stripeEventId: String(payload.id ?? eventRecord.stripe_event_id),
                eventType,
                objectId: String(stripeObj.id),
                createdUnix: Number(payload.created),
                tenantId: eventRecord.tenant_id ? String(eventRecord.tenant_id) : null,
              })
            : false;

          if (isStaleEvent) {
            // Acknowledged without action — the newer, already-processed event's state stands.
            // (The skip is logged at info level by isStaleStripeEvent.)
          } else if (isAccountUpdated && eventRecord.tenant_id) {
            // Connect onboarding progress: cache details_submitted / charges_enabled — this is what
            // flips the tenant's "charges enabled" gate on after they finish Stripe-hosted onboarding.
            const tenantId = String(eventRecord.tenant_id);
            const userId = await resolveUserId(tenantId, null);
            if (isConnectEvent && !isMockMode) {
              await refreshAccountStatusAfterChange(tenantId, userId, String(payload.account));
            } else {
              // Mock mode has no Stripe to ask, so the event is the only source.
              await updateCachedAccountStatus(tenantId, userId, {
                detailsSubmitted: stripeObj?.details_submitted === true,
                chargesEnabled: stripeObj?.charges_enabled === true,
              });
            }
          } else if (isOneTimeDonation) {
            // Standard one-time donation via checkout.session.completed
            const donations = new DonationsService();
            const tenantId = donationTenantId();
            // `metadata.personId` is chosen by whoever created the session, like the tenant above.
            const personId = await donations.resolvePaidDonor(tenantId, String(stripeObj.metadata.personId));
            const amountCents = Number(stripeObj.metadata.amount);
            const province = String(stripeObj.metadata.residencyProvince || '');
            const country = String(stripeObj.metadata.residencyCountry || '');
            const sessionId = String(stripeObj.id);
            const paymentIntentId = stripeObj.payment_intent ? String(stripeObj.payment_intent) : null;
            const createdBy = await resolveUserId(tenantId, stripeObj.metadata.createdBy || null);

            await donations.recordSuccessfulDonation(
              tenantId,
              personId,
              amountCents,
              sessionId,
              province,
              country,
              createdBy,
              undefined,
              'card',
              undefined,
              paymentIntentId,
              mapStripeBillingAddress(stripeObj.customer_details?.address),
              stripeEventDate(payload.created),
              stripeObj.currency,
              metadataCampaignId(stripeObj),
              stripeObj.customer_details ?? undefined,
              stripeObj.metadata.formMailJobId,
              stripeObj.metadata.formId,
            );
          } else if (isRecurringCheckoutComplete) {
            // Subscription checkout completed — create the pledge record.
            // The first invoice payment is handled separately by invoice.payment_succeeded.
            const donations = new DonationsService();
            const tenantId = donationTenantId();
            // `metadata.personId` is chosen by whoever created the session, like the tenant above.
            const personId = await donations.resolvePaidDonor(tenantId, String(stripeObj.metadata.personId));
            const monthlyAmountCents = Number(stripeObj.metadata.monthlyAmount);
            const province = String(stripeObj.metadata.residencyProvince || '');
            const country = String(stripeObj.metadata.residencyCountry || '');
            const createdBy = await resolveUserId(tenantId, stripeObj.metadata.createdBy || null);
            const subscriptionId = String(stripeObj.subscription || '');
            const customerId = stripeObj.customer ? String(stripeObj.customer) : null;

            if (subscriptionId) {
              await donations.recordNewPledge(
                tenantId,
                personId,
                monthlyAmountCents,
                subscriptionId,
                customerId,
                province,
                country,
                createdBy,
                undefined,
                stripeObj.currency,
                metadataCampaignId(stripeObj),
                stripeObj.customer_details ?? undefined,
                stripeObj.metadata.formMailJobId,
                stripeObj.metadata.formId,
              );
            }
          } else if (isInvoicePaid) {
            // A subscription invoice was paid — record it as a donation installment.
            const donations = new DonationsService();
            const subscriptionId = invoiceSubscription;
            const invoiceId = String(stripeObj.id);
            const amountPaidCents = Number(stripeObj.amount_paid || 0);

            // NOTE: unscoped by design — invoice.payment_succeeded is not Connect-gated, so
            // eventRecord.tenant_id may be null here (a platform billing invoice finds no pledge
            // and falls through). stripe_subscription_id is globally unique
            // (donation_pledges_stripe_subscription_id_key), and every write below is scoped by
            // the pledge row's own tenant_id.
            // eslint-disable-next-line local/no-unscoped-db-query
            const pledge = await this.db
              .selectFrom('donation_pledges')
              .selectAll()
              .where('stripe_subscription_id', '=', subscriptionId)
              .executeTakeFirst();

            if (pledge && amountPaidCents > 0) {
              // Avoid duplicate recording (invoice id as session id key)
              // NOTE: unscoped by design — dedupe probe keyed on the globally-unique Stripe
              // invoice id (donations_stripe_session_id_key UNIQUE); reads only the row id.
              // eslint-disable-next-line local/no-unscoped-db-query
              const alreadyRecorded = await this.db
                .selectFrom('donations')
                .select('id')
                .where('stripe_session_id', '=', invoiceId)
                .executeTakeFirst();

              if (!alreadyRecorded) {
                const createdBy = await resolveUserId(String(pledge.tenant_id), null);
                // An old-layout invoice names its payment intent. A new-layout one does not, so ask
                // Stripe once, on the connected account that owns the invoice. This sits after the
                // already-recorded check, so a redelivered event makes no Stripe call, and a failed
                // lookup throws before anything is written so the event retries: a gift stored
                // without its payment intent could not be matched by a later new-layout refund.
                // Mock mode has no Stripe to ask, so there it records the gift without one.
                const paymentIntentRead = readInvoicePaymentIntent(stripeObj);
                let invoicePaymentIntentId: string | null = null;
                if (paymentIntentRead.source === 'in-payload') {
                  invoicePaymentIntentId = paymentIntentRead.paymentIntentId;
                } else if (isConnectEvent && !isMockMode) {
                  invoicePaymentIntentId = await fetchInvoicePaymentIntentId(invoiceId, String(payload.account));
                }
                await donations.recordSuccessfulDonation(
                  String(pledge.tenant_id),
                  // Null when the donor's record is gone: the card was still charged, so the gift is
                  // recorded with the name kept on the pledge.
                  pledge.person_id ? String(pledge.person_id) : null,
                  amountPaidCents,
                  invoiceId,
                  pledge.state || '',
                  pledge.country || '',
                  createdBy,
                  String(pledge.id),
                  'card',
                  undefined,
                  invoicePaymentIntentId,
                  // Invoices carry the customer's billing address once Checkout collected it.
                  mapStripeBillingAddress(stripeObj.customer_address),
                  stripeEventDate(payload.created),
                  stripeObj.currency,
                  pledge.campaign_id ? String(pledge.campaign_id) : null,
                );
              }

              // The paid period ends when the next payment is due. Until Stripe sends a subscription
              // update this is the only source of that day. An older invoice does not move it back.
              const periodEndUnix = invoicePeriodEndUnix(stripeObj);
              if (periodEndUnix !== null) {
                const nextBillingDate = torontoDateString(new Date(periodEndUnix * 1000));
                await this.db
                  .updateTable('donation_pledges')
                  .set({ next_billing_date: nextBillingDate, updated_at: new Date() })
                  .where('tenant_id', '=', pledge.tenant_id)
                  .where('id', '=', pledge.id)
                  .where('status', '!=', 'cancelled')
                  .where((eb) =>
                    eb.or([
                      eb('next_billing_date', 'is', null),
                      eb('next_billing_date', '<', sql<Date>`${nextBillingDate}`),
                    ]),
                  )
                  .execute();
              }
            } else if (!pledge && amountPaidCents > 0 && isConnectEvent) {
              // Stripe can deliver the first invoice before the checkout event that creates the
              // pledge. Connected accounts only: a platform invoice is a workspace paying for
              // pplCRM itself and never has a pledge.
              unmatched = {
                reason: `No pledge for subscription ${subscriptionId} (invoice ${invoiceId})`,
                isProblem: invoiceSubscriptionOwner(stripeObj, String(eventRecord.tenant_id)) !== 'other',
              };
            }
          } else if (isSubscriptionUpdated) {
            // Sync pledge status from Stripe subscription status
            const subscriptionId = String(stripeObj.id);
            const stripeStatus: string = stripeObj.status;
            const statusMap: Record<string, string> = {
              active: 'active',
              past_due: 'past_due',
              canceled: 'cancelled',
              unpaid: 'unpaid',
            };
            const mappedStatus = statusMap[stripeStatus];
            // Stripe's 2025 "basil" API moved `current_period_end` off the Subscription object onto
            // each item; keep the legacy top-level read as a fallback for older event payloads.
            const periodEndUnix = stripeObj.current_period_end ?? stripeObj.items?.data?.[0]?.current_period_end;
            const nextBillingDate = periodEndUnix ? torontoDateString(new Date(periodEndUnix * 1000)) : null;

            if (mappedStatus) {
              // The cancelled mapping only touches rows not ALREADY cancelled and returns what it
              // changed, so the admin notification fires exactly once per real transition — a
              // portal-initiated cancel marks the row first, and the later Stripe event then
              // matches zero rows here. Both are written together: if the notification cannot be
              // queued, the pledge is not cancelled either and the event is tried again.
              const transitioned = await this.db.transaction().execute(async (trx) => {
                // NOTE: unscoped by design — status sync keyed on the globally-unique
                // stripe_subscription_id (donation_pledges_stripe_subscription_id_key UNIQUE);
                // eventRecord.tenant_id is null when the connected-account row is missing, so a
                // tenant filter would silently drop legitimate updates.
                // Read before the update, which forgets what the status was. Either this event or the
                // failed invoice arrives first, and only the first finds the pledge active.
                const fallingBehind =
                  mappedStatus === 'past_due' ? await this.lockActivePledges(trx, subscriptionId) : [];
                // eslint-disable-next-line local/no-unscoped-db-query
                const rows = await trx
                  .updateTable('donation_pledges')
                  .set({
                    status: mappedStatus,
                    next_billing_date: nextBillingDate,
                    cancelled_at: mappedStatus === 'cancelled' ? new Date() : null,
                    updated_at: new Date(),
                  })
                  .where('stripe_subscription_id', '=', subscriptionId)
                  .$if(mappedStatus === 'cancelled', (qb) => qb.where('status', '!=', 'cancelled'))
                  .returning(['id', 'tenant_id'])
                  .execute();
                if (mappedStatus === 'cancelled') await this.enqueuePledgeCancelledNotifications(trx, rows);
                await this.enqueuePledgePaymentFailed(trx, fallingBehind);
                return rows;
              });
              if (transitioned.length === 0) {
                unmatched = await this.unmatchedSubscription(stripeObj, eventRecord.tenant_id);
              }
            }
          } else if (isSubscriptionDeleted) {
            const subscriptionId = String(stripeObj.id);
            // Same not-already-cancelled guard, in the same transaction as its notification, as the
            // status mapping above: one notification per real transition, none for the echo of a
            // portal cancel.
            const transitioned = await this.db.transaction().execute(async (trx) => {
              // NOTE: unscoped by design — same globally-unique stripe_subscription_id key as the
              // status-sync branch above.
              // eslint-disable-next-line local/no-unscoped-db-query
              const rows = await trx
                .updateTable('donation_pledges')
                .set({ status: 'cancelled', cancelled_at: new Date(), updated_at: new Date() })
                .where('stripe_subscription_id', '=', subscriptionId)
                .where('status', '!=', 'cancelled')
                .returning(['id', 'tenant_id'])
                .execute();
              await this.enqueuePledgeCancelledNotifications(trx, rows);
              return rows;
            });
            if (transitioned.length === 0) {
              unmatched = await this.unmatchedSubscription(stripeObj, eventRecord.tenant_id);
            }
          } else if (isInvoiceFailed) {
            const subscriptionId = invoiceSubscription;
            // NOTE: unscoped by design — same globally-unique stripe_subscription_id key as the
            // status-sync branch above.
            //
            // Only an active pledge falls behind. Stripe does not deliver events in order, so a
            // failed invoice can be processed after the subscription was deleted ('cancelled' is
            // final) or after Stripe gave up retrying ('unpaid' is the later state); moving either
            // back to 'past_due' would show a dead pledge as one that may still be collected.
            // The staff alert and the automations are queued with it, once per time it falls behind.
            await this.db.transaction().execute(async (trx) => {
              // eslint-disable-next-line local/no-unscoped-db-query
              const rows = await trx
                .updateTable('donation_pledges')
                .set({ status: 'past_due', updated_at: new Date() })
                .where('stripe_subscription_id', '=', subscriptionId)
                .where('status', 'in', PAST_DUE_FROM_STATUSES)
                .returning(['id', 'tenant_id'])
                .execute();
              await this.enqueuePledgePaymentFailed(trx, rows);
            });
          } else if (isChargeRefunded && eventRecord.tenant_id) {
            // A donation charge was refunded. `amount_refunded` is Stripe's running total, so a partial
            // refund that grows to the whole amount ends as a reversal.
            const tenantId = String(eventRecord.tenant_id);
            const amount = Number(stripeObj.amount || 0);
            const amountRefunded = Number(stripeObj.amount_refunded || 0);
            const fullyRefunded = stripeObj.refunded === true || (amount > 0 && amountRefunded >= amount);
            const donations = new DonationsService();
            const userId = await resolveUserId(tenantId, null);
            const charge = {
              paymentIntentId: stripeObj.payment_intent ? String(stripeObj.payment_intent) : null,
              // Old-layout charges only; a new-layout charge carries no invoice id and is
              // matched on its payment intent alone (stripe-invoice-shape.ts).
              invoiceId: chargeInvoiceId(stripeObj),
            };
            // Dated when Stripe says it happened: this event can be handled hours or days later.
            const at = stripeEventDate(payload.created);
            const matched = fullyRefunded
              ? await donations.reverseDonation(tenantId, userId, { ...charge, status: 'refunded', at })
              : await donations.recordPartialRefund(tenantId, userId, {
                  ...charge,
                  refundedCents: amountRefunded,
                  at,
                });
            if (!matched) {
              unmatched = {
                reason: `No gift for refunded charge ${String(stripeObj.id)}`,
                isProblem: chargeOwner(stripeObj) !== 'other',
              };
            }

            // Return our platform fee on a fully refunded gift (decided 2026-07-16) — keeping it
            // would leave the campaign out of pocket. A job does it, so that a failure at Stripe is
            // retried and, if it lasts, reported to the operator. While the event is still waiting
            // for its gift this is skipped, so that it is queued once and not on every attempt; the
            // last attempt does it either way, because the donor was refunded. A partial refund
            // returns no fee.
            if (fullyRefunded && !isMockMode && stripeObj.application_fee && (matched || isLastAttempt)) {
              await enqueueApplicationFeeRefund(this.db, {
                tenantId,
                applicationFeeId: String(stripeObj.application_fee),
              });
            }
          } else if (isRefundFailed && eventRecord.tenant_id) {
            const tenantId = String(eventRecord.tenant_id);
            const paymentIntentId = stripeObj.payment_intent ? String(stripeObj.payment_intent) : null;
            const matched = await new DonationsService().undoFailedRefund(
              tenantId,
              await resolveUserId(tenantId, null),
              {
                paymentIntentId,
                refundedCents: await fetchRefundedCents(String(stripeObj.charge), String(payload.account)),
                at: stripeEventDate(payload.created),
              },
            );
            if (!matched) {
              unmatched = await this.unmatchedPayment(
                tenantId,
                `failed refund ${String(stripeObj.id)}`,
                paymentIntentId,
              );
            }
          } else if (isDisputeOpened && eventRecord.tenant_id) {
            // Chargeback opened — funds are withheld, so stop counting the gift toward totals.
            const tenantId = String(eventRecord.tenant_id);
            const donations = new DonationsService();
            const userId = await resolveUserId(tenantId, null);
            const paymentIntentId = stripeObj.payment_intent ? String(stripeObj.payment_intent) : null;
            const matched = await donations.reverseDonation(tenantId, userId, {
              paymentIntentId,
              invoiceId: null,
              status: 'disputed',
              dispute: disputeReport(stripeObj),
              at: stripeEventDate(payload.created),
            });
            if (!matched) {
              unmatched = await this.unmatchedPayment(tenantId, `dispute ${String(stripeObj.id)}`, paymentIntentId);
            }
          } else if (isDisputeClosed && eventRecord.tenant_id) {
            // Chargeback resolved: 'won' restores the gift; 'lost' takes the disputed amount off it for good.
            const tenantId = String(eventRecord.tenant_id);
            const donations = new DonationsService();
            const userId = await resolveUserId(tenantId, null);
            const paymentIntentId = stripeObj.payment_intent ? String(stripeObj.payment_intent) : null;
            let matched = true;
            if (stripeObj.status === 'won') {
              matched = await donations.restoreDisputedDonation(tenantId, userId, {
                paymentIntentId,
                invoiceId: null,
                at: stripeEventDate(payload.created),
              });
            } else if (stripeObj.status === 'lost') {
              matched = await donations.recordLostDispute(tenantId, userId, {
                paymentIntentId,
                dispute: disputeReport(stripeObj),
                at: stripeEventDate(payload.created),
              });
            }
            if (!matched) {
              unmatched = await this.unmatchedPayment(tenantId, `dispute ${String(stripeObj.id)}`, paymentIntentId);
            }
          } else if (isConnectEvent) {
            // A connected-account event we don't have a handler for. Never hand it to the billing
            // controller — its customer-id lookups only make sense for platform-account events.
            logger.info(
              { eventType, account: payload.account, tenantId: eventRecord.tenant_id },
              'Unhandled Connect webhook event; acknowledged without action',
            );
          } else {
            const billingWebhooks = new BillingWebhookService();
            await billingWebhooks.processWebhookEvent(payload);
          }

          if (unmatched && !isLastAttempt) {
            // Not an error: no Sentry report and no error log, just another attempt later.
            const runAt = new Date(Date.now() + webhookRetryDelayMs(attempts));
            logger.info(
              { webhookEventId: eventRecord.id, reason: unmatched.reason, runAt: runAt.toISOString(), attempts },
              'Webhook event refers to a record that does not exist yet; trying again later',
            );
            await this.settleEvent(eventRecord.id, workerId, {
              status: 'pending',
              error: `Waiting: ${unmatched.reason}`,
              run_at: runAt,
            });
            return;
          }
          // Out of attempts for something pplCRM created: the catch below marks the event failed,
          // which is what the ops watchdog reports and what the re-queue command picks up.
          if (unmatched?.isProblem) throw new Error(`${unmatched.reason} after ${attempts} attempts`);

          // Mark event as processed/completed
          await this.settleEvent(eventRecord.id, workerId, {
            status: 'processed',
            error: unmatched ? `Closed without action: ${unmatched.reason}` : null,
            processed_at: new Date(),
          });

          logger.info({ webhookEventId: eventRecord.id }, 'Webhook event completed successfully');
        })(),
        new Promise<never>((_resolve, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new WebhookExecutionTimeoutError(String(eventRecord.id), String(eventRecord.type))),
            WEBHOOK_TIMEOUT_MS,
          );
          if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
        }),
      ]);
    } catch (err) {
      const errorMsg = err instanceof Error && err.message ? err.message : String(err);
      logger.error({ err, webhookEventId: eventRecord.id }, 'Failed to process webhook event');
      // Webhook failures never surface through a request path, so capture them here explicitly
      // (no-op when SENTRY_DSN is unset).
      Sentry.captureException(err, {
        tags: { webhookType: eventRecord.type },
        extra: { webhookEventId: eventRecord.id, attempts: eventRecord.attempts },
      });

      if (!isLastAttempt) {
        const runAt = new Date(Date.now() + webhookRetryDelayAfterFailureMs(err, attempts));
        logger.info(
          { webhookEventId: eventRecord.id, runAt: runAt.toISOString(), attempt: attempts, maxAttempts },
          'Rescheduling webhook event',
        );

        await this.settleEvent(eventRecord.id, workerId, { status: 'pending', error: errorMsg, run_at: runAt });
      } else {
        logger.error(
          { webhookEventId: eventRecord.id, maxAttempts },
          'Webhook event exceeded maximum attempts, marking as failed',
        );
        await this.settleEvent(eventRecord.id, workerId, { status: 'failed', error: errorMsg });
      }
    } finally {
      clearInterval(heartbeat);
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }

    return true;
  }

  /**
   * Release an event with its outcome, only while this run still holds it. A handler that outlives
   * its time limit keeps running after the event was rescheduled; without the lock check its late
   * write would overwrite whatever a second run has done with the row since.
   */
  private async settleEvent(
    eventId: string,
    workerId: string,
    outcome: Updateable<Models['webhook_events']>,
  ): Promise<void> {
    const result = await this.db
      .updateTable('webhook_events')
      .set({ ...outcome, locked_at: null, locked_by: null, updated_at: new Date() })
      .where('id', '=', eventId)
      .where('status', '=', 'processing')
      .where('locked_by', '=', workerId)
      .executeTakeFirst();
    if (Number(result.numUpdatedRows) === 0) {
      logger.warn({ webhookEventId: eventId, status: outcome.status }, 'Webhook event is no longer held by this run');
    }
  }

  /**
   * Whether an event for one of our monthly gifts changed nothing because the pledge is not recorded
   * yet; the checkout event that records it can arrive later. Null when the pledge exists (already
   * cancelled) or the subscription is not one of ours, so there is nothing to wait for.
   */
  private async unmatchedSubscription(
    subscription: { id?: unknown },
    eventTenantId: string | null,
  ): Promise<UnmatchedEvent | null> {
    const tenantId = String(eventTenantId);
    if (!isPledgeSubscription(subscription, tenantId)) return null;
    const subscriptionId = String(subscription.id);
    const pledge = await this.db
      .selectFrom('donation_pledges')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('stripe_subscription_id', '=', subscriptionId)
      .executeTakeFirst();
    return pledge ? null : { reason: `No pledge for subscription ${subscriptionId}`, isProblem: true };
  }

  /** A dispute or refund payload cannot say who created the charge, so our own queue is the evidence. */
  private async unmatchedPayment(
    tenantId: string,
    subject: string,
    paymentIntentId: string | null,
  ): Promise<UnmatchedEvent> {
    return {
      reason: `No gift for ${subject}`,
      isProblem: paymentIntentId !== null && (await hasUnfinishedGiftEvent(this.db, tenantId, paymentIntentId)),
    };
  }

  /**
   * Queue the "a donor cancelled their pledge" staff notification for each pledge row that just
   * transitioned to cancelled. Callers pass only genuinely transitioned rows (their UPDATEs carry
   * a status != 'cancelled' guard), so a portal cancel followed by its Stripe echo notifies once.
   * An error is thrown, so the caller's transaction undoes the cancellation and the event is retried.
   */
  private async enqueuePledgeCancelledNotifications(
    trx: Transaction<Models>,
    rows: Array<{ id: string; tenant_id: string }>,
  ): Promise<void> {
    for (const row of rows) {
      const tenantId = String(row.tenant_id);
      await trx
        .insertInto('background_jobs')
        .values({
          tenant_id: tenantId,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify({
            type: 'notify-donor-pledge-cancelled',
            tenant_id: tenantId,
            pledge_id: String(row.id),
            source: 'stripe',
          }),
          run_at: new Date(),
          max_attempts: 3,
        })
        .execute();
    }
  }

  /** The pledges of a subscription that are paid up to now, locked until the transaction ends. */
  private lockActivePledges(
    trx: Transaction<Models>,
    subscriptionId: string,
  ): Promise<Array<{ id: string; tenant_id: string }>> {
    // Unscoped by design, as every lookup by the globally unique stripe_subscription_id here.
    // eslint-disable-next-line local/no-unscoped-db-query
    return trx
      .selectFrom('donation_pledges')
      .select(['id', 'tenant_id'])
      .where('stripe_subscription_id', '=', subscriptionId)
      .where('status', 'in', PAST_DUE_FROM_STATUSES)
      .forUpdate()
      .execute();
  }

  /** Queues the staff alert and the automations for monthly gifts that have just fallen behind. */
  private async enqueuePledgePaymentFailed(
    trx: Transaction<Models>,
    rows: Array<{ id: string; tenant_id: string }>,
  ): Promise<void> {
    if (rows.length === 0) return;
    await trx
      .insertInto('background_jobs')
      .values(
        rows.map((row) => ({
          tenant_id: String(row.tenant_id),
          queue: 'default',
          status: 'pending' as const,
          payload: JSON.stringify({
            type: 'notify-donor-pledge-failed',
            tenant_id: String(row.tenant_id),
            pledge_id: String(row.id),
          }),
          run_at: new Date(),
          max_attempts: 3,
        })),
      )
      .execute();
  }

  /**
   * Recover webhook events left in 'processing' by a worker that crashed between claim and
   * completion. Mirrors the background-job worker's `recoverStaleJobs`: dead-letter an event that
   * has already been claimed max_attempts times (so a poison event can't re-crash the worker every
   * window), and requeue the rest so they get retried instead of silently lost.
   */
  private async recoverStaleEvents(): Promise<void> {
    try {
      const staleTime = new Date(Date.now() - STALE_EVENT_THRESHOLD_MS);

      await this.db
        .updateTable('webhook_events')
        .set({
          status: 'failed',
          locked_at: null,
          locked_by: null,
          error: 'Webhook event processing timed out after maximum attempts',
          updated_at: new Date(),
        })
        .where('status', '=', 'processing')
        .where('locked_at', '<', staleTime)
        .where(sql<boolean>`attempts >= coalesce(max_attempts, 3)`)
        .execute();

      const requeued = await this.db
        .updateTable('webhook_events')
        .set({
          status: 'pending',
          locked_at: null,
          locked_by: null,
          error: 'Webhook event processing timed out',
          run_at: new Date(),
          updated_at: new Date(),
        })
        .where('status', '=', 'processing')
        .where('locked_at', '<', staleTime)
        .where(sql<boolean>`attempts < coalesce(max_attempts, 3)`)
        .executeTakeFirst();

      if (Number(requeued?.numUpdatedRows ?? 0) > 0) {
        this.wakeUp();
      }
    } catch (err) {
      logger.error({ err }, 'Failed to recover stale webhook events');
    }
  }
}
