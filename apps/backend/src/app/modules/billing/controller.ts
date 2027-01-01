import type Stripe from 'stripe';
import {
  bracketIndexForSubscribers,
  campaignAddonIsOn,
  getPlanDef,
  hasSettledPlan,
  maxQuantity,
  PLANS_BY_KEY,
  priceForQuantity,
  type BillingInterval,
  type PlanKey,
  type PurchasablePlanKey,
} from '@common';
import { env } from '../../../env';
import { BadRequestError, ForbiddenError, NotFoundError, PreconditionFailedError } from '../../errors/app-errors';
import { STRIPE_EVENT_MAX_ATTEMPTS } from '../../lib/jobs/webhook-retry-policy';
import { logger } from '../../logger';
import { WebhookEventsRepo } from './repositories/webhook-events.repo';
import { isPaymentFailure } from '../../lib/stripe-errors';
import { assertMockModeAllowed, getStripe, isMockMode, stripe } from '../../lib/stripe-platform-client';
import { allowanceQuantity, NOTHING_PAID_BEYOND, paidColumnsAfterChange } from './paid-quantity';
import {
  cancelCampaignAddon,
  endCampaignAddonWithoutPlan,
  isCampaignAddon,
  resumeCampaignAddon,
  startCampaignAddon,
  syncCampaignAddon,
} from './campaign-addon';
import { catchUpAddresses } from './address-catch-up';
import {
  cancelCustomDomainAddon,
  endCustomDomainAddonWithoutPlan,
  isCustomDomainAddon,
  resumeCustomDomainAddon,
  startCustomDomainAddon,
  syncCustomDomainAddon,
} from './custom-domain-addon';
import { currentSeatLimit, extraSeatChange, extraSeatsNeeded, readSeatColumns } from './extra-seats';
import { restorePaidQuantity, syncSubscriptionQuantity } from './subscription-sync';
import { queueFreeTierDomainAssociation } from '../settings/free-tier-domains';
import { syncInboxPurgeSchedule } from './inbox-purge';
import { assertStaffFitPlan, countStaffSeats, endSessionsHeldForOwners } from './staff-seats';
import { countContacts } from './contact-limit';
import { countEmailableSubscribers, getPlanLimits } from './usage-limits';
import {
  asBillingInterval,
  asTenantBillingRow,
  billingPageUrl,
  cancelSupersededSubscription,
  createSubscriptionCheckout,
  extraSeatItem,
  extraSeatPriceId,
  isAlreadyCancelledInStripe,
  isModifiableSubscriptionStatus,
  plannedCancellation,
  planForPriceId,
  planItem,
  PRICE_ID_BY_PLAN,
  subscriptionPeriodEnd,
  type TenantBillingRow,
  tenantsRepo,
  UNPAID_PLAN_COLUMNS,
  UNPAID_STATUS,
  withoutCancellation,
} from './services/billing-shared';
import { BillingWebhookService } from './services/billing-webhook.service';

const webhookEventsRepo = new WebhookEventsRepo();

/** How many of a customer's subscriptions are read, newest first. Each bought month of the add-on can be one. */
const SUBSCRIPTIONS_PER_CUSTOMER = 100;

const PAYMENT_FAILED_ON_SWITCH_MESSAGE =
  'Your card was declined, so the plan was not changed. Update your payment method in Billing, then try again.';

export class BillingController {
  /**
   * Holds the Stripe event handling and the side effects of a plan change
   * (`services/billing-webhook.service.ts`).
   */
  private readonly webhookService = new BillingWebhookService();

