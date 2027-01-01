import {
  movedToFreeEmail,
  paymentFailedEmail,
  planChangedEmail,
  receiptEmail,
} from '../../../lib/mail/messages/workspace';
import type Stripe from 'stripe';
import { getPlanDef, maxQuantity, type BillingInterval, type PlanKey } from '@common';
import { emitDomainEvent } from '../../../lib/domain-events';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { isRecoveredStripeEvent } from '../../../lib/jobs/stripe-recovered-event';
import { getStripe } from '../../../lib/stripe-platform-client';
import { findStaffAlertRecipient } from '../../../lib/tenant-members';
import { logger } from '../../../logger';
import { exceededSubscriberCap } from '../../newsletters/send-guards';
import { queueFreeTierDomainAssociation } from '../../settings/free-tier-domains';
import { catchUpAddresses } from '../address-catch-up';
import { syncInboxPurgeSchedule } from '../inbox-purge';
import { applyCampaignAddon, endCampaignAddonWithoutPlan, isCampaignAddon } from '../campaign-addon';
import { applyCustomDomainAddon, endCustomDomainAddonWithoutPlan, isCustomDomainAddon } from '../custom-domain-addon';
import { currentSeatLimit, readSeatColumns } from '../extra-seats';
import { NOTHING_PAID_BEYOND, paidColumnsAfterChange } from '../paid-quantity';
import { countStaffSeats, countUsersBeyondFree, endSessionsHeldForOwners } from '../staff-seats';
import { syncSubscriptionQuantity } from '../subscription-sync';
import { countEmailableSubscribers, getPlanLimits } from '../usage-limits';
import {
  asTenantBillingRow,
  INCOMPLETE_EXPIRED_STATUS,
  INCOMPLETE_STATUS,
  type TenantBillingRow,
  billingRepo,
  cancelSupersededSubscription,
  extraSeatItem,
  isAlreadyCancelledInStripe,
  isEndedSubscriptionStatus,
  isModifiableSubscriptionStatus,
  planForPriceId,
  planItem,
  subscriptionPeriodEnd,
  tenantsRepo,
  UNPAID_PLAN_COLUMNS,
  UNPAID_STATUS,
} from './billing-shared';

/**
 * Applies a platform Stripe event (a workspace's own pplCRM subscription) to the `tenants` row and
 * runs what follows from it: the inbox-purge schedule, the queues for addresses and the emails.
 *
 * `processWebhookEvent` is what the Stripe webhook worker calls. `handleSubscriptionChange` and
 * `getDowngradeImpact` are public because `BillingController` also uses them, for the plan changes made
 * inside the app; the controller holds one instance.
 */
/** Marks plan emails sent where Stripe is not connected. */
const MOCK_PREFIX = '[MOCK] ';

export class BillingWebhookService {
  /**
   * What would actually stop working if this workspace moved to Free — counts, not opinions.
   *
   * The billing page uses this to warn before a downgrade, because the Free-plan consequences are
   * invisible from inside the app: a published form keeps looking published while its submissions
   * are refused, and an API key keeps being displayed while it no longer resolves. A campaign
   * would otherwise discover it from a drop in signups days later.
   *
   * Only counts things that STOP FUNCTIONING, not everything that becomes read-only. Losing the
   * ability to edit a list is an inconvenience you find out about the moment you try; a form that
   * silently stops collecting names is not.
   */
  public async getDowngradeImpact(auth: { tenant_id: string }): Promise<{
    activeAutomations: number;
    apiKeys: number;
    boundaryMaps: number;
    openEvents: number;
    openShifts: number;
    publishedForms: number;
  }> {
    const countOf = async (rows: Promise<{ n: string | number | bigint } | undefined>): Promise<number> =>
      Number((await rows)?.n ?? 0);

    const [publishedForms, openEvents, openShifts, apiKeys, activeAutomations, boundaryMaps] = await Promise.all([
      countOf(billingRepo.countPublishedForms(auth.tenant_id)),
      countOf(billingRepo.countOpenEvents(auth.tenant_id)),
      countOf(billingRepo.countOpenShifts(auth.tenant_id)),
      countOf(billingRepo.countApiKeys(auth.tenant_id)),
      countOf(billingRepo.countActiveWorkflows(auth.tenant_id)),
      countOf(billingRepo.countBoundaryMaps(auth.tenant_id)),
    ]);

    return { activeAutomations, apiKeys, boundaryMaps, openEvents, openShifts, publishedForms };
  }

