import type Stripe from 'stripe';
import {
  bracketIndexForSubscribers,
  getPlanDef,
  maxQuantity,
  PLANS_BY_KEY,
  type BillingInterval,
  type PlanKey,
} from '@common';
import { env } from '../../../../env';
import { emitDomainEvent } from '../../../lib/domain-events';
import { queueSkippedHouseholds } from '../../../lib/gis/geocode-queue';
import { html, type TrustedHtml } from '../../../lib/html-escape';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { getStripe, isMockMode, stripe } from '../../../lib/stripe-platform-client';
import { logger } from '../../../logger';
import { exceededSubscriberCap } from '../../newsletters/send-guards';
import { SettingsRepo } from '../../settings/repositories/settings.repo';
import { syncInboxPurgeSchedule } from '../inbox-purge';
import { syncSubscriptionQuantity } from '../subscription-sync';
import { countEmailableSubscribers, getPlanLimits } from '../usage-limits';
import {
  asTenantBillingRow,
  billingRepo,
  isAlreadyCancelledInStripe,
  isModifiableSubscriptionStatus,
  planForPriceId,
  subscriptionPeriodEnd,
  tenantsRepo,
  UNPAID_PLAN_COLUMNS,
  UNPAID_STATUS,
  type TenantBillingRow,
} from './billing-shared';

/**
 * Cancel the subscription a workspace is about to stop storing, immediately.
 *
 * Parallels `cancelSubscriptionImmediately` in subscription-sync.ts, which cancels whatever id the
 * tenant row currently holds. Here the id to cancel is the OLD one that the incoming
 * checkout.session.completed is about to overwrite, so it has to be passed in explicitly.
 *
 * Never throws. A failure here is secondary cleanup: the caller must still store the new
 * subscription id (that is the id Stripe will send future events for), and a webhook handler that
 * threw would be retried forever over a cleanup step. Failures are logged at error level so ops can
 * cancel the leftover subscription in the Stripe dashboard. No-ops in mock mode, matching every
 * other Stripe call in this file.
 */
async function cancelSupersededSubscription(tenantId: string, subscriptionId: string): Promise<void> {
  if (isMockMode || !stripe) return;

  try {
    await getStripe().subscriptions.cancel(subscriptionId);
    logger.info(
      `[processWebhookEvent] Cancelled superseded Stripe subscription ${subscriptionId} for tenant ${tenantId}`,
    );
  } catch (err) {
    if (isAlreadyCancelledInStripe(err)) {
      logger.info(
        `[processWebhookEvent] Superseded Stripe subscription ${subscriptionId} for tenant ${tenantId} was ` +
          `already cancelled or no longer exists — nothing to do`,
      );
      return;
    }
    logger.error(
      { err },
      `[processWebhookEvent] FAILED to cancel superseded Stripe subscription ${subscriptionId} for tenant ` +
        `${tenantId}. That subscription may still be billing — cancel it in the Stripe dashboard.`,
    );
  }
}

const settingsRepo = new SettingsRepo();

/** Dedup flag prefix shared with `usage-limits.ts`'s notify-then-adjust bracket alerts — cleared
 * here once a cycle-boundary downgrade lands, so a future re-growth past the same bracket sends
 * a fresh notice instead of staying suppressed forever. */
const BRACKET_FLAG_PREFIX = 'bracket_';

async function clearBracketFlags(tenantId: string, adminUserId: string): Promise<void> {
  const row = await settingsRepo.getByKey({ tenant_id: tenantId, key: 'billing.limit_alerts_sent' });
  if (!row?.value) return;

  const parsed = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  if (!parsed || typeof parsed !== 'object') return;

  const alertSettings: Record<string, boolean> = { ...parsed };
  let changed = false;
  for (const key of Object.keys(alertSettings)) {
    if (key.startsWith(BRACKET_FLAG_PREFIX) && alertSettings[key]) {
      alertSettings[key] = false;
      changed = true;
    }
  }
  if (!changed) return;

  await settingsRepo.upsertMany({
    tenant_id: tenantId,
    user_id: adminUserId,
    entries: [{ key: 'billing.limit_alerts_sent', value: alertSettings }],
  });
}