  constructor() {
    if (isMockMode) {
      logger.info('[BillingController] Running in Mock Mode (no Stripe secret key provided)');
    }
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
  public getDowngradeImpact(auth: { tenant_id: string }): Promise<{
    activeAutomations: number;
    apiKeys: number;
    boundaryMaps: number;
    openEvents: number;
    openShifts: number;
    publishedForms: number;
  }> {
    return this.webhookService.getDowngradeImpact(auth);
  }

  public async getBillingDetails(auth: { tenant_id: string }) {
    const tenant = await tenantsRepo.getOneBy('id', {
      tenant_id: auth.tenant_id,
      value: auth.tenant_id,
    });

    if (!tenant) {
      throw new Error('We couldn’t find this workspace.');
    }

    // Whether a period-end cancellation is already scheduled. Read live from Stripe (we do not
    // store the flag) so the page can show "your plan ends on X" and offer to resume; a Stripe
    // hiccup degrades to `false` rather than failing the whole billing page.
    let cancellation: ReturnType<typeof plannedCancellation> = { planned: false };
    if (
      !isMockMode &&
      stripe &&
      tenant.stripe_subscription_id &&
      isModifiableSubscriptionStatus(tenant.subscription_status)
    ) {
      try {
        const subscription = await getStripe().subscriptions.retrieve(String(tenant.stripe_subscription_id));
        cancellation = plannedCancellation(subscription);
      } catch (err) {
        logger.warn({ err }, `[getBillingDetails] Could not read a planned cancellation for tenant ${auth.tenant_id}`);
      }
    }

    return {
      plan: tenant.subscription_plan || 'free',
      status: tenant.subscription_status || 'inactive',
      interval: asBillingInterval(tenant.subscription_interval),
      endsAt:
        (cancellation.planned && cancellation.date) ||
        (tenant.subscription_ends_at ? new Date(tenant.subscription_ends_at) : null),
      stripeCustomerId: tenant.stripe_customer_id || null,
      stripeSubscriptionId: tenant.stripe_subscription_id || null,
      hasActiveSubscription: hasSettledPlan(tenant.subscription_status),
      // A Stripe subscription exists and can be changed in-app (switch/cancel/resume) — includes
      // `past_due`, so a tenant whose card failed can still downgrade or cancel (REVIEW4 T1-10).
      canModifySubscription:
        !!tenant.stripe_subscription_id && isModifiableSubscriptionStatus(tenant.subscription_status),
      cancelAtPeriodEnd: cancellation.planned,
      campaignAddon: campaignAddonIsOn(tenant.campaign_addon_status)
        ? {
            /** The end of the month that is paid for: the next charge, or the last day when `cancelled`. */
            endsAt: tenant.campaign_addon_ends_at ? new Date(tenant.campaign_addon_ends_at) : null,
            cancelled: tenant.campaign_addon_cancelled,
            paymentFailed: tenant.campaign_addon_status === 'past_due',
          }
        : null,
      extraSeats: tenant.extra_staff_seats,
      isMockMode,
    };
  }

  /**
   * Cancel the live paid subscription at period end, from inside the app. This is the educated
   * cancellation path (decision 2026-08-01): the billing page shows the full downgrade-impact
   * dialog BEFORE calling this — which the Stripe portal cannot do — and the workspace keeps
   * what it paid for until the period ends. The `customer.subscription.deleted` webhook then
   * lands the tenant on Free, schedules the synced-inbox purge and sends the education email.
   * Refused while the workspace has more users than Free includes (staff-seats.ts).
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
      throw new NotFoundError('We couldn’t find this workspace.');
    }
    if (
      !tenant.stripe_subscription_id ||
      !['active', 'trialing', 'past_due'].includes(tenant.subscription_status ?? '')
    ) {
      throw new BadRequestError('There is no active paid subscription to cancel.');
    }
    await assertStaffFitPlan(auth.tenant_id, 'free', tenantsRepo.db);

    const subscription = await getStripe().subscriptions.update(String(tenant.stripe_subscription_id), {
      cancel_at_period_end: true,
    });
    logger.info(`[cancelSubscription] Tenant ${auth.tenant_id} scheduled a period-end cancellation`);
    return { endsAt: subscriptionPeriodEnd(subscription), immediate: false };
  }

  /** Undo a scheduled cancellation — the subscription keeps renewing as before. */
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
    const subscriptionId = String(tenant.stripe_subscription_id);
    const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
    await getStripe().subscriptions.update(subscriptionId, withoutCancellation(subscription));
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
    staffSeats: number;
    /** The plan's staff seats with those of the add-on and the extra ones. Infinity = no limit. */
    seatLimit: number;
    contacts: number;
  }> {
    const tenant = asTenantBillingRow(
      await tenantsRepo.getOneBy('id', {
        tenant_id: auth.tenant_id,
        value: auth.tenant_id,
      }),
    );
    if (!tenant) {
      throw new NotFoundError('We couldn’t find this workspace.');
    }

    const plan = getPlanDef(tenant.subscription_plan) ?? PLANS_BY_KEY.free;
    // The size paid for in this period. The next renewal can charge a lower one (paid-quantity.ts).
    const billedQuantity = allowanceQuantity(tenant, new Date());
    const subscribers = await countEmailableSubscribers(auth.tenant_id, tenantsRepo.db);
    const staffSeats = await countStaffSeats(auth.tenant_id, tenantsRepo.db);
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
      staffSeats,
      seatLimit: currentSeatLimit(await readSeatColumns(auth.tenant_id, tenantsRepo.db)) ?? Number.POSITIVE_INFINITY,
      contacts: await countContacts(auth.tenant_id, tenantsRepo.db),
    };
  }

  public async createCheckoutSession(
    auth: { tenant_id: string; user_id: string },
    plan: PurchasablePlanKey,
    interval: BillingInterval = 'month',
  ) {
    const tenant = await tenantsRepo.getOneBy('id', {
      tenant_id: auth.tenant_id,
      value: auth.tenant_id,
    });

    if (!tenant) {
      throw new NotFoundError('We couldn’t find this workspace.');
    }

    await assertStaffFitPlan(auth.tenant_id, plan, tenantsRepo.db);

    const subscribers = await countEmailableSubscribers(auth.tenant_id, tenantsRepo.db);
    const quantity = bracketIndexForSubscribers(plan, subscribers);
    if (quantity === null) {
      throw new BadRequestError('Your list is too large for this plan. Contact us so we can find one that fits.');
    }

    if (isMockMode) {
      // In Mock Mode, direct them to a simulated callback
      const mockSuccessUrl = `${billingPageUrl()}?mock_checkout_success=true&plan=${plan}&qty=${quantity}&interval=${interval}`;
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

    const extraSeats = await this.extraSeatsFor(tenant.id, plan);
    const url = await createSubscriptionCheckout({
      tenantId: auth.tenant_id,
      customerId: stripeCustomerId,
      lineItems: [
        { price: priceId, quantity },
        ...(extraSeats > 0 ? [{ price: extraSeatPriceId(interval), quantity: extraSeats }] : []),
      ],
      successQuery: 'checkout_success=true',
    });

    return { url };
  }

  /** How many extra staff seats the workspace has to buy with `plan`, for the users it has now. */
  private async extraSeatsFor(tenantId: string, plan: PurchasablePlanKey): Promise<number> {
    if (!PLANS_BY_KEY[plan].sellsExtraSeats) return 0;
    const row = await readSeatColumns(tenantId, tenantsRepo.db);
    const users = await countStaffSeats(tenantId, tenantsRepo.db);
    return extraSeatsNeeded(plan, users, campaignAddonIsOn(row?.campaign_addon_status));
  }

  public startCampaignAddon(auth: { tenant_id: string }): Promise<{ url: string }> {
    return startCampaignAddon(auth.tenant_id);
  }

  public cancelCampaignAddon(auth: { tenant_id: string }): Promise<{ endsAt: string | null }> {
    return cancelCampaignAddon(auth.tenant_id);
  }

  public resumeCampaignAddon(auth: { tenant_id: string }): Promise<void> {
    return resumeCampaignAddon(auth.tenant_id);
  }

  public startCustomDomainAddon(auth: { tenant_id: string }): Promise<{ url: string }> {
    return startCustomDomainAddon(auth.tenant_id);
  }

  public cancelCustomDomainAddon(auth: { tenant_id: string }): Promise<{ endsAt: string | null }> {
    return cancelCustomDomainAddon(auth.tenant_id);
  }

  public resumeCustomDomainAddon(auth: { tenant_id: string }): Promise<void> {
    return resumeCustomDomainAddon(auth.tenant_id);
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
      throw new NotFoundError('We couldn’t find this workspace.');
    }

    const hasLiveSubscription =
      !!tenant.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(tenant.subscription_status ?? '');
    if (!hasLiveSubscription) {
      throw new BadRequestError('There is no active subscription to change. Choose a plan to subscribe first.');
    }
    if (tenant.subscription_plan === plan && tenant.subscription_interval === interval) {
      throw new BadRequestError('You are already on this plan and billing interval.');
    }
    if (tenant.subscription_plan !== plan) await assertStaffFitPlan(auth.tenant_id, plan, tenantsRepo.db);

    // The billed quantity is the app-managed subscriber bracket — recompute it for the target
    // plan's ladder from the real list, and refuse a tier the list has outgrown.
    const subscribers = await countEmailableSubscribers(auth.tenant_id, tenantsRepo.db);
    const quantity = bracketIndexForSubscribers(plan, subscribers);
    if (quantity === null) {
      throw new BadRequestError('Your list is too large for this plan. Contact us so we can find one that fits.');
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
    const item = planItem(current.items.data);
    if (!item) {
      throw new BadRequestError(
        'We couldn’t read what your subscription contains, so nothing was changed. Contact support.',
      );
    }

    // Without this, a size lowered just before the renewal would reduce the credit for the old plan.
    await restorePaidQuantity(tenant.id, item);
    // `error_if_incomplete`: when the difference cannot be collected, Stripe refuses the change and
    // leaves the subscription as it was. Without it Stripe makes the change anyway and leaves an
    // unpaid invoice, and the workspace would have the new plan's features without paying. Sent on
    // every switch, because a move to yearly billing is charged too; a change that costs nothing
    // cannot fail this way.
    const extraSeats = await this.extraSeatsFor(tenant.id, plan);
    let updated: Stripe.Subscription;
    try {
      updated = await getStripe().subscriptions.update(subscriptionId, {
        // Every line of a subscription has the same interval, so the seats change with the plan.
        items: [
          { id: item.id, price: priceId, quantity },
          ...extraSeatChange(current.items.data, extraSeats, interval),
        ],
        proration_behavior: 'always_invoice',
        payment_behavior: 'error_if_incomplete',
        ...withoutCancellation(current),
      });
    } catch (err) {
      if (!isPaymentFailure(err)) throw err;
      logger.warn({ err }, `[switchPlan] Payment failed for tenant ${auth.tenant_id}; the plan was not changed`);
      throw new PreconditionFailedError(PAYMENT_FAILED_ON_SWITCH_MESSAGE);
    }

    await tenantsRepo.update({
      tenant_id: auth.tenant_id,
      id: auth.tenant_id,
      row: {
        subscription_plan: plan,
        subscription_status: updated.status,
        subscription_ends_at: subscriptionPeriodEnd(updated),
        subscription_quantity: quantity,
        subscription_interval: interval,
        extra_staff_seats: extraSeats,
        ...NOTHING_PAID_BEYOND,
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
      await this.webhookService.handleSubscriptionChange(auth.tenant_id, plan, quantity, false, interval);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to run subscription-change side effects after a plan switch');
    }

    return { plan, interval, endsAt: subscriptionPeriodEnd(updated) };
  }

  public async createPortalSession(auth: { tenant_id: string }) {
    const tenant = await tenantsRepo.getOneBy('id', {
      tenant_id: auth.tenant_id,
      value: auth.tenant_id,
    });

    if (!tenant) {
      throw new Error('We couldn’t find this workspace.');
    }

    if (isMockMode) {
      return { url: `${billingPageUrl()}?mock_portal_success=true` };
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
      return_url: `${billingPageUrl()}?portal_return=true`,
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
      throw new NotFoundError('We couldn’t find this workspace.');
    }

    const currentPlan = tenant.subscription_plan ?? 'free';
    if (isMockMode || !tenant.stripe_customer_id) {
      return { synced: false, plan: currentPlan };
    }

    const all = await getStripe().subscriptions.list({
      customer: tenant.stripe_customer_id,
      status: 'all',
      limit: SUBSCRIPTIONS_PER_CUSTOMER,
    });
    const result = await this.syncPlanFromStripe(
      tenant,
      all.data.filter((s) => !isCampaignAddon(s) && !isCustomDomainAddon(s)),
    );
    // After the plan: without a paid one there is no add-on.
    await syncCampaignAddon(tenant.id, all.data);
    await syncCustomDomainAddon(tenant.id, all.data);
    return result;
  }

  private async syncPlanFromStripe(
    tenant: TenantBillingRow,
    subscriptions: Stripe.Subscription[],
  ): Promise<{ synced: boolean; plan: string }> {
    const currentPlan = tenant.subscription_plan ?? 'free';
    const live = subscriptions.find((s) => ['active', 'trialing', 'past_due'].includes(s.status));

    const unpaid = subscriptions.find((s) => s.id === tenant.stripe_subscription_id && s.status === UNPAID_STATUS);
    if (!live && unpaid) {
      await tenantsRepo.update({ tenant_id: tenant.id, id: tenant.id, row: UNPAID_PLAN_COLUMNS });
      logger.info(`[syncSubscriptionFromStripe] Subscription is unpaid — tenant ${tenant.id} set to free`);
      await endCampaignAddonWithoutPlan(tenant.id);
      await endCustomDomainAddonWithoutPlan(tenant.id);
      await syncInboxPurgeSchedule(tenantsRepo.db, tenant.id);
      await endSessionsHeldForOwners(tenant.id, tenantsRepo.db);
      await queueFreeTierDomainAssociation(tenantsRepo.db, tenant.id);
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
          extra_staff_seats: 0,
          ...NOTHING_PAID_BEYOND,
        },
      });
      logger.info(`[syncSubscriptionFromStripe] No live subscription — tenant ${tenant.id} set to free`);
      await endCampaignAddonWithoutPlan(tenant.id);
      await endCustomDomainAddonWithoutPlan(tenant.id);
      await syncInboxPurgeSchedule(tenantsRepo.db, tenant.id);
      await endSessionsHeldForOwners(tenant.id, tenantsRepo.db);
      await queueFreeTierDomainAssociation(tenantsRepo.db, tenant.id);
      return { synced: true, plan: 'free' };
    }

    const item = planItem(live.items.data);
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

    const periodEnd = subscriptionPeriodEnd(live);
    const size = {
      stripe_subscription_id: live.id,
      subscription_plan: planName,
      subscription_quantity: quantity,
      subscription_interval: interval,
    };
    await tenantsRepo.update({
      tenant_id: tenant.id,
      id: tenant.id,
      row: {
        ...size,
        ...paidColumnsAfterChange(tenant, size, periodEnd, new Date()),
        extra_staff_seats: extraSeatItem(live.items.data)?.quantity ?? 0,
        subscription_status: live.status,
        subscription_ends_at: periodEnd,
      },
    });
    logger.info(`[syncSubscriptionFromStripe] Tenant ${tenant.id} synced to plan '${planName}' (${live.status})`);

    // The checkout webhook cancels the subscription it replaces by comparing ids, and the row above
    // already holds the new id. When this sync runs first, the older one must be cancelled here, or
    // it would keep writing invoices. After the row is saved, so its `deleted` event is ignored.
    const replaced = subscriptions.find((s) => s.id === tenant.stripe_subscription_id && s.id !== live.id);
    if (replaced && (replaced.status === UNPAID_STATUS || isModifiableSubscriptionStatus(replaced.status))) {
      await cancelSupersededSubscription(tenant.id, replaced.id);
    }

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
    await catchUpAddresses(tenantsRepo.db, tenant.id);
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
    await webhookEventsRepo.insertPendingStripeEvent({
      stripe_event_id: event.id,
      type: event.type,
      payload: JSON.stringify(event),
      max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
    });
  }

  /**
   * Called ONLY by WebhookEventWorker (lib/jobs/webhook-worker.ts) — Stripe events are never
   * dispatched here directly. That worker runs the out-of-order guard
   * (lib/jobs/stripe-event-order.ts) before this method, so a stale `customer.subscription.*`
   * redelivery is skipped upstream and never reaches the tenant plan/status writes below. If a
   * second caller is ever added, it must run the same guard first.
   */
  public processWebhookEvent(event: Stripe.Event): Promise<void> {
    return this.webhookService.processWebhookEvent(event);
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
      throw new NotFoundError('We couldn’t find this workspace.');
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
    await assertStaffFitPlan(auth.tenant_id, 'free', tenantsRepo.db);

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
        extra_staff_seats: 0,
        ...NOTHING_PAID_BEYOND,
        // Free never lapses, so there is no renewal or end date to show.
        subscription_ends_at: null,
      },
    });
    logger.info(`[selectFreePlan] Tenant ${auth.tenant_id} chose the Free plan`);
    await endCampaignAddonWithoutPlan(auth.tenant_id);
    await endCustomDomainAddonWithoutPlan(auth.tenant_id);
    await syncInboxPurgeSchedule(tenantsRepo.db, auth.tenant_id);
    await queueFreeTierDomainAssociation(tenantsRepo.db, auth.tenant_id);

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
        extra_staff_seats: await this.extraSeatsFor(auth.tenant_id, plan),
        ...NOTHING_PAID_BEYOND,
      },
    });

    try {
      await this.webhookService.handleSubscriptionChange(auth.tenant_id, plan, clampedQuantity, true, interval);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to send mock subscription update email');
    }

    return { success: true, plan };
  }

  public async cancelMockPlan(auth: { tenant_id: string }) {
    assertMockModeAllowed();
    await assertStaffFitPlan(auth.tenant_id, 'free', tenantsRepo.db);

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
        extra_staff_seats: 0,
        ...NOTHING_PAID_BEYOND,
      },
    });

    try {
      await this.webhookService.handleSubscriptionChange(auth.tenant_id, 'free', 1, true);
    } catch (mailErr) {
      logger.error({ err: mailErr }, 'Failed to send mock subscription cancellation email');
    }

    return { success: true };
  }
}