  /**
   * Called ONLY by WebhookEventWorker (lib/jobs/webhook-worker.ts) — Stripe events are never
   * dispatched here directly. That worker runs the out-of-order guard
   * (lib/jobs/stripe-event-order.ts) before this method, so a stale `customer.subscription.*`
   * redelivery is skipped upstream and never reaches the tenant plan/status writes below. If a
   * second caller is ever added, it must run the same guard first.
   */
  public async processWebhookEvent(event: Stripe.Event): Promise<void> {
    logger.info(`Processing webhook event: ${event.id} (${event.type})`);

    switch (event.type) {
      case 'checkout.session.completed':
        await this.handleCheckoutSessionCompleted(event);
        break;
      case 'customer.subscription.updated':
        await this.handleSubscriptionUpdated(event);
        break;
      case 'customer.subscription.deleted':
        await this.handleSubscriptionDeleted(event);
        break;
      case 'invoice.paid':
        await this.handleInvoicePaid(event);
        break;
      case 'invoice.payment_failed':
        await this.handleInvoicePaymentFailed(event);
        break;
    }
  }

  /**
   * `checkout.session.completed`: stores the subscription the workspace has just bought on its
   * `tenants` row, then runs the plan-change side effects. Does nothing when the session has no tenant
   * id or no subscription id.
   *
   * The event can be handled long after the purchase, so the state of both subscriptions is read from
   * Stripe before anything is changed. One that has ended is not stored. When the workspace also has
   * another live subscription, the later purchase is kept and the other one is cancelled.
   */
  private async handleCheckoutSessionCompleted(event: Stripe.CheckoutSessionCompletedEvent): Promise<void> {
    const session = event.data.object as Stripe.Checkout.Session;
    const tenantId = session.metadata?.['tenantId'];
    const subscriptionId = session.subscription as string;
    const customerId = session.customer as string;
    if (!tenantId || !subscriptionId) return;

    const bought = await getStripe().subscriptions.retrieve(subscriptionId);
    if (isCampaignAddon(session)) {
      await applyCampaignAddon(tenantId, bought);
      return;
    }
    if (isCustomDomainAddon(session)) {
      await applyCustomDomainAddon(tenantId, bought);
      return;
    }
    if (isEndedSubscriptionStatus(bought.status)) {
      logger.info(
        `[processWebhookEvent] Ignoring checkout.session.completed for ${subscriptionId}: the subscription of ` +
          `tenant ${tenantId} has already ended`,
      );
      return;
    }

    const existing = asTenantBillingRow(await tenantsRepo.getOneBy('id', { tenant_id: tenantId, value: tenantId }));
    const storedId = existing?.stripe_subscription_id;
    if (storedId && storedId !== subscriptionId) {
      const keepStored = await this.settleTwoSubscriptions(tenantId, storedId, bought);
      if (keepStored) return;
    }

    const previousPlan = existing?.subscription_plan ?? 'free';
    if (bought.status === UNPAID_STATUS) {
      await tenantsRepo.update({
        tenant_id: tenantId,
        id: tenantId,
        row: { stripe_customer_id: customerId, stripe_subscription_id: subscriptionId, ...UNPAID_PLAN_COLUMNS },
      });
      logger.info(`Subscription ${subscriptionId} of Tenant ID ${tenantId} is unpaid — left on the Free plan`);
      try {
        await this.handleSubscriptionChange(tenantId, 'free', 1, false, 'month', previousPlan !== 'free');
      } catch (mailErr) {
        logger.error({ err: mailErr }, 'Failed to send the unpaid subscription email');
      }
      return;
    }

    const item = planItem(bought.items.data);
    const priceMatch = planForPriceId(item?.price.id);
    const planName: PlanKey = priceMatch?.plan ?? 'free';
    const interval: BillingInterval = priceMatch?.interval ?? 'month';
    const quantity = item?.quantity ?? 1;
    const periodEnd = subscriptionPeriodEnd(bought);
    const size = {
      stripe_subscription_id: subscriptionId,
      subscription_plan: planName,
      subscription_quantity: quantity,
      subscription_interval: interval,
    };

    await tenantsRepo.update({
      tenant_id: tenantId,
      id: tenantId,
      row: {
        ...size,
        ...(existing ? paidColumnsAfterChange(existing, size, periodEnd, new Date()) : NOTHING_PAID_BEYOND),
        extra_staff_seats: extraSeatItem(bought.items.data)?.quantity ?? 0,
        stripe_customer_id: customerId,
        subscription_status: bought.status,
        subscription_ends_at: periodEnd,
      },
    });
    logger.info(`Plan activated successfully for Tenant ID: ${tenantId}`);
    try {
      await this.handleSubscriptionChange(tenantId, planName, quantity, false, interval);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to send subscription changed email on checkout.session.completed');
    }
  }