/**
 * Cycle-boundary downgrade reconciliation (base plan §4): notify-then-adjust only ever moves the
 * billed quantity *up* mid-cycle (see `usage-limits.checkTenantUsage`) — a shrink in emailable
 * subscribers is applied here instead, on `invoice.paid`, which proves we've just crossed a
 * billing-cycle boundary. No-ops for free/enterprise (no Stripe quantity to reconcile).
 */
async function reconcileDowngradeOnInvoicePaid(dbTenant: TenantBillingRow): Promise<void> {
  const plan = getPlanDef(dbTenant.subscription_plan) ?? PLANS_BY_KEY.free;
  if (!plan.purchasable) return;

  const billedQuantity = dbTenant.subscription_quantity ?? 1;
  const subscribers = await countEmailableSubscribers(dbTenant.id, tenantsRepo.db);
  const targetQuantity = bracketIndexForSubscribers(plan.key, subscribers);

  if (targetQuantity !== null && targetQuantity < billedQuantity) {
    await syncSubscriptionQuantity(dbTenant.id, targetQuantity);
    await clearBracketFlags(dbTenant.id, dbTenant.admin_id ?? dbTenant.id);
  }
}

/**
 * Applies a platform Stripe event (a workspace's own pplCRM subscription) to the `tenants` row and
 * runs what follows from it: the inbox-purge schedule, the address-lookup queue and the emails.
 *
 * `processWebhookEvent` is what the Stripe webhook worker calls. `handleSubscriptionChange`,
 * `queueSkippedLookups` and `getDowngradeImpact` are public because `BillingController` also uses
 * them, for the plan changes made inside the app; the controller holds one instance.
 */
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
    publishedForms: number;
  }> {
    const countOf = async (rows: Promise<{ n: string | number | bigint } | undefined>): Promise<number> =>
      Number((await rows)?.n ?? 0);

    const [publishedForms, apiKeys, activeAutomations] = await Promise.all([
      countOf(billingRepo.countPublishedForms(auth.tenant_id)),
      countOf(billingRepo.countApiKeys(auth.tenant_id)),
      countOf(billingRepo.countActiveWorkflows(auth.tenant_id)),
    ]);

    return { activeAutomations, apiKeys, publishedForms };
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
   * `tenants` row, after cancelling an older subscription that row still pointed at, then runs the
   * plan-change side effects. Does nothing when the session has no tenant id or no subscription id.
   */
  private async handleCheckoutSessionCompleted(event: Stripe.CheckoutSessionCompletedEvent): Promise<void> {
    const session = event.data.object as Stripe.Checkout.Session;
    const tenantId = session.metadata?.['tenantId'];
    const subscriptionId = session.subscription as string;
    const customerId = session.customer as string;

    if (tenantId && subscriptionId) {
      // Two completed checkout sessions (two tabs, back button) create two live subscriptions
      // — Stripe cancels neither, and the stored id below is about to become the new one, so
      // the old subscription would keep billing with nothing left pointing at it. Name both ids
      // loudly, then cancel the OLD one: a customer who completed a second checkout wants the
      // subscription they just bought (T2-10b).
      const existing = asTenantBillingRow(await tenantsRepo.getOneBy('id', { tenant_id: tenantId, value: tenantId }));
      if (
        existing?.stripe_subscription_id &&
        existing.stripe_subscription_id !== subscriptionId &&
        existing.subscription_status === UNPAID_STATUS
      ) {
        // Choosing a plan again is how an owner leaves an unpaid subscription. The old one would
        // otherwise keep writing invoices.
        await cancelSupersededSubscription(tenantId, existing.stripe_subscription_id);
      } else if (
        existing?.stripe_subscription_id &&
        existing.stripe_subscription_id !== subscriptionId &&
        isModifiableSubscriptionStatus(existing.subscription_status)
      ) {
        logger.error(
          `[processWebhookEvent] checkout.session.completed created subscription ${subscriptionId} for ` +
            `tenant ${tenantId}, which already has live subscription ${existing.stripe_subscription_id} ` +
            `stored — the tenant is now paying for TWO subscriptions. Cancelling the older one.`,
        );
        // Never throws: if Stripe refuses, the new id below is still stored (it is the id
        // Stripe sends future events for) and the failure is logged for ops.
        await cancelSupersededSubscription(tenantId, existing.stripe_subscription_id);
      }

      const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
      const item = subscription.items.data[0];
      const priceMatch = planForPriceId(item?.price.id);
      const planName: PlanKey = priceMatch?.plan ?? 'free';
      const interval: BillingInterval = priceMatch?.interval ?? 'month';
      const quantity = item?.quantity ?? 1;

      await tenantsRepo.update({
        tenant_id: tenantId,
        id: tenantId,
        row: {
          stripe_customer_id: customerId,
          stripe_subscription_id: subscriptionId,
          subscription_plan: planName,
          subscription_status: subscription.status,
          subscription_ends_at: subscriptionPeriodEnd(subscription),
          subscription_quantity: quantity,
          subscription_interval: interval,
        },
      });
      logger.info(`Plan activated successfully for Tenant ID: ${tenantId}`);
      try {
        await this.handleSubscriptionChange(tenantId, planName, quantity, false, interval);
      } catch (mailErr) {
        logger.error({ err: mailErr }, 'Failed to send subscription changed email on checkout.session.completed');
      }
    }
  }

  /**
   * `customer.subscription.updated`: copies the plan, status, period end, quantity and interval of
   * the stored subscription onto the `tenants` row, or moves the workspace to Free when the
   * subscription is unpaid. Returns without writing when no workspace has the customer id, or when
   * the event is for a subscription other than the stored one.
   */
  private async handleSubscriptionUpdated(event: Stripe.CustomerSubscriptionUpdatedEvent): Promise<void> {
    const subscription = event.data.object as Stripe.Subscription;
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
      const item = subscription.items.data[0];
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

      await tenantsRepo.update({
        tenant_id: dbTenant.id,
        id: dbTenant.id,
        row: {
          stripe_subscription_id: subscriptionId,
          subscription_plan: planName,
          subscription_status: subscription.status,
          subscription_ends_at: subscriptionPeriodEnd(subscription),
          subscription_quantity: quantity,
          subscription_interval: interval,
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
        },
      });
      logger.info(`Subscription canceled for Tenant ID: ${dbTenant.id}`);
      try {
        // An unpaid workspace was already told when it moved to Free.
        const notify = dbTenant.subscription_status !== UNPAID_STATUS;
        await this.handleSubscriptionChange(dbTenant.id, 'free', 1, false, 'month', notify);
      } catch (mailErr) {
        logger.error(
          { err: mailErr },
          'Failed to send subscription cancellation email on customer.subscription.deleted',
        );
      }
    }
  }

  /**
   * `invoice.paid`: lowers the billed quantity when the subscriber count has shrunk, emits the
   * `payment.event` domain event for the owner's person record, and emails the owner a receipt.
   */
  private async handleInvoicePaid(event: Stripe.InvoicePaidEvent): Promise<void> {
    const invoice = event.data.object as Stripe.Invoice;
    const customerId = invoice.customer as string;
    const dbTenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('stripe_customer_id', {
        tenant_id: '1',
        value: customerId,
      }),
    );

    if (dbTenant) {
      try {
        await reconcileDowngradeOnInvoicePaid(dbTenant);
      } catch (err) {
        logger.error({ err }, 'Failed to reconcile bracket downgrade on invoice.paid');
      }

      const admin = await billingRepo.findUserEmailById(dbTenant.admin_id);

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
        const amountPaid = invoice.amount_paid / 100;
        const pdfUrl = invoice.hosted_invoice_url || '';

        // Tax total: on the basil-era API versions stripe-node v22 targets, the invoice tax
        // total lives in the `total_taxes` array (the legacy top-level `invoice.tax` is gone).
        // Omitted when absent or zero so a receipt can never fail over a tax field.
        const totalTax = Array.isArray(invoice.total_taxes)
          ? invoice.total_taxes.reduce((sum, tax) => sum + (tax?.amount || 0), 0)
          : 0;
        const taxLineText = totalTax > 0 ? `\n- Tax: $${(totalTax / 100).toFixed(2)}` : '';
        const taxLineHtml = totalTax > 0 ? html`<li><strong>Tax</strong>: $${(totalTax / 100).toFixed(2)}</li>` : '';

        // Build charges summary
        let summaryOfCharges = '';
        let summaryOfChargesHtml: TrustedHtml | '' = '';
        if (invoice.lines && Array.isArray(invoice.lines.data)) {
          summaryOfCharges =
            '\nSummary of Charges:\n' +
            invoice.lines.data
              .map((line) => {
                const lineAmt = (line.amount || 0) / 100;
                return `- ${line.description || 'Subscription item'}: $${lineAmt.toFixed(2)}${line.quantity ? ` (Qty: ${line.quantity})` : ''}`;
              })
              .join('\n') +
            taxLineText;

          summaryOfChargesHtml = html`<div class="panel">
            <p><strong>Summary of charges:</strong></p>
            <ul>
              ${invoice.lines.data.map((line) => {
                const lineAmt = (line.amount || 0) / 100;
                return html`<li>
                  <strong>${line.description || 'Subscription item'}</strong>:
                  $${lineAmt.toFixed(2)}${line.quantity ? ` (Qty: ${line.quantity})` : ''}
                </li>`;
              })}${taxLineHtml}
            </ul>
          </div>`;
        }

        await mailService.sendMail({
          to: admin.email,
          subject: `Receipt for your pplCRM subscription`,
          text: `Hi ${admin.first_name || 'there'},\n\nThis is a receipt confirming your subscription payment of $${amountPaid.toFixed(2)} was processed.\n\n${summaryOfCharges}\n\nView invoice: ${pdfUrl}`,
          html: html`<h2>Payment received</h2>
            <p>Hi ${admin.first_name || 'there'},</p>
            <p>
              This is a receipt confirming your subscription payment of
              <strong>$${amountPaid.toFixed(2)}</strong> was processed.
            </p>
            ${summaryOfChargesHtml}
            <div class="btn-container">
              <a href="${pdfUrl}" class="btn">View invoice</a>
            </div>`,
        });
      }
    }
  }

  /**
   * `invoice.payment_failed`: emits the `payment.event` domain event for the owner's person record
   * and emails the owner that the payment failed, with a link to the billing page.
   */
  private async handleInvoicePaymentFailed(event: Stripe.InvoicePaymentFailedEvent): Promise<void> {
    const invoice = event.data.object as Stripe.Invoice;
    const customerId = invoice.customer as string;
    const dbTenant = (await tenantsRepo.getOneBy('stripe_customer_id', {
      tenant_id: '1',
      value: customerId,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic-read result collapses to {}; see pplcrm-any-exceptions
    })) as any;

    if (dbTenant) {
      const admin = await billingRepo.findUserEmailById(dbTenant.admin_id);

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
        const billingPageUrl = `${env.appUrl}/workspace/billing`;
        const amountDue = (invoice.amount_due || 0) / 100;
        await mailService.sendMail({
          to: admin.email,
          subject: `Action needed: your pplCRM subscription payment failed`,
          text: `Hi ${admin.first_name || 'there'},\n\nWe were unable to process the subscription payment of $${amountDue.toFixed(2)} for your organization.\n\nPlease update your payment card to prevent suspension of your organization's account.\n\nUpdate billing information here: ${billingPageUrl}`,
          html: html`<h2>Payment failed</h2>
            <p>Hi ${admin.first_name || 'there'},</p>
            <p>
              We were unable to process the subscription payment of <strong>$${amountDue.toFixed(2)}</strong> for your
              organization.
            </p>
            <p>Please update your payment card to prevent suspension of your organization's account.</p>
            <div class="btn-container">
              <a href="${billingPageUrl}" class="btn">Update payment method</a>
            </div>`,
        });
      }
    }
  }

  /** Never throws: a failure here must not undo or hide the plan change it follows. */
  public async queueSkippedLookups(tenantId: string): Promise<void> {
    try {
      await queueSkippedHouseholds(tenantsRepo.db, tenantId);
    } catch (err) {
      logger.error({ err }, `Failed to queue address lookups after a plan change for tenant ${tenantId}`);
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

    // 0. Keep the synced-inbox purge schedule in step with the plan: a downgrade to Free starts
    // the 30-day deletion clock, an upgrade (including inside the window) cancels it. Runs
    // regardless of `notify` — it's an idempotent state mirror, not a notification.
    try {
      await syncInboxPurgeSchedule(tenantsRepo.db, tenantId);
    } catch (err) {
      logger.error({ err }, `Failed to sync inbox purge schedule for tenant ${tenantId}`);
    }
    // Same for addresses saved on a plan without geocoding: an upgrade to Movement looks them up.
    await this.queueSkippedLookups(tenantId);

    if (!notify) return;

    // 1. Reset limit alert settings
    await billingRepo.deleteLimitAlertsSent(tenantId);

    // 2. Fetch admin user (Organization Owner)
    if (!tenant.admin_id) return;
    const admin = await billingRepo.findUserEmailById(String(tenant.admin_id));

    if (!admin?.email) return;

    // A landing on Free is a downgrade, not a welcome: the email's job is to say exactly what
    // just shut off and what happens next — the Stripe-portal cancel path shows no warning
    // beforehand, so this message is the education (decision 2026-08-01).
    if ((getPlanDef(planName)?.key ?? 'free') === 'free') {
      await this.sendDowngradeEducationEmail(tenantId, admin, isMock, tenant.subscription_status === UNPAID_STATUS);
      return;
    }

    {
      const planLimits = getPlanLimits(planName, quantity, interval);
      const billingPageUrl = `${env.appUrl}/workspace/billing`;
      const mockPrefix = isMock ? '[MOCK] ' : '';
      const fmt = (n: number): string => (Number.isFinite(n) ? n.toLocaleString() : 'Unlimited');

      const mailService = new TransactionalEmailService({ defaultAudience: 'account' });
      const planLabel = planName.charAt(0).toUpperCase() + planName.slice(1);
      await mailService.sendMail({
        to: admin.email,
        subject: `${mockPrefix}Welcome to the ${planLabel} plan`,
        text: `Hi ${admin.first_name || 'there'},\n\n${mockPrefix}Your subscription has been updated.\n\nNew plan: ${planLabel}\nPrice: ${planLimits.price}\n\nPlan limits:\n- Email subscribers: ${fmt(planLimits.subscribers)}\n- User seats: ${fmt(planLimits.seats)}\n- Monthly emails: ${fmt(planLimits.emails)} outbound emails\n\nManage your billing here: ${billingPageUrl}`,
        html: html`<h2>Subscription updated</h2>
          <p>Hi ${admin.first_name || 'there'},</p>
          <p>${mockPrefix}Your subscription has been updated. Welcome to the <strong>${planLabel}</strong> plan.</p>
          <div class="panel">
            <p><strong>Price:</strong> ${planLimits.price}</p>
            <ul>
              <li><strong>Email subscribers:</strong> up to ${fmt(planLimits.subscribers)}</li>
              <li><strong>User seats:</strong> up to ${fmt(planLimits.seats)}</li>
              <li><strong>Monthly emails:</strong> up to ${fmt(planLimits.emails)} outbound emails</li>
            </ul>
          </div>
          <div class="btn-container">
            <a href="${billingPageUrl}" class="btn">Manage billing</a>
          </div>`,
      });
    }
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
    isMock: boolean,
    isUnpaid: boolean,
  ): Promise<void> {
    if (!admin.email) return;
    const db = tenantsRepo.db;

    const impact = await this.getDowngradeImpact({ tenant_id: tenantId });
    const subscribers = await countEmailableSubscribers(tenantId, db);
    const overCap = exceededSubscriberCap('free', 1, subscribers);
    const tenantRow = await billingRepo.findInboxPurgeSchedule(tenantId);
    const purgeAt = tenantRow?.inbox_purge_scheduled_at ? new Date(tenantRow.inbox_purge_scheduled_at) : null;
    const purgeDateLabel = purgeAt
      ? purgeAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
      : null;

    const changes: string[] = [];
    if (overCap != null) {
      changes.push(
        `Newsletter sending is blocked: your workspace has ${subscribers.toLocaleString()} emailable subscribers, ` +
          `and the Free plan includes up to ${overCap.toLocaleString()}. Reduce your emailable list to ` +
          `${overCap.toLocaleString()} or fewer (remove email addresses or mark people Do Not Contact), or upgrade, ` +
          `to send again.`,
      );
    }
    if (purgeDateLabel) {
      changes.push(
        `The shared inbox is closed, mailbox sync has stopped, and the email synced from your mailbox will be ` +
          `permanently deleted on ${purgeDateLabel}. Upgrading before then restores the inbox intact; after that ` +
          `date the mail cannot be recovered, even if you subscribe again.`,
      );
    }
    if (impact.publishedForms > 0) {
      const s = impact.publishedForms === 1 ? '' : 's';
      changes.push(`Your ${impact.publishedForms} published form${s} no longer accept${s ? '' : 's'} submissions.`);
    }
    if (impact.apiKeys > 0) {
      const s = impact.apiKeys === 1 ? '' : 's';
      changes.push(`Your ${impact.apiKeys} API key${s} stopped working, and integrations using them will fail.`);
    }
    if (impact.activeAutomations > 0) {
      const s = impact.activeAutomations === 1 ? '' : 's';
      changes.push(`Your ${impact.activeAutomations} active automation${s} stopped processing and will not send.`);
    }

    const keeps =
      'Everything else stays in place: your contacts, households, newsletters and reports are untouched. ' +
      'The Free plan includes up to 1,000 emailable subscribers, 2,000 emails per month, 2 staff seats and 1 GB of storage.';
    const billingPageUrl = `${env.appUrl}/workspace/billing`;
    const mockPrefix = isMock ? '[MOCK] ' : '';
    const mailService = new TransactionalEmailService({ defaultAudience: 'account' });
    const reason = isUnpaid
      ? 'Stripe could not collect your subscription payment and has stopped trying, so your workspace is now on the Free plan.'
      : 'Your paid subscription has ended and your workspace is now on the Free plan.';
    const wayBack = isUnpaid
      ? 'To restore your paid plan, open Invoices & payment method on the billing page and pay the latest invoice.'
      : 'Resubscribe any time on the billing page.';

    const changesText = changes.length > 0 ? `What changed:\n${changes.map((c) => `- ${c}`).join('\n')}\n\n` : '';
    const changesHtml =
      changes.length > 0
        ? html`<ul>
            ${changes.map((c) => html`<li>${c}</li>`)}
          </ul>`
        : '';

    await mailService.sendMail({
      to: admin.email,
      subject: `${mockPrefix}Your workspace is now on the Free plan — here is what changed`,
      text: `Hi ${admin.first_name || 'there'},

${mockPrefix}${reason}

${changesText}${keeps}

${wayBack}

${billingPageUrl}`,
      html: html`<h2>Your workspace is now on the Free plan</h2>
        <p>Hi ${admin.first_name || 'there'},</p>
        <p>${mockPrefix}${reason}</p>
        ${
          changes.length > 0
            ? html`<div class="panel">
                <p><strong>What changed:</strong></p>
                ${changesHtml}
              </div>`
            : ''
        }
        <p>${keeps}</p>
        <p>${wayBack}</p>
        <div class="btn-container">
          <a href="${billingPageUrl}" class="btn">Manage billing</a>
        </div>`,
    });
  }
}
