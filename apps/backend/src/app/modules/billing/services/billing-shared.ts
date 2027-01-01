import type Stripe from 'stripe';
import { BILLING_INTERVALS, PURCHASABLE_PLAN_KEYS, type BillingInterval, type PurchasablePlanKey } from '@common';
import { env } from '../../../../env';
import { getStripe, isMockMode, stripe } from '../../../lib/stripe-platform-client';
import { logger } from '../../../logger';
import { TenantsRepo } from '../../auth/repositories/tenants.repo';
import { NOTHING_PAID_BEYOND, type StoredSubscription } from '../paid-quantity';
import { BillingRepo } from '../repositories/billing.repo';

/*
 * What both `BillingController` and `BillingWebhookService` use: the price-to-plan mapping, the
 * subscription-status rules, the narrowed tenant row, and the two repositories. Kept in one file so
 * the controller and the service read the same definitions and neither imports the other for them.
 */

/** Stripe price ID configured for each self-serve plan × billing interval (undefined in mock
 * mode / when unset). The annual prices are exactly 10× the monthly unit amounts — see the
 * Stripe ops comment in libs/common/src/lib/billing/plans.ts. */
export const PRICE_ID_BY_PLAN: Record<PurchasablePlanKey, Record<BillingInterval, string | undefined>> = {
  grassroots: { month: env.stripePlanGrassrootsPriceId, year: env.stripePlanGrassrootsAnnualPriceId },
  movement: { month: env.stripePlanMovementPriceId, year: env.stripePlanMovementAnnualPriceId },
};

/** Reverse-map a Stripe price ID back to our internal plan key + billing interval. */
export function planForPriceId(
  priceId: string | undefined | null,
): { plan: PurchasablePlanKey; interval: BillingInterval } | null {
  if (!priceId) return null;
  for (const plan of PURCHASABLE_PLAN_KEYS) {
    for (const interval of BILLING_INTERVALS) {
      const id = PRICE_ID_BY_PLAN[plan][interval];
      if (id && id === priceId) return { plan, interval };
    }
  }
  return null;
}

const EXTRA_SEAT_PRICE_ID: Record<BillingInterval, string | undefined> = {
  month: env.stripeExtraSeatPriceId,
  year: env.stripeExtraSeatAnnualPriceId,
};

/** The Stripe price of one extra staff seat. Throws when it is not configured. */
export function extraSeatPriceId(interval: BillingInterval): string {
  const id = EXTRA_SEAT_PRICE_ID[interval];
  if (!id) throw new Error(`Stripe Price ID is not configured for an extra staff seat (${interval})`);
  return id;
}

/** The line of a plan's subscription that bills extra staff seats. Undefined when there is none. */
export function extraSeatItem(items: readonly Stripe.SubscriptionItem[]): Stripe.SubscriptionItem | undefined {
  return items.find((item) => Object.values(EXTRA_SEAT_PRICE_ID).includes(item.price.id));
}

/** The line of a plan's subscription that bills the plan: any line that is not the extra seats. */
export function planItem(items: readonly Stripe.SubscriptionItem[]): Stripe.SubscriptionItem | undefined {
  const seats = extraSeatItem(items);
  return items.find((item) => planForPriceId(item.price.id) !== null) ?? items.find((item) => item !== seats);
}

/** Narrow a stored `tenants.subscription_interval` value (or any unknown) to a BillingInterval. */
export function asBillingInterval(value: unknown): BillingInterval {
  return value === 'year' ? 'year' : 'month';
}

/**
 * Statuses under which the stored Stripe subscription still exists and can be modified in-app
 * (switch, cancel, resume). `past_due` counts — a tenant whose renewal payment failed must still
 * be able to downgrade or cancel (REVIEW4 T1-10). Distinct from `hasSettledPlan` (active/trialing),
 * which answers "has this workspace settled on a plan", not "is there a live subscription object".
 */
const MODIFIABLE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'] as const;

export function isModifiableSubscriptionStatus(status: string | null | undefined): boolean {
  return (MODIFIABLE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status ?? '');
}

/** Statuses of a subscription Stripe will never charge again. It cannot be revived. */
const ENDED_SUBSCRIPTION_STATUSES = ['canceled', 'incomplete_expired'] as const;