  /**
   * The workspace stores one subscription and a checkout created another, `bought`. Stripe cancels
   * neither (two tabs, or the back button), so the workspace would pay for both. Cancels the one it does
   * not need and returns whether the stored one stays: only when it is live and was bought later, or
   * when `bought` is not live. The order of the events does not tell which was bought later.
   *
   * Throws when Stripe cannot say what state the stored one is in, so the event is tried again.
   */
  private async settleTwoSubscriptions(
    tenantId: string,
    storedId: string,
    bought: Stripe.Subscription,
  ): Promise<boolean> {
    let stored: Stripe.Subscription;
    try {
      stored = await getStripe().subscriptions.retrieve(storedId);
    } catch (err) {
      if (isAlreadyCancelledInStripe(err)) return false;
      throw err;
    }
    if (isEndedSubscriptionStatus(stored.status)) return false;

    const storedIsLive = isModifiableSubscriptionStatus(stored.status);
    const boughtIsLive = isModifiableSubscriptionStatus(bought.status);
    const keepStored = storedIsLive && (!boughtIsLive || stored.created > bought.created);
    if (storedIsLive && boughtIsLive) {
      logger.error(
        `[processWebhookEvent] checkout.session.completed names subscription ${bought.id} for tenant ${tenantId}, ` +
          `which also has live subscription ${storedId} stored — the tenant is paying for TWO subscriptions. ` +
          `Cancelling the older one, ${keepStored ? bought.id : storedId}.`,
      );
    }
    // An unpaid stored subscription is cancelled too: choosing a plan again is how an owner leaves it,
    // and it would keep writing invoices. Never throws; a refusal by Stripe is logged for ops.
    await cancelSupersededSubscription(tenantId, keepStored ? bought.id : storedId);
    return keepStored;
  }

  /**
   * `customer.subscription.updated`: copies the plan, status, period end, quantity and interval of
   * the stored subscription onto the `tenants` row, or moves the workspace to Free when the
   * subscription is unpaid. Returns without writing when no workspace has the customer id, or when
   * the event is for a subscription other than the stored one.
   *
   * An event that names another plan or interval than the stored one, but does not say that it is the
   * change of it, is checked against Stripe first. `switchPlan` can change a subscription twice (it
   * brings the paid size back before the plan changes), and the event of its first step still names the
   * old plan after the new one is stored.
   *
   * An event found by the daily check for missed events can be weeks old. The subscription is then always
   * read from Stripe, so that the workspace does not go through states that have passed, with their emails.
   */
  private async handleSubscriptionUpdated(event: Stripe.CustomerSubscriptionUpdatedEvent): Promise<void> {
    let subscription = event.data.object as Stripe.Subscription;
    const subscriptionId = subscription.id;
    const customerId = subscription.customer as string;

    // Search Kysely database for the tenant with matching customer id
    const dbTenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('stripe_customer_id', {
        tenant_id: '1',
        value: customerId,
      }),
    );

