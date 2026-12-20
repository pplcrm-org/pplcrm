import { sql } from 'kysely';
import type Stripe from 'stripe';
import {
  BILLING_INTERVALS,
  bracketIndexForSubscribers,
  getPlanDef,
  hasSettledPlan,
  maxQuantity,
  PLANS_BY_KEY,
  priceForQuantity,
  PURCHASABLE_PLAN_KEYS,
  type BillingInterval,
  type PlanKey,
  type PurchasablePlanKey,
} from '@common';
import { env } from '../../../env';
import { BadRequestError, ForbiddenError, NotFoundError, PreconditionFailedError } from '../../errors/app-errors';
import { queueSkippedHouseholds } from '../../lib/gis/geocode-queue';
import { STRIPE_EVENT_MAX_ATTEMPTS } from '../../lib/jobs/webhook-retry-policy';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { logger } from '../../logger';
import { emitDomainEvent } from '../../lib/domain-events';
import { TenantsRepo } from '../auth/repositories/tenants.repo';
import { SettingsRepo } from '../settings/repositories/settings.repo';
import { WebhookEventsRepo } from './repositories/webhook-events.repo';
import { assertMockModeAllowed, getStripe, isMockMode, stripe } from '../../lib/stripe-platform-client';
import { syncSubscriptionQuantity } from './subscription-sync';
import { syncInboxPurgeSchedule } from './inbox-purge';
import { countEmailableSubscribers, getPlanLimits } from './usage-limits';
import { exceededSubscriberCap } from '../newsletters/send-guards';
import { html, type TrustedHtml } from '../../lib/html-escape';

/** Stripe price ID configured for each self-serve plan × billing interval (undefined in mock
 * mode / when unset). The annual prices are exactly 10× the monthly unit amounts — see the
 * Stripe ops comment in libs/common/src/lib/billing/plans.ts. */
const PRICE_ID_BY_PLAN: Record<PurchasablePlanKey, Record<BillingInterval, string | undefined>> = {
  grassroots: { month: env.stripePlanGrassrootsPriceId, year: env.stripePlanGrassrootsAnnualPriceId },
  movement: { month: env.stripePlanMovementPriceId, year: env.stripePlanMovementAnnualPriceId },
};