export function isEndedSubscriptionStatus(status: string): boolean {
  return (ENDED_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

/** A new subscription whose first payment has not gone through yet. Stripe waits 23 hours for it. */
export const INCOMPLETE_STATUS = 'incomplete';

/** The first payment never went through, and the subscription is over. Stripe sends no `deleted` event for it. */
export const INCOMPLETE_EXPIRED_STATUS = 'incomplete_expired';

/** Stripe has stopped retrying the payment. The subscription still exists and can be paid to revive it. */
export const UNPAID_STATUS = 'unpaid';

/**
 * What an unpaid subscription gives the workspace: the Free plan, as after a cancellation. The caller
 * keeps `stripe_subscription_id`, so when the invoice is paid Stripe's `active` update restores the
 * plan from the price.
 */
export const UNPAID_PLAN_COLUMNS = {
  subscription_plan: 'free',
  subscription_status: UNPAID_STATUS,
  subscription_ends_at: null,
  subscription_quantity: 1,
  subscription_interval: 'month',
  extra_staff_seats: 0,
  ...NOTHING_PAID_BEYOND,
} as const;

/**
 * The Stripe API version stripe-node v22 targets (2025 "basil" and later) removed
 * `current_period_end` from the top-level Subscription object — it now lives on each
 * subscription item. Read it from the first item, and fall back to null on an unexpected
 * shape rather than throwing, so a webhook can never fail to activate a paid plan over a
 * missing timestamp (previously `new Date(undefined * 1000)` threw and left the tenant on
 * the free tier despite a successful charge).
 */
export function subscriptionPeriodEnd(subscription: Stripe.Subscription): string | null {
  const periodEnd = subscription.items.data[0]?.current_period_end;
  return typeof periodEnd === 'number' ? new Date(periodEnd * 1000).toISOString() : null;
}

/**
 * When the subscription ends, if a cancellation is planned. Stripe holds it in one of two fields:
 * `cancel_at_period_end` (our own cancel button) or a date in `cancel_at` (set in the Stripe dashboard).
 */
export function plannedCancellation(
  subscription: Pick<Stripe.Subscription, 'cancel_at' | 'cancel_at_period_end'>,
): { planned: false } | { planned: true; date: Date | null } {
  if (!subscription.cancel_at && !subscription.cancel_at_period_end) return { planned: false };
  return { planned: true, date: subscription.cancel_at ? new Date(subscription.cancel_at * 1000) : null };
}

/** The update that takes a planned cancellation back: Stripe takes only one of the two fields at a time. */
export function withoutCancellation(
  subscription: Pick<Stripe.Subscription, 'cancel_at' | 'cancel_at_period_end'>,
): { cancel_at: '' } | { cancel_at_period_end: false } {
  return subscription.cancel_at && !subscription.cancel_at_period_end
    ? { cancel_at: '' }
    : { cancel_at_period_end: false };
}

/**
 * True when Stripe refused a subscription cancel because there is nothing left to cancel: the
 * subscription is already canceled, or it no longer exists. Either way the workspace is not being
 * charged for it, which is the outcome the caller wanted. Same shape as the donations controller's
 * check of the same name (modules/donations/controller.ts).
 */
export function isAlreadyCancelledInStripe(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = 'code' in err ? err.code : undefined;
  const message = err instanceof Error ? err.message : '';
  return code === 'resource_missing' || /no such subscription|already (been )?canceled/i.test(message);
}

/**
 * Cancel immediately a subscription that a workspace has replaced with a newer one.
 *
 * The id to cancel is the OLD one, which the caller replaces on the workspace's row, so it has to be
 * passed in explicitly. Two callers can do this for one purchase: `checkout.session.completed`, and
 * the billing page's sync when it runs before that webhook. The second finds it already cancelled.
 *
 * Never throws. A failure here is secondary cleanup: the caller must still store the new
 * subscription id (that is the id Stripe will send future events for), and a webhook handler that
 * threw would be retried forever over a cleanup step. Failures are logged at error level so ops can
 * cancel the leftover subscription in the Stripe dashboard. No-ops in mock mode, matching every
 * other Stripe call in this file.
 */
export async function cancelSupersededSubscription(tenantId: string, subscriptionId: string): Promise<void> {
  if (isMockMode || !stripe) return;

  try {
    await getStripe().subscriptions.cancel(subscriptionId);
    logger.info(
      `[cancelSupersededSubscription] Cancelled superseded Stripe subscription ${subscriptionId} for tenant ${tenantId}`,
    );
  } catch (err) {
    if (isAlreadyCancelledInStripe(err)) {
      logger.info(
        `[cancelSupersededSubscription] Superseded Stripe subscription ${subscriptionId} for tenant ${tenantId} was ` +
          `already cancelled or no longer exists — nothing to do`,
      );
      return;
    }
    logger.error(
      { err },
      `[cancelSupersededSubscription] FAILED to cancel superseded Stripe subscription ${subscriptionId} for tenant ` +
        `${tenantId}. That subscription may still be billing — cancel it in the Stripe dashboard.`,
    );
  }
}

/** The billing page in the app, where Stripe sends the customer back to. */
export function billingPageUrl(): string {
  return `${env.appUrl.replace(/\/+$/, '')}/workspace/billing`;
}

/**
 * Create a Stripe Checkout page that starts a subscription. Returns its address.
 *
 * Stripe Tax: `customer_update.address: 'auto'` saves the checkout billing address onto the Customer (we
 * always pass an existing `customer`, so Checkout needs explicit permission to write it back) — renewal
 * invoices reuse it as the tax location. `name: 'auto'` is required by Stripe for tax_id_collection with
 * an existing customer. Tax is only charged in jurisdictions with an active registration in the
 * Dashboard; elsewhere it computes to zero.
 */
export async function createSubscriptionCheckout(input: {
  tenantId: string;
  customerId: string;
  lineItems: { price: string; quantity: number }[];
  /** Put on both the session and the subscription, which the webhook reads. */
  metadata?: Record<string, string>;
  /** What the billing page finds in its address after the payment. */
  successQuery: string;
  /** The page to return to, when it is not the billing page. */
  returnUrl?: string;
}): Promise<string | null> {
  const metadata = { ...input.metadata, tenantId: input.tenantId };
  const session = await getStripe().checkout.sessions.create({
    customer: input.customerId,
    payment_method_types: ['card'],
    line_items: input.lineItems,
    mode: 'subscription',
    automatic_tax: { enabled: true },
    billing_address_collection: 'required',
    customer_update: { address: 'auto', name: 'auto' },
    tax_id_collection: { enabled: true },
    success_url: `${input.returnUrl ?? billingPageUrl()}?${input.successQuery}`,
    cancel_url: input.returnUrl ?? billingPageUrl(),
    subscription_data: { metadata },
    metadata,
  });
  return session.url;
}

export const tenantsRepo = new TenantsRepo();
export const billingRepo = new BillingRepo();

/** The subset of `tenants` columns the webhook/reconciliation paths read — `getOneBy` selects
 * every column (no subset requested), so narrowing to just these is honest, not a type lie; see
 * pplcrm-any-exceptions §2. */
export interface TenantBillingRow extends StoredSubscription {
  id: string;
  subscription_status: string | null;
  subscription_interval: BillingInterval;
  stripe_customer_id: string | null;
  campaign_addon_subscription_id: string | null;
  campaign_addon_status: string | null;
  campaign_addon_ends_at: Date | null;
  campaign_addon_cancelled: boolean;
  domain_addon_subscription_id: string | null;
  domain_addon_status: string | null;
  domain_addon_ends_at: Date | null;
  domain_addon_cancelled: boolean;
  extra_staff_seats: number;
}

export function asTenantBillingRow(row: unknown): TenantBillingRow | undefined {
  if (!row || typeof row !== 'object') return undefined;
  const r = row as Record<string, unknown>;
  if (typeof r['id'] !== 'string') return undefined;
  return {
    id: r['id'],
    subscription_plan: typeof r['subscription_plan'] === 'string' ? r['subscription_plan'] : null,
    subscription_status: typeof r['subscription_status'] === 'string' ? r['subscription_status'] : null,
    subscription_quantity: typeof r['subscription_quantity'] === 'number' ? r['subscription_quantity'] : null,
    subscription_paid_quantity:
      typeof r['subscription_paid_quantity'] === 'number' ? r['subscription_paid_quantity'] : null,
    subscription_paid_until: r['subscription_paid_until'] instanceof Date ? r['subscription_paid_until'] : null,
    subscription_interval: asBillingInterval(r['subscription_interval']),
    stripe_customer_id: typeof r['stripe_customer_id'] === 'string' ? r['stripe_customer_id'] : null,
    stripe_subscription_id: typeof r['stripe_subscription_id'] === 'string' ? r['stripe_subscription_id'] : null,
    campaign_addon_subscription_id:
      typeof r['campaign_addon_subscription_id'] === 'string' ? r['campaign_addon_subscription_id'] : null,
    campaign_addon_status: typeof r['campaign_addon_status'] === 'string' ? r['campaign_addon_status'] : null,
    campaign_addon_ends_at: r['campaign_addon_ends_at'] instanceof Date ? r['campaign_addon_ends_at'] : null,
    campaign_addon_cancelled: r['campaign_addon_cancelled'] === true,
    domain_addon_subscription_id:
      typeof r['domain_addon_subscription_id'] === 'string' ? r['domain_addon_subscription_id'] : null,
    domain_addon_status: typeof r['domain_addon_status'] === 'string' ? r['domain_addon_status'] : null,
    domain_addon_ends_at: r['domain_addon_ends_at'] instanceof Date ? r['domain_addon_ends_at'] : null,
    domain_addon_cancelled: r['domain_addon_cancelled'] === true,
    extra_staff_seats: typeof r['extra_staff_seats'] === 'number' ? r['extra_staff_seats'] : 0,
  };
}