    if (dbTenant) {
      const isRecovered = isRecoveredStripeEvent(event);
      if (isRecovered) subscription = await getStripe().subscriptions.retrieve(subscriptionId);
      if (isCampaignAddon(subscription)) {
        await applyCampaignAddon(dbTenant.id, subscription);
        return;
      }
      if (isCustomDomainAddon(subscription)) {
        await applyCustomDomainAddon(dbTenant.id, subscription);
        return;
      }
      // The tenant was matched by CUSTOMER id, but a customer can carry a stray second
      // subscription (see checkout.session.completed above). Only mirror events for the
      // subscription we actually store; a tenant with NO stored id still gets updates so a
      // stale/missing id self-heals (T2-10b).
      if (dbTenant.stripe_subscription_id && dbTenant.stripe_subscription_id !== subscriptionId) {
        logger.warn(
          `[processWebhookEvent] Ignoring customer.subscription.updated for ${subscriptionId}: ` +
            `tenant ${dbTenant.id} is on subscription ${dbTenant.stripe_subscription_id}`,
        );
        return;
      }
      if (await this.handledAsNeverPaid(dbTenant, subscription)) return;
      // Its `customer.subscription.deleted` event moves the workspace to Free, or already has.
      if (isRecovered && isEndedSubscriptionStatus(subscription.status)) return;
      const priceId = planItem(subscription.items.data)?.price.id;
      const named = planForPriceId(priceId);
      const differs =
        named != null &&
        (named.plan !== dbTenant.subscription_plan || named.interval !== dbTenant.subscription_interval);
      if (differs && !isRecovered && !this.saysPriceChanged(event, priceId)) {
        subscription = await getStripe().subscriptions.retrieve(subscriptionId);
        if (await this.handledAsNeverPaid(dbTenant, subscription)) return;
        // Its `customer.subscription.deleted` event moves the workspace to Free, or already has.
        if (isEndedSubscriptionStatus(subscription.status)) return;
      }
      const item = planItem(subscription.items.data);
      const priceMatch = planForPriceId(item?.price.id);
      const previousPlan: string = dbTenant.subscription_plan ?? 'free';

      if (subscription.status === UNPAID_STATUS) {
        await tenantsRepo.update({
          tenant_id: dbTenant.id,
          id: dbTenant.id,
          row: { stripe_subscription_id: subscriptionId, ...UNPAID_PLAN_COLUMNS },
        });
        logger.info(`Subscription unpaid for Tenant ID: ${dbTenant.id} — moved to the Free plan`);
        try {
          await this.handleSubscriptionChange(dbTenant.id, 'free', 1, false, 'month', previousPlan !== 'free');
        } catch (mailErr) {
          logger.error({ err: mailErr }, 'Failed to send the unpaid subscription email');
        }
        return;
      }

      const planName: string = priceMatch?.plan ?? previousPlan;
      const interval: BillingInterval = priceMatch?.interval ?? dbTenant.subscription_interval;
      if (item && !priceMatch) {
        logger.warn(
          `[processWebhookEvent] Price ${item.price.id} matches no configured STRIPE_PLAN_*_PRICE_ID — ` +
            `tenant ${dbTenant.id} keeps plan '${previousPlan}' and the raw quantity. Check that the env ` +
            `price IDs (including the annual pair) belong to the active Stripe mode.`,
        );
      }

      // Same clamp-and-push as syncSubscriptionFromStripe (T2-10a): a portal price-switch can
      // carry a quantity above the target plan's ladder, and this webhook fires before any
      // billing-page visit runs the reconciler. Storing the raw value would inflate the
      // email-allowance bracket until then (REVIEW6 T2-12). No loop: the correction below
      // raises another customer.subscription.updated whose quantity already equals the clamp,
      // making the next pass a no-op, and syncSubscriptionQuantity itself skips a matching
      // live quantity.
      //
      // ONLY when the price was recognized — with `priceMatch` undefined, `planName` is a
      // fallback guess (worst case 'free', ladder max 1), and clamping against it would push
      // quantity 1 to a paying customer's subscription because an env var is missing
      // (REVIEW7 B1).
      const stripeQuantity = item?.quantity ?? 1;
      const planDef = priceMatch ? getPlanDef(planName) : undefined;
      const quantity = planDef ? Math.min(stripeQuantity, maxQuantity(planDef.key)) : stripeQuantity;
      const clampedBelowStripe = quantity !== stripeQuantity;
      if (clampedBelowStripe) {
        logger.warn(
          `[processWebhookEvent] Tenant ${dbTenant.id}: Stripe quantity ${stripeQuantity} exceeds the ` +
            `'${planName}' ladder max ${quantity} — storing the clamped value and correcting the Stripe ` +
            `subscription now.`,
        );
      }

      const periodEnd = subscriptionPeriodEnd(subscription);
      const size = {
        stripe_subscription_id: subscriptionId,
        subscription_plan: planName,
        subscription_quantity: quantity,
        subscription_interval: interval,
      };
      await tenantsRepo.update({
        tenant_id: dbTenant.id,
        id: dbTenant.id,
        row: {
          ...size,
          ...paidColumnsAfterChange(dbTenant, size, periodEnd, new Date()),
          extra_staff_seats: extraSeatItem(subscription.items.data)?.quantity ?? 0,
          subscription_status: subscription.status,
          subscription_ends_at: periodEnd,
        },
      });
      logger.info(`Subscription updated for Tenant ID: ${dbTenant.id}`);

      if (clampedBelowStripe) {
        try {
          await syncSubscriptionQuantity(dbTenant.id, quantity);
        } catch (err) {
          logger.error(
            { err },
            `[processWebhookEvent] Failed to lower tenant ${dbTenant.id}'s Stripe quantity to ${quantity} — ` +
              `Stripe is still billing ${stripeQuantity}.`,
          );
        }
      }

      // `customer.subscription.updated` fires for far more than a plan change: toggling
      // `cancel_at_period_end` (in-app cancel/resume) and item-quantity changes (the automatic
      // seat/subscriber-bracket bump in usage-limits.ts) all raise this same event with the
      // plan unchanged. Only run the plan-change side effects (welcome email + limit-alert
      // dedup reset) when the resolved plan actually differs from what was stored before this
      // write — `notify: false` still keeps the inbox-purge schedule in sync (see
      // handleSubscriptionChange's step 0) without emailing or clearing dedup flags.
      //
      // This comparison also removes the plan-switch double-email: switchPlan() (above) writes
      // the new plan to `tenants` synchronously and sends its own welcome email immediately, so
      // by the time this webhook event reaches processWebhookEvent (asynchronously, via
      // WebhookEventWorker), `dbTenant.subscription_plan` already equals the new plan and
      // `planChanged` is false here — the webhook becomes a silent state-mirror instead of a
      // second send.
      const planChanged = planName !== previousPlan;
      try {
        await this.handleSubscriptionChange(dbTenant.id, planName, quantity, false, interval, planChanged);
      } catch (mailErr) {
        logger.error({ err: mailErr }, 'Failed to send subscription changed email on customer.subscription.updated');
      }
    }
  }

  /**
   * A subscription whose first payment has not gone through gives nothing. While Stripe waits for
   * the payment (`incomplete`), nothing is written: storing it would give a paid plan that nobody
   * paid for. When Stripe gives up after 23 hours (`incomplete_expired`), the subscription is over,
   * and Stripe sends no `customer.subscription.deleted` for it. So a workspace that holds it moves
   * to Free here, and a workspace that does not hold it is left alone. Returns whether the event
   * was dealt with.
   */
  private async handledAsNeverPaid(dbTenant: TenantBillingRow, subscription: Stripe.Subscription): Promise<boolean> {
    if (subscription.status === INCOMPLETE_STATUS) {
      logger.info(
        `[processWebhookEvent] Subscription ${subscription.id} of tenant ${dbTenant.id} awaits its first payment — nothing stored`,
      );
      return true;
    }
    if (subscription.status !== INCOMPLETE_EXPIRED_STATUS) return false;
    if (dbTenant.stripe_subscription_id === subscription.id) await this.endStoredSubscription(dbTenant);
    return true;
  }

  /** Whether the event itself is the change to `priceId`. True as well when it does not list what changed. */
  private saysPriceChanged(event: Stripe.CustomerSubscriptionUpdatedEvent, priceId: string | undefined): boolean {
    const before = event.data.previous_attributes;
    if (before == null) return true;
    const oldPriceId = planItem(before.items?.data ?? [])?.price.id;
    return oldPriceId != null && oldPriceId !== priceId;
  }

  /**
   * `customer.subscription.deleted`: moves the workspace to Free with status `canceled` and clears
   * the stored subscription id. Returns without writing when no workspace has the customer id, when
   * the event is for a subscription other than the stored one, or when the owner already chose Free.
   */
  private async handleSubscriptionDeleted(event: Stripe.CustomerSubscriptionDeletedEvent): Promise<void> {
    const subscription = event.data.object as Stripe.Subscription;
    const customerId = subscription.customer as string;

    const dbTenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('stripe_customer_id', {
        tenant_id: '1',
        value: customerId,
      }),
    );

    if (dbTenant) {
      if (isCampaignAddon(subscription)) {
        await applyCampaignAddon(dbTenant.id, subscription);
        return;
      }
      if (isCustomDomainAddon(subscription)) {
        await applyCustomDomainAddon(dbTenant.id, subscription);
        return;
      }
      // Matched by CUSTOMER id — cancelling a stray second subscription must not drop a
      // still-paying tenant to Free. Only act on the subscription we store; a tenant with
      // NO stored id still processes the cancellation as a fallback (T2-10b).
      if (dbTenant.stripe_subscription_id && dbTenant.stripe_subscription_id !== subscription.id) {
        logger.warn(
          `[processWebhookEvent] Ignoring customer.subscription.deleted for ${subscription.id}: ` +
            `tenant ${dbTenant.id} is on subscription ${dbTenant.stripe_subscription_id}`,
        );
        return;
      }
      // The owner chose Free while the subscription was unpaid, and selectFreePlan cancelled it.
      // This is the echo; applying it would undo the choice.
      if (
        !dbTenant.stripe_subscription_id &&
        dbTenant.subscription_plan === 'free' &&
        dbTenant.subscription_status === 'active'
      ) {
        return;
      }
      await this.endStoredSubscription(dbTenant);
    }
  }

  /** The workspace's subscription is over: it moves to Free, and the stored subscription id is cleared. */
  private async endStoredSubscription(dbTenant: TenantBillingRow): Promise<void> {
    await tenantsRepo.update({
      tenant_id: dbTenant.id,
      id: dbTenant.id,
      row: {
        // Clear the dead id so the Free card unblocks and there is nothing left to
        // "resume" (T1-9).
        stripe_subscription_id: null,
        subscription_status: 'canceled',
        subscription_plan: 'free',
        subscription_ends_at: new Date().toISOString(),
        subscription_quantity: 1,
        subscription_interval: 'month',
        extra_staff_seats: 0,
        ...NOTHING_PAID_BEYOND,
      },
    });
    logger.info(`Subscription canceled for Tenant ID: ${dbTenant.id}`);
    try {
      // An unpaid workspace was already told when it moved to Free.
      const notify = dbTenant.subscription_status !== UNPAID_STATUS;
      await this.handleSubscriptionChange(dbTenant.id, 'free', 1, false, 'month', notify);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to send the email about the end of the subscription');
    }
  }

  /** The invoice of the event. For an event found by the daily check it is read from Stripe. */
  private async currentInvoice(
    event: Stripe.InvoicePaidEvent | Stripe.InvoicePaymentFailedEvent,
  ): Promise<Stripe.Invoice> {
    const invoice = event.data.object;
    return isRecoveredStripeEvent(event) && invoice.id ? getStripe().invoices.retrieve(invoice.id) : invoice;
  }

  /**
   * `invoice.paid`: emits the `payment.event` domain event for the owner's person record, and emails
   * the owner a receipt. The size is not lowered here: by then the renewal has been charged at the old
   * size. `checkTenantUsage` lowers it before the renewal.
   */
  private async handleInvoicePaid(event: Stripe.InvoicePaidEvent): Promise<void> {
    const invoice = await this.currentInvoice(event);
    const customerId = invoice.customer as string;
    const dbTenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('stripe_customer_id', {
        tenant_id: '1',
        value: customerId,
      }),
    );

    if (dbTenant) {
      const admin = await findStaffAlertRecipient(tenantsRepo.db, dbTenant.id);

      if (admin && admin.email) {
        // Find person matching admin email
        const person = await billingRepo.findPersonIdByEmail(dbTenant.id, admin.email.toLowerCase());
        if (person) {
          try {
            await emitDomainEvent({
              type: 'payment.event',
              tenantId: dbTenant.id,
              personId: String(person.id),
              stripeEventType: event.type,
            });
          } catch (err) {
            logger.error({ err }, 'Failed to trigger billing workflow on invoice.paid');
          }
        }

        const mailService = new TransactionalEmailService({ defaultAudience: 'account' });

        // Tax total: on the basil-era API versions stripe-node v22 targets, the invoice tax
        // total lives in the `total_taxes` array (the legacy top-level `invoice.tax` is gone).
        // Omitted when absent or zero so a receipt can never fail over a tax field.
        const totalTax = Array.isArray(invoice.total_taxes)
          ? invoice.total_taxes.reduce((sum, tax) => sum + (tax?.amount || 0), 0)
          : 0;
        await mailService.sendMail({
          to: admin.email,
          ...receiptEmail({
            firstName: admin.first_name,
            lines: (invoice.lines?.data ?? []).map((line) => ({
              description: line.description || 'pplCRM plan',
              amountCents: line.amount || 0,
            })),
            taxCents: totalTax,
            totalCents: invoice.amount_paid,
            invoiceUrl: invoice.hosted_invoice_url || null,
          }),
        });
      }
    }
  }

  /**
   * `invoice.payment_failed`: emits the `payment.event` domain event for the owner's person record
   * and emails the owner that the payment failed, with a link to the billing page. Does nothing for a missed
   * event whose invoice no longer waits for a payment.
   */
  private async handleInvoicePaymentFailed(event: Stripe.InvoicePaymentFailedEvent): Promise<void> {
    const invoice = await this.currentInvoice(event);
    if (isRecoveredStripeEvent(event) && invoice.status !== 'open') return;
    const customerId = invoice.customer as string;
    const dbTenant = await tenantsRepo.getOneBy('stripe_customer_id', {
      tenant_id: '1',
      value: customerId,
    });

    if (dbTenant) {
      const admin = await findStaffAlertRecipient(tenantsRepo.db, dbTenant.id);

      if (admin && admin.email) {
        // Find person matching admin email
        const person = await billingRepo.findPersonIdByEmail(dbTenant.id, admin.email.toLowerCase());
        if (person) {
          try {
            await emitDomainEvent({
              type: 'payment.event',
              tenantId: dbTenant.id,
              personId: String(person.id),
              stripeEventType: event.type,
            });
          } catch (err) {
            logger.error({ err }, 'Failed to trigger billing workflow on invoice.payment_failed');
          }
        }

        const mailService = new TransactionalEmailService({ defaultAudience: 'account' });
        await mailService.sendMail({
          to: admin.email,
          ...paymentFailedEmail({ firstName: admin.first_name, amountCents: invoice.amount_due || 0 }),
        });
      }
    }
  }

  /**
   * Runs the side effects of a subscription landing on `planName`: keep the inbox-purge schedule
   * in step, then (only when `notify` is true) reset the `billing.limit_alerts_sent` dedup flags
   * and send the plan-changed email (welcome, or the downgrade-education email for Free).
   *
   * `notify` defaults to true for the create/mock/direct-switch call sites, where the caller
   * already knows this is a genuine plan change. The `customer.subscription.updated` webhook
   * handler is the one caller that passes `notify: false` — that event fires for far more than a
   * plan change (cancel/resume toggling, seat-bracket quantity bumps), so it computes whether the
   * plan actually changed before calling in.
   */
  public async handleSubscriptionChange(
    tenantId: string,
    planName: string,
    quantity: number,
    isMock = false,
    interval: BillingInterval = 'month',
    notify = true,
  ): Promise<void> {
    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', {
        tenant_id: tenantId,
        value: tenantId,
      }),
    );

    if (!tenant) return;

    const campaignAddonEnded = await endCampaignAddonWithoutPlan(tenantId);
    await endCustomDomainAddonWithoutPlan(tenantId);

    // 0. Keep the synced-inbox purge schedule in step with the plan: a downgrade below Movement
    // starts the 30-day deletion clock, an upgrade (including inside the window) cancels it. Runs
    // regardless of `notify` — it's an idempotent state mirror, not a notification.
    try {
      await syncInboxPurgeSchedule(tenantsRepo.db, tenantId);
    } catch (err) {
      logger.error({ err }, `Failed to sync inbox purge schedule for tenant ${tenantId}`);
    }
    try {
      await endSessionsHeldForOwners(tenantId, tenantsRepo.db);
    } catch (err) {
      // They are signed out within the life of their access token anyway: a renewal checks the same.
      logger.error({ err }, `Failed to sign out the users of tenant ${tenantId} beyond the Free plan`);
    }
    // A landing on Free: link verified sending domains to the shared subuser that will send its mail.
    await queueFreeTierDomainAssociation(tenantsRepo.db, tenantId);
    // Addresses saved without address lookups or boundary maps in the plan get them once it has them.
    await catchUpAddresses(tenantsRepo.db, tenantId);

    if (!notify) return;

    // 1. Reset limit alert settings
    await billingRepo.deleteLimitAlertsSent(tenantId);

    // 2. The oldest live owner, not `tenants.admin_id`: that is the sign-up account, which may since
    // have been deleted or deactivated.
    const admin = await findStaffAlertRecipient(tenantsRepo.db, tenantId);

    if (!admin?.email) return;

    // A landing on Free is a downgrade, not a welcome: the email's job is to say exactly what
    // just shut off and what happens next — the Stripe-portal cancel path shows no warning
    // beforehand, so this message is the education (decision 2026-08-01).
    if ((getPlanDef(planName)?.key ?? 'free') === 'free') {
      await this.sendDowngradeEducationEmail(tenantId, admin, {
        isMock,
        isUnpaid: tenant.subscription_status === UNPAID_STATUS,
        campaignAddonEnded,
      });
      return;
    }

    const { price, subscribers, emails } = getPlanLimits(planName, quantity, interval);
    // Set on a move to Grassroots, which has no inbox. The Stripe portal gives no warning of it.
    const inboxDeletedOn = await this.inboxDeletionDate(tenantId);
    const mailService = new TransactionalEmailService({ defaultAudience: 'account' });
    await mailService.sendMail({
      to: admin.email,
      ...planChangedEmail({
        firstName: admin.first_name,
        planName: getPlanDef(planName)?.name ?? planName,
        price,
        subscribers,
        seats: currentSeatLimit(await readSeatColumns(tenantId, tenantsRepo.db)) ?? Number.POSITIVE_INFINITY,
        emails,
        inboxDeletedOn,
        prefix: isMock ? MOCK_PREFIX : '',
      }),
    });
  }

  /** The day the workspace's synced mail will be deleted, as an email states it. Null when none is due. */
  private async inboxDeletionDate(tenantId: string): Promise<string | null> {
    const row = await billingRepo.findInboxPurgeSchedule(tenantId);
    if (row?.inbox_purge_scheduled_at == null) return null;
    return new Date(row.inbox_purge_scheduled_at).toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }

  /**
   * Sent whenever a workspace lands on the Free plan — Stripe cancellation webhook, the in-app
   * downgrade flow's period-end cancellation, or a mock-mode cancel. The Stripe billing portal
   * shows no warning of its own, so this email is the education (decision 2026-08-01): which
   * paid features just shut off (with the workspace's real counts), whether newsletter sending
   * is blocked by the Free plan's 1,000-emailable-subscriber cap, and the exact date any synced
   * inbox mail will be permanently deleted.
   */
  private async sendDowngradeEducationEmail(
    tenantId: string,
    admin: { email: string | null; first_name: string | null },
    { isMock, isUnpaid, campaignAddonEnded }: { isMock: boolean; isUnpaid: boolean; campaignAddonEnded: boolean },
  ): Promise<void> {
    if (!admin.email) return;
    const db = tenantsRepo.db;

    const impact = await this.getDowngradeImpact({ tenant_id: tenantId });
    const subscribers = await countEmailableSubscribers(tenantId, db);
    const overCap = exceededSubscriberCap('free', 1, subscribers);
    const inboxDeletedOn = await this.inboxDeletionDate(tenantId);

    const usersToRemove = await countUsersBeyondFree(tenantId, db);

    const mailService = new TransactionalEmailService({ defaultAudience: 'account' });
    await mailService.sendMail({
      to: admin.email,
      ...movedToFreeEmail({
        firstName: admin.first_name,
        unpaid: isUnpaid,
        overCap: overCap == null ? null : { subscribers, cap: overCap },
        tooManyUsers:
          usersToRemove === 0 ? null : { users: await countStaffSeats(tenantId, db), toRemove: usersToRemove },
        inboxDeletedOn,
        publishedForms: impact.publishedForms,
        openEvents: impact.openEvents,
        openShifts: impact.openShifts,
        apiKeys: impact.apiKeys,
        activeAutomations: impact.activeAutomations,
        boundaryMaps: impact.boundaryMaps,
        campaignAddonEnded,
        prefix: isMock ? MOCK_PREFIX : '',
      }),
    });
  }
}