/** Reverse-map a Stripe price ID back to our internal plan key + billing interval. */
function planForPriceId(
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

/** Narrow a stored `tenants.subscription_interval` value (or any unknown) to a BillingInterval. */
function asBillingInterval(value: unknown): BillingInterval {
  return value === 'year' ? 'year' : 'month';
}

/**
 * Statuses under which the stored Stripe subscription still exists and can be modified in-app
 * (switch, cancel, resume). `past_due` counts — a tenant whose renewal payment failed must still
 * be able to downgrade or cancel (REVIEW4 T1-10). Distinct from `hasSettledPlan` (active/trialing),
 * which answers "has this workspace settled on a plan", not "is there a live subscription object".
 */
const MODIFIABLE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'] as const;

function isModifiableSubscriptionStatus(status: string | null | undefined): boolean {
  return (MODIFIABLE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status ?? '');
}

/** Stripe has stopped retrying the payment. The subscription still exists and can be paid to revive it. */
const UNPAID_STATUS = 'unpaid';

/**
 * What an unpaid subscription gives the workspace: the Free plan, as after a cancellation. The caller
 * keeps `stripe_subscription_id`, so when the invoice is paid Stripe's `active` update restores the
 * plan from the price.
 */
const UNPAID_PLAN_COLUMNS = {
  subscription_plan: 'free',
  subscription_status: UNPAID_STATUS,
  subscription_ends_at: null,
  subscription_quantity: 1,
  subscription_interval: 'month',
} as const;

/**
 * The Stripe API version stripe-node v22 targets (2025 "basil" and later) removed
 * `current_period_end` from the top-level Subscription object — it now lives on each
 * subscription item. Read it from the first item, and fall back to null on an unexpected
 * shape rather than throwing, so a webhook can never fail to activate a paid plan over a
 * missing timestamp (previously `new Date(undefined * 1000)` threw and left the tenant on
 * the free tier despite a successful charge).
 */
function subscriptionPeriodEnd(subscription: Stripe.Subscription): string | null {
  const periodEnd = subscription.items.data[0]?.current_period_end;
  return typeof periodEnd === 'number' ? new Date(periodEnd * 1000).toISOString() : null;
}

/**
 * True when Stripe refused a subscription cancel because there is nothing left to cancel: the
 * subscription is already canceled, or it no longer exists. Either way the workspace is not being
 * charged for it, which is the outcome the caller wanted. Same shape as the donations controller's
 * check of the same name (modules/donations/controller.ts).
 */
function isAlreadyCancelledInStripe(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = 'code' in err ? err.code : undefined;
  const message = err instanceof Error ? err.message : '';
  return code === 'resource_missing' || /no such subscription|already (been )?canceled/i.test(message);
}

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

const tenantsRepo = new TenantsRepo();
const settingsRepo = new SettingsRepo();
const webhookEventsRepo = new WebhookEventsRepo();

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

/** The subset of `tenants` columns the webhook/reconciliation paths read — `getOneBy` selects
 * every column (no subset requested), so narrowing to just these is honest, not a type lie; see
 * pplcrm-any-exceptions §2. */
interface TenantBillingRow {
  id: string;
  admin_id: string | null;
  subscription_plan: string | null;
  subscription_status: string | null;
  subscription_quantity: number | null;
  subscription_interval: BillingInterval;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
}

function asTenantBillingRow(row: unknown): TenantBillingRow | undefined {
  if (!row || typeof row !== 'object') return undefined;
  const r = row as Record<string, unknown>;
  if (typeof r['id'] !== 'string') return undefined;
  return {
    id: r['id'],
    admin_id: typeof r['admin_id'] === 'string' ? r['admin_id'] : null,
    subscription_plan: typeof r['subscription_plan'] === 'string' ? r['subscription_plan'] : null,
    subscription_status: typeof r['subscription_status'] === 'string' ? r['subscription_status'] : null,
    subscription_quantity: typeof r['subscription_quantity'] === 'number' ? r['subscription_quantity'] : null,
    subscription_interval: asBillingInterval(r['subscription_interval']),
    stripe_customer_id: typeof r['stripe_customer_id'] === 'string' ? r['stripe_customer_id'] : null,
    stripe_subscription_id: typeof r['stripe_subscription_id'] === 'string' ? r['stripe_subscription_id'] : null,
  };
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

export class BillingController {
  constructor() {
    if (isMockMode) {
      logger.info('[BillingController] Running in Mock Mode (no Stripe secret key provided)');
    }
  }

  private getFrontendUrl(): string {
    return env.appUrl.replace(/\/+$/, '');
  }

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
    const db = tenantsRepo.db;
    const countOf = async (rows: Promise<{ n: string | number | bigint } | undefined>): Promise<number> =>
      Number((await rows)?.n ?? 0);

    const [publishedForms, apiKeys, activeAutomations] = await Promise.all([
      countOf(
        db
          .selectFrom('web_forms')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('tenant_id', '=', auth.tenant_id)
          .where('status', '=', 'published')
          .executeTakeFirst(),
      ),
      countOf(
        db
          .selectFrom('workspace_api_keys')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('tenant_id', '=', auth.tenant_id)
          .executeTakeFirst(),
      ),
      countOf(
        db
          .selectFrom('workflows')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('tenant_id', '=', auth.tenant_id)
          .where('status', '=', 'active')
          .executeTakeFirst(),
      ),
    ]);

    return { activeAutomations, apiKeys, publishedForms };
  }

  public async getBillingDetails(auth: { tenant_id: string }) {
    const tenant = (await tenantsRepo.getOneBy('id', {
      tenant_id: auth.tenant_id,
      value: auth.tenant_id,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic-read result collapses to {}; see pplcrm-any-exceptions
    })) as any;

    if (!tenant) {
      throw new Error('Tenant not found');
    }

    // Whether a period-end cancellation is already scheduled. Read live from Stripe (we do not
    // store the flag) so the page can show "your plan ends on X" and offer to resume; a Stripe
    // hiccup degrades to `false` rather than failing the whole billing page.
    let cancelAtPeriodEnd = false;
    if (
      !isMockMode &&
      stripe &&
      tenant.stripe_subscription_id &&
      isModifiableSubscriptionStatus(tenant.subscription_status)
    ) {
      try {
        const subscription = await getStripe().subscriptions.retrieve(String(tenant.stripe_subscription_id));
        cancelAtPeriodEnd = !!subscription.cancel_at_period_end;
      } catch (err) {
        logger.warn({ err }, `[getBillingDetails] Could not read cancel_at_period_end for tenant ${auth.tenant_id}`);
      }
    }

    return {
      plan: tenant.subscription_plan || 'free',
      status: tenant.subscription_status || 'inactive',
      interval: asBillingInterval(tenant.subscription_interval),
      endsAt: tenant.subscription_ends_at ? new Date(tenant.subscription_ends_at) : null,
      stripeCustomerId: tenant.stripe_customer_id || null,
      stripeSubscriptionId: tenant.stripe_subscription_id || null,
      hasActiveSubscription: hasSettledPlan(tenant.subscription_status),
      // A Stripe subscription exists and can be changed in-app (switch/cancel/resume) — includes
      // `past_due`, so a tenant whose card failed can still downgrade or cancel (REVIEW4 T1-10).
      canModifySubscription:
        !!tenant.stripe_subscription_id && isModifiableSubscriptionStatus(tenant.subscription_status),
      cancelAtPeriodEnd,
      isMockMode,
    };
  }

  /**
   * Cancel the live paid subscription at period end, from inside the app. This is the educated
   * cancellation path (decision 2026-08-01): the billing page shows the full downgrade-impact
   * dialog BEFORE calling this — which the Stripe portal cannot do — and the workspace keeps
   * what it paid for until the period ends. The `customer.subscription.deleted` webhook then
   * lands the tenant on Free, schedules the synced-inbox purge and sends the education email.
   * Mock mode has no billing period, so it downgrades immediately via the mock cancel path.
   */
  public async cancelSubscription(auth: { tenant_id: string }): Promise<{ endsAt: string | null; immediate: boolean }> {
    if (isMockMode) {
      await this.cancelMockPlan(auth);
      return { endsAt: null, immediate: true };
    }

    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', { tenant_id: auth.tenant_id, value: auth.tenant_id }),
    );
    if (!tenant) {
      throw new NotFoundError('Tenant not found');
    }
    if (
      !tenant.stripe_subscription_id ||
      !['active', 'trialing', 'past_due'].includes(tenant.subscription_status ?? '')
    ) {
      throw new BadRequestError('There is no active paid subscription to cancel.');
    }

    const subscription = await getStripe().subscriptions.update(String(tenant.stripe_subscription_id), {
      cancel_at_period_end: true,
    });
    logger.info(`[cancelSubscription] Tenant ${auth.tenant_id} scheduled a period-end cancellation`);
    return { endsAt: subscriptionPeriodEnd(subscription), immediate: false };
  }

  /** Undo a scheduled period-end cancellation — the subscription keeps renewing as before. */
  public async resumeSubscription(auth: { tenant_id: string }): Promise<{ resumed: boolean }> {
    if (isMockMode) {
      throw new BadRequestError('Mock subscriptions cancel immediately, so there is nothing to resume.');
    }
    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', { tenant_id: auth.tenant_id, value: auth.tenant_id }),
    );
    if (!tenant?.stripe_subscription_id) {
      throw new BadRequestError('There is no subscription to resume.');
    }
    await getStripe().subscriptions.update(String(tenant.stripe_subscription_id), { cancel_at_period_end: false });
    logger.info(`[resumeSubscription] Tenant ${auth.tenant_id} resumed their subscription`);
    return { resumed: true };
  }

  /** Live usage snapshot for the billing page: emailable-subscriber count against the tenant's
   * currently billed bracket. Enterprise (no pricing ladder) reports Infinity caps / $0 price —
   * the frontend special-cases 'enterprise' to not render the bracket clause. */
  public async getUsage(auth: { tenant_id: string }): Promise<{
    subscribers: number;
    billedQuantity: number;
    subscriberCap: number;
    emailCap: number;
    monthlyPrice: number;
    interval: BillingInterval;
    tierMax: number;
  }> {
    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', {
        tenant_id: auth.tenant_id,
        value: auth.tenant_id,
      }),
    );
    if (!tenant) {
      throw new NotFoundError('Tenant not found');
    }

    const plan = getPlanDef(tenant.subscription_plan) ?? PLANS_BY_KEY.free;
    const billedQuantity = tenant.subscription_quantity ?? 1;
    const subscribers = await countEmailableSubscribers(auth.tenant_id, tenantsRepo.db);
    const limits = getPlanLimits(plan.key, billedQuantity);

    return {
      subscribers,
      billedQuantity,
      subscriberCap: limits.subscribers,
      emailCap: limits.emails,
      // priceForQuantity clamps into the ladder — a portal price-switch can leave a stored
      // quantity above the target plan's bracket count, and the raw index then read $0 (T2-10a).
      monthlyPrice: plan.pricing ? priceForQuantity(plan.key, billedQuantity) : 0,
      interval: tenant.subscription_interval,
      tierMax: plan.pricing ? maxQuantity(plan.key) : Number.POSITIVE_INFINITY,
    };
  }

  public async createCheckoutSession(
    auth: { tenant_id: string; user_id: string },
    plan: PurchasablePlanKey,
    interval: BillingInterval = 'month',
  ) {
    const tenant = (await tenantsRepo.getOneBy('id', {
      tenant_id: auth.tenant_id,
      value: auth.tenant_id,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic-read result collapses to {}; see pplcrm-any-exceptions
    })) as any;

    if (!tenant) {
      throw new NotFoundError('Tenant not found');
    }

    const frontendUrl = this.getFrontendUrl();

    const subscribers = await countEmailableSubscribers(auth.tenant_id, tenantsRepo.db);
    const quantity = bracketIndexForSubscribers(plan, subscribers);
    if (quantity === null) {
      throw new BadRequestError('Your list is too large for this tier — contact us so we can find a plan that fits.');
    }

    if (isMockMode) {
      // In Mock Mode, direct them to a simulated callback
      const mockSuccessUrl = `${frontendUrl}/workspace/billing?mock_checkout_success=true&plan=${plan}&qty=${quantity}&interval=${interval}`;
      return { url: mockSuccessUrl };
    }

    // Checkout always CREATES a subscription and nothing cancels the previous one, so reaching
    // this with a live subscription would leave the tenant paying for two at once. A subscribed
    // tenant changes plans through `switchPlan`, which updates the existing subscription.
    const hasLiveSubscription =
      !!tenant.stripe_subscription_id &&
      ['active', 'trialing', 'past_due'].includes(String(tenant.subscription_status ?? ''));
    if (hasLiveSubscription) {
      throw new BadRequestError(
        'This workspace already has an active subscription. Use the plan card’s Switch button, which changes your existing subscription instead of starting a second one.',
      );
    }

    // Live Stripe Mode
    let stripeCustomerId = tenant.stripe_customer_id as string | undefined;
    if (!stripeCustomerId) {
      const customer = await getStripe().customers.create({
        email: (tenant.email as string) || undefined,
        name: tenant.name as string,
        metadata: {
          tenantId: auth.tenant_id,
        },
      });
      stripeCustomerId = customer.id;

      // Update tenant in DB with customer ID
      await tenantsRepo.update({
        tenant_id: auth.tenant_id,
        id: auth.tenant_id,
        row: { stripe_customer_id: stripeCustomerId },
      });
    }

    // Determine Stripe Price ID
    const priceId = PRICE_ID_BY_PLAN[plan][interval];

    if (!priceId) {
      throw new Error(`Stripe Price ID is not configured for plan: ${plan} (${interval})`);
    }

    // Stripe Tax: `customer_update.address: 'auto'` saves the checkout billing address onto the
    // Customer (we always pass an existing `customer`, so Checkout needs explicit permission to
    // write it back) — renewal invoices reuse it as the tax location. `name: 'auto'` is required
    // by Stripe for tax_id_collection with an existing customer. Tax is only charged in
    // jurisdictions with an active registration in the Dashboard; elsewhere it computes to zero.
    const session = await getStripe().checkout.sessions.create({
      customer: stripeCustomerId,
      payment_method_types: ['card'],
      line_items: [
        {
          price: priceId,
          quantity,
        },
      ],
      mode: 'subscription',
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      customer_update: { address: 'auto', name: 'auto' },
      tax_id_collection: { enabled: true },
      success_url: `${frontendUrl}/workspace/billing?checkout_success=true`,
      cancel_url: `${frontendUrl}/workspace/billing`,
      subscription_data: {
        metadata: {
          tenantId: auth.tenant_id,
        },
      },
      metadata: {
        tenantId: auth.tenant_id,
      },
    });

    return { url: session.url };
  }

  /**
   * Change the plan (or billing interval) of the EXISTING live subscription, in place. This is
   * the only correct switch path for a subscribed tenant: `createCheckoutSession` always creates
   * a brand-new subscription and nothing cancels the old one, so "switching" through Checkout
   * left the tenant with two active subscriptions, both charging (bug fixed 2026-08-01).
   *
   * Proration is invoiced immediately (`always_invoice`) — an upgrade charges the prorated
   * difference now; a downgrade's unused amount becomes a customer credit applied to future
   * invoices. The quantity is recomputed from the tenant's real emailable-subscriber count, so
   * the new plan's bracket is honest from the first invoice. A scheduled period-end cancellation
   * is cleared: switching plans is a decision to stay.
   */
  public async switchPlan(
    auth: { tenant_id: string; user_id: string },
    plan: PurchasablePlanKey,
    interval: BillingInterval = 'month',
  ): Promise<{ plan: PurchasablePlanKey; interval: BillingInterval; endsAt: string | null }> {
    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', { tenant_id: auth.tenant_id, value: auth.tenant_id }),
    );
    if (!tenant) {
      throw new NotFoundError('Tenant not found');
    }

    const hasLiveSubscription =
      !!tenant.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(tenant.subscription_status ?? '');
    if (!hasLiveSubscription) {
      throw new BadRequestError('There is no active subscription to change — choose a plan to subscribe first.');
    }
    if (tenant.subscription_plan === plan && tenant.subscription_interval === interval) {
      throw new BadRequestError('You are already on this plan and billing interval.');
    }

    // The billed quantity is the app-managed subscriber bracket — recompute it for the target
    // plan's ladder from the real list, and refuse a tier the list has outgrown.
    const subscribers = await countEmailableSubscribers(auth.tenant_id, tenantsRepo.db);
    const quantity = bracketIndexForSubscribers(plan, subscribers);
    if (quantity === null) {
      throw new BadRequestError('Your list is too large for this tier — contact us so we can find a plan that fits.');
    }

    if (isMockMode) {
      await this.activateMockPlan(auth, plan, quantity, interval);
      return { plan, interval, endsAt: null };
    }

    const priceId = PRICE_ID_BY_PLAN[plan][interval];
    if (!priceId) {
      throw new Error(`Stripe Price ID is not configured for plan: ${plan} (${interval})`);
    }

    const subscriptionId = String(tenant.stripe_subscription_id);
    const current = await getStripe().subscriptions.retrieve(subscriptionId);
    const item = current.items.data[0];
    if (!item) {
      throw new BadRequestError('The subscription has no line item to change — contact support.');
    }

    const updated = await getStripe().subscriptions.update(subscriptionId, {
      items: [{ id: item.id, price: priceId, quantity }],
      proration_behavior: 'always_invoice',
      cancel_at_period_end: false,
    });

    await tenantsRepo.update({
      tenant_id: auth.tenant_id,
      id: auth.tenant_id,
      row: {
        subscription_plan: plan,
        subscription_status: updated.status,
        subscription_ends_at: subscriptionPeriodEnd(updated),
        subscription_quantity: quantity,
        subscription_interval: interval,
      },
    });
    logger.info(`[switchPlan] Tenant ${auth.tenant_id} switched to ${plan} (${interval}), quantity ${quantity}`);

    // This is the single, immediate source of the "Welcome to the {Plan} plan" email for an
    // in-app switch — deliberately not deferred to the `customer.subscription.updated` webhook,
    // because webhook delivery is asynchronous (queued in `webhook_events`, drained by
    // WebhookEventWorker) and not guaranteed configured in every Stripe mode (see
    // syncSubscriptionFromStripe's docstring below). The `tenants` row was just written above, so
    // by the time the webhook for this same change is processed, `processWebhookEvent`'s
    // `customer.subscription.updated` branch will read that already-updated plan back as
    // "previous", see no change, and skip its own email — no double send.
    try {
      await this.handleSubscriptionChange(auth.tenant_id, plan, quantity, false, interval);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to run subscription-change side effects after a plan switch');
    }

    return { plan, interval, endsAt: subscriptionPeriodEnd(updated) };
  }

  public async createPortalSession(auth: { tenant_id: string }) {
    const tenant = (await tenantsRepo.getOneBy('id', {
      tenant_id: auth.tenant_id,
      value: auth.tenant_id,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic-read result collapses to {}; see pplcrm-any-exceptions
    })) as any;

    if (!tenant) {
      throw new Error('Tenant not found');
    }

    const frontendUrl = this.getFrontendUrl();

    if (isMockMode) {
      return { url: `${frontendUrl}/workspace/billing?mock_portal_success=true` };
    }

    const stripeCustomerId = tenant.stripe_customer_id;
    if (!stripeCustomerId) {
      throw new Error('No active billing history found. Please subscribe to a plan first.');
    }

    const session = await getStripe().billingPortal.sessions.create({
      customer: stripeCustomerId,
      // `portal_return` tells the billing page to pull the live subscription state from Stripe
      // (syncSubscriptionFromStripe) — a plan switched in the Portal is reflected immediately
      // instead of waiting on webhook delivery.
      return_url: `${frontendUrl}/workspace/billing?portal_return=true`,
    });

    return { url: session.url };
  }

  /**
   * Mirror the tenant's live Stripe subscription onto the `tenants` row — the same write
   * `customer.subscription.updated` performs, minus the notification email (the webhook stays
   * the authoritative sender, so a later-delivered event never duplicates it).
   *
   * Called by the billing page when the user returns from Checkout (`checkout_success`) or the
   * Billing Portal (`portal_return`), so a plan change takes effect immediately even when
   * webhook delivery is delayed or not configured for the active Stripe mode (e.g. sandbox keys
   * without a sandbox webhook endpoint). No-ops in mock mode and for tenants with no Stripe
   * customer.
   */
  public async syncSubscriptionFromStripe(auth: { tenant_id: string }): Promise<{ synced: boolean; plan: string }> {
    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', {
        tenant_id: auth.tenant_id,
        value: auth.tenant_id,
      }),
    );
    if (!tenant) {
      throw new NotFoundError('Tenant not found');
    }

    const currentPlan = tenant.subscription_plan ?? 'free';
    if (isMockMode || !tenant.stripe_customer_id) {
      return { synced: false, plan: currentPlan };
    }

    const subscriptions = await getStripe().subscriptions.list({
      customer: tenant.stripe_customer_id,
      status: 'all',
      limit: 10,
    });
    const live = subscriptions.data.find((s) => ['active', 'trialing', 'past_due'].includes(s.status));

    const unpaid = subscriptions.data.find((s) => s.id === tenant.stripe_subscription_id && s.status === UNPAID_STATUS);
    if (!live && unpaid) {
      await tenantsRepo.update({ tenant_id: tenant.id, id: tenant.id, row: UNPAID_PLAN_COLUMNS });
      logger.info(`[syncSubscriptionFromStripe] Subscription is unpaid — tenant ${tenant.id} set to free`);
      await syncInboxPurgeSchedule(tenantsRepo.db, tenant.id);
      return { synced: true, plan: 'free' };
    }

    if (!live) {
      // Nothing billable on the customer. Only mirror a cancellation if we previously stored a
      // subscription — a tenant that never subscribed stays untouched.
      if (!tenant.stripe_subscription_id) {
        return { synced: false, plan: currentPlan };
      }
      await tenantsRepo.update({
        tenant_id: tenant.id,
        id: tenant.id,
        row: {
          // The dead id must be cleared: the Free plan card is gated on "no modifiable
          // subscription", and a stale id also has nothing left to resume (T1-9).
          stripe_subscription_id: null,
          subscription_status: 'canceled',
          subscription_plan: 'free',
          subscription_ends_at: new Date().toISOString(),
          subscription_quantity: 1,
          subscription_interval: 'month',
        },
      });
      logger.info(`[syncSubscriptionFromStripe] No live subscription — tenant ${tenant.id} set to free`);
      await syncInboxPurgeSchedule(tenantsRepo.db, tenant.id);
      return { synced: true, plan: 'free' };
    }

    const item = live.items.data[0];
    const priceMatch = planForPriceId(item?.price.id);
    if (item && !priceMatch) {
      logger.warn(
        `[syncSubscriptionFromStripe] Price ${item.price.id} matches no configured STRIPE_PLAN_*_PRICE_ID — ` +
          `tenant ${tenant.id} keeps plan '${currentPlan}'. Check that the env price IDs belong to the active Stripe mode.`,
      );
    }
    const planName: string = priceMatch?.plan ?? currentPlan;
    const interval: BillingInterval = priceMatch?.interval ?? tenant.subscription_interval;

    // A portal price-switch keeps the old quantity, which can exceed the target plan's ladder
    // (e.g. Movement qty 11 → Grassroots max 10). Store the clamped value AND push it to Stripe
    // below (T2-10a; REVIEW5 Tier 2 #4 — storing it alone hid the overcharge from both reconcilers,
    // which compare their target against this same stored value, so nothing ever corrected Stripe).
    //
    // ONLY when the price was recognized. When it wasn't, `planName` above is a fallback guess —
    // clamping against the guessed plan's ladder (worst case: 'free', max 1) and pushing that to
    // Stripe would cut a paying customer's billed quantity because an env var is missing
    // (REVIEW7 B1). A misconfiguration must degrade to "store the raw value", never to a write
    // against the customer's subscription.
    const stripeQuantity = item?.quantity ?? 1;
    const planDef = priceMatch ? getPlanDef(planName) : undefined;
    const quantity = planDef ? Math.min(stripeQuantity, maxQuantity(planDef.key)) : stripeQuantity;
    const clampedBelowStripe = quantity !== stripeQuantity;
    if (clampedBelowStripe) {
      logger.warn(
        `[syncSubscriptionFromStripe] Tenant ${tenant.id}: Stripe quantity ${stripeQuantity} exceeds the ` +
          `'${planName}' ladder max ${quantity} — storing the clamped value and correcting the Stripe ` +
          `subscription now.`,
      );
    }

    await tenantsRepo.update({
      tenant_id: tenant.id,
      id: tenant.id,
      row: {
        stripe_subscription_id: live.id,
        subscription_plan: planName,
        subscription_status: live.status,
        subscription_ends_at: subscriptionPeriodEnd(live),
        subscription_quantity: quantity,
        subscription_interval: interval,
      },
    });
    logger.info(`[syncSubscriptionFromStripe] Tenant ${tenant.id} synced to plan '${planName}' (${live.status})`);

    // Lower the Stripe-side quantity to the clamped value. Runs only on the clamp branch, after the
    // row above stored the live subscription id that `syncSubscriptionQuantity` reads, and that
    // helper is a no-op when the live quantity already matches — so the `customer.subscription.
    // updated` webhook it raises (which mirrors state and never calls back into this method) cannot
    // start a loop. A decrease uses proration_behavior 'none', so no mid-cycle credit is issued.
    if (clampedBelowStripe) {
      try {
        await syncSubscriptionQuantity(tenant.id, quantity);
      } catch (err) {
        logger.error(
          { err },
          `[syncSubscriptionFromStripe] Failed to lower tenant ${tenant.id}'s Stripe quantity to ${quantity} — ` +
            `Stripe is still billing ${stripeQuantity}.`,
        );
      }
    }

    await syncInboxPurgeSchedule(tenantsRepo.db, tenant.id);
    await this.queueSkippedLookups(tenant.id);
    return { synced: true, plan: planName };
  }

  public async handleWebhook(payload: string, signature: string) {
    if (isMockMode || !stripe || !env.stripeWebhookSecret) {
      logger.info('[BillingController] Webhook received, but ignored due to mock mode or missing secret');
      return;
    }

    let event: Stripe.Event;

    try {
      event = stripe.webhooks.constructEvent(payload, signature, env.stripeWebhookSecret);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error(`Webhook signature verification failed: ${errMsg}`);
      throw new Error(`Webhook Error: ${errMsg}`, { cause: err });
    }

    logger.info(`Persisting webhook event: ${event.id} (${event.type})`);

    // Persist event for background worker processing.
    // Handles idempotency: duplicate events will trigger unique constraint
    // violation on `stripe_event_id` and be ignored, returning 200 OK.
    await webhookEventsRepo.db
      .insertInto('webhook_events')
      .values({
        stripe_event_id: event.id,
        type: event.type,
        payload: JSON.stringify(event),
        status: 'pending',
        max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
      })
      .onConflict((oc) => oc.column('stripe_event_id').doNothing())
      .execute();
  }

  /**
   * Called ONLY by WebhookEventWorker (lib/jobs/webhook-worker.ts) — Stripe events are never
   * dispatched here directly. That worker runs the out-of-order guard
   * (lib/jobs/stripe-event-order.ts) before this method, so a stale `customer.subscription.*`
   * redelivery is skipped upstream and never reaches the tenant plan/status writes below. If a
   * second caller is ever added, it must run the same guard first.
   */
  public async processWebhookEvent(event: Stripe.Event) {
    logger.info(`Processing webhook event: ${event.id} (${event.type})`);

    switch (event.type) {
      case 'checkout.session.completed': {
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
          const existing = asTenantBillingRow(
            await tenantsRepo.getOneBy('id', { tenant_id: tenantId, value: tenantId }),
          );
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
        break;
      }

      case 'customer.subscription.updated': {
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
            break;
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
            break;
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
            logger.error(
              { err: mailErr },
              'Failed to send subscription changed email on customer.subscription.updated',
            );
          }
        }
        break;
      }

      case 'customer.subscription.deleted': {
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
            break;
          }
          // The owner chose Free while the subscription was unpaid, and selectFreePlan cancelled it.
          // This is the echo; applying it would undo the choice.
          if (
            !dbTenant.stripe_subscription_id &&
            dbTenant.subscription_plan === 'free' &&
            dbTenant.subscription_status === 'active'
          ) {
            break;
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
        break;
      }

      case 'invoice.paid': {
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

          const admin = await tenantsRepo.db
            .selectFrom('authusers')
            .select(['email', 'first_name'])
            .where('id', '=', dbTenant.admin_id)
            .executeTakeFirst();

          if (admin && admin.email) {
            // Find person matching admin email
            const person = await tenantsRepo.db
              .selectFrom('persons')
              .select('id')
              .where('tenant_id', '=', dbTenant.id)
              .where(sql`lower(email)`, '=', admin.email.toLowerCase())
              .executeTakeFirst();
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
            const taxLineHtml =
              totalTax > 0 ? html`<li><strong>Tax</strong>: $${(totalTax / 100).toFixed(2)}</li>` : '';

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
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const customerId = invoice.customer as string;
        const dbTenant = (await tenantsRepo.getOneBy('stripe_customer_id', {
          tenant_id: '1',
          value: customerId,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic-read result collapses to {}; see pplcrm-any-exceptions
        })) as any;

        if (dbTenant) {
          const admin = await tenantsRepo.db
            .selectFrom('authusers')
            .select(['email', 'first_name'])
            .where('id', '=', dbTenant.admin_id)
            .executeTakeFirst();

          if (admin && admin.email) {
            // Find person matching admin email
            const person = await tenantsRepo.db
              .selectFrom('persons')
              .select('id')
              .where('tenant_id', '=', dbTenant.id)
              .where(sql`lower(email)`, '=', admin.email.toLowerCase())
              .executeTakeFirst();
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
                  We were unable to process the subscription payment of <strong>$${amountDue.toFixed(2)}</strong> for
                  your organization.
                </p>
                <p>Please update your payment card to prevent suspension of your organization's account.</p>
                <div class="btn-container">
                  <a href="${billingPageUrl}" class="btn">Update payment method</a>
                </div>`,
            });
          }
        }
        break;
      }
    }
  }

  /**
   * Deliberately choose the Free plan — the third option beside the two purchasable tiers.
   *
   * Free is not purchasable, so it can never come back from Stripe: `createCheckout` rejects it
   * at the Zod boundary and every other write of `subscription_status` in this file mirrors a
   * live Stripe subscription. Without this path a free tenant sits at
   * `subscription_status = NULL` forever, which is what strands them in demo mode (the exit gate
   * requires an active or trialing status). Choosing Free is a real decision, so it records one.
   *
   * It writes no Stripe fields and never creates a customer, so `syncSubscriptionFromStripe`
   * (which returns early without a `stripe_customer_id`) can't later clobber the status.
   */
  public async selectFreePlan(auth: { tenant_id: string }): Promise<{ success: boolean; plan: PlanKey }> {
    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', { tenant_id: auth.tenant_id, value: auth.tenant_id }),
    );
    if (!tenant) {
      throw new NotFoundError('Tenant not found');
    }

    // Downgrading away from a paid tier is a billing operation, not a preference: it has to go
    // through Stripe so the subscription is actually canceled and proration is handled. Flipping
    // the columns here would leave the tenant paying for a plan the app says they don't have.
    const hasLiveSubscription =
      !!tenant.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(tenant.subscription_status ?? '');
    if (hasLiveSubscription) {
      throw new ForbiddenError(
        'You have a paid subscription. Cancel it under Manage subscription first, then you will move to the Free plan.',
      );
    }

    if (tenant.subscription_plan === 'free' && tenant.subscription_status === 'active') {
      return { success: true, plan: 'free' };
    }

    // An unpaid subscription still exists in Stripe. Stop it, or it keeps writing invoices and a later
    // payment would put the workspace back on the paid plan.
    if (tenant.subscription_status === UNPAID_STATUS && tenant.stripe_subscription_id && !isMockMode) {
      try {
        await getStripe().subscriptions.cancel(tenant.stripe_subscription_id);
      } catch (err) {
        if (!isAlreadyCancelledInStripe(err)) {
          throw new PreconditionFailedError(
            'Stripe did not cancel your unpaid subscription, so your plan was not changed. Try again in a minute.',
            undefined,
            { cause: err },
          );
        }
      }
    }

    await tenantsRepo.update({
      tenant_id: auth.tenant_id,
      id: auth.tenant_id,
      row: {
        stripe_subscription_id: null,
        subscription_plan: 'free',
        subscription_status: 'active',
        subscription_quantity: 1,
        subscription_interval: 'month',
        // Free never lapses, so there is no renewal or end date to show.
        subscription_ends_at: null,
      },
    });
    logger.info(`[selectFreePlan] Tenant ${auth.tenant_id} chose the Free plan`);
    await syncInboxPurgeSchedule(tenantsRepo.db, auth.tenant_id);

    return { success: true, plan: 'free' };
  }

  public async activateMockPlan(
    auth: { tenant_id: string },
    plan: PurchasablePlanKey,
    quantity = 1,
    interval: BillingInterval = 'month',
  ) {
    // Money-touching mock paths need an EXPLICIT opt-in (env.ts). Gating on `isMockMode`
    // alone meant "the Stripe key is absent" — so a prod deploy whose Stripe secretref
    // failed to resolve let any owner write themselves the top plan, with no Stripe
    // subscription behind it and no sync path to correct it.
    assertMockModeAllowed();

    const expiry = new Date();
    if (interval === 'year') {
      expiry.setFullYear(expiry.getFullYear() + 1); // 1 year from now
    } else {
      expiry.setMonth(expiry.getMonth() + 1); // 1 month from now
    }
    const clampedQuantity = Math.min(Math.max(Math.trunc(quantity) || 1, 1), maxQuantity(plan));

    await tenantsRepo.update({
      tenant_id: auth.tenant_id,
      id: auth.tenant_id,
      row: {
        stripe_customer_id: 'cus_mock_' + Math.random().toString(36).substring(7),
        stripe_subscription_id: 'sub_mock_' + Math.random().toString(36).substring(7),
        subscription_plan: plan,
        subscription_status: 'active',
        subscription_ends_at: expiry.toISOString(),
        subscription_quantity: clampedQuantity,
        subscription_interval: interval,
      },
    });

    try {
      await this.handleSubscriptionChange(auth.tenant_id, plan, clampedQuantity, true, interval);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to send mock subscription update email');
    }

    return { success: true, plan };
  }

  public async cancelMockPlan(auth: { tenant_id: string }) {
    assertMockModeAllowed();

    await tenantsRepo.update({
      tenant_id: auth.tenant_id,
      id: auth.tenant_id,
      row: {
        stripe_subscription_id: null,
        subscription_plan: 'free',
        subscription_status: 'inactive',
        subscription_ends_at: null,
        subscription_quantity: 1,
        subscription_interval: 'month',
      },
    });

    try {
      await this.handleSubscriptionChange(auth.tenant_id, 'free', 1, true);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to send mock subscription cancellation email');
    }

    return { success: true };
  }

  /** Never throws: a failure here must not undo or hide the plan change it follows. */
  private async queueSkippedLookups(tenantId: string): Promise<void> {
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
  private async handleSubscriptionChange(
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
    await tenantsRepo.db
      .deleteFrom('settings')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'billing.limit_alerts_sent')
      .execute();

    // 2. Fetch admin user (Organization Owner)
    if (!tenant.admin_id) return;
    const admin = await tenantsRepo.db
      .selectFrom('authusers')
      .select(['email', 'first_name'])
      .where('id', '=', String(tenant.admin_id))
      .executeTakeFirst();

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
    const tenantRow = await db
      .selectFrom('tenants')
      .select('inbox_purge_scheduled_at')
      .where('id', '=', tenantId)
      .executeTakeFirst();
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
