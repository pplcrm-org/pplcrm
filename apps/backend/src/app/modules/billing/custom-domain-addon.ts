import type Stripe from 'stripe';
import { CUSTOM_DOMAIN_ADDON, customDomainAddonIsOn, getPlanDef, PLANS_BY_KEY, type BillingInterval } from '@common';

import { env } from '../../../env';
import { BadRequestError, NotFoundError, PreconditionFailedError } from '../../errors/app-errors';
import { removeCustomDomain } from '../../lib/custom-domain';
import { assertMockModeAllowed, getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { logger } from '../../logger';
import {
  asTenantBillingRow,
  cancelSupersededSubscription,
  createSubscriptionCheckout,
  INCOMPLETE_STATUS,
  isModifiableSubscriptionStatus,
  plannedCancellation,
  subscriptionPeriodEnd,
  type TenantBillingRow,
  tenantsRepo,
  UNPAID_STATUS,
  withoutCancellation,
} from './services/billing-shared';

/*
 * The Custom domain add-on (CUSTOM_DOMAIN_ADDON in libs/common/src/lib/billing/plans.ts).
 *
 * Like the Campaign add-on it is a Stripe subscription of its own beside the plan's, so either can be
 * cancelled without touching the other. Unlike it, it is bought on the plan's billing interval: by the
 * month or by the year. It is cancelled at the end of a period that is paid for, never in the middle, so
 * there is nothing to refund. It cannot exist without a paid plan and is cancelled when that ends.
 *
 * When it ends, the workspace's domain is disconnected: `removeCustomDomain`.
 */

const ADDON_METADATA = { kind: 'custom_domain_addon' } as const;

const NO_ADDON_COLUMNS = {
  domain_addon_subscription_id: null,
  domain_addon_status: null,
  domain_addon_ends_at: null,
  domain_addon_cancelled: false,
} as const;

const PRICE_ID: Record<BillingInterval, string | undefined> = {
  month: env.stripeCustomDomainPriceId,
  year: env.stripeCustomDomainAnnualPriceId,
};

/** The page of the app that sells the add-on, where Stripe sends the customer back to. */
function domainPageUrl(): string {
  return `${env.appUrl.replace(/\/+$/, '')}/workspace/organization`;
}

/** Whether a Stripe subscription or Checkout session is for this add-on. */
export function isCustomDomainAddon(object: { metadata: Stripe.Metadata | null }): boolean {
  return object.metadata?.['kind'] === ADDON_METADATA.kind;
}

async function readTenant(tenantId: string): Promise<TenantBillingRow> {
  const tenant = asTenantBillingRow(await tenantsRepo.getOneBy('id', { tenant_id: tenantId, value: tenantId }));
  if (!tenant) throw new NotFoundError('We couldn’t find this workspace.');
  return tenant;
}

function onPaidPlan(tenant: TenantBillingRow): boolean {
  return (getPlanDef(tenant.subscription_plan) ?? PLANS_BY_KEY.free).purchasable;
}

/** Start buying the add-on. Returns the address of the page where the customer pays for it. */
export async function startCustomDomainAddon(tenantId: string): Promise<{ url: string }> {
  const tenant = await readTenant(tenantId);
  if (customDomainAddonIsOn(tenant.domain_addon_status)) {
    throw new BadRequestError(`This workspace already has the ${CUSTOM_DOMAIN_ADDON.name} add-on.`);
  }
  if (!onPaidPlan(tenant) || !tenant.stripe_subscription_id) {
    throw new BadRequestError('A custom domain needs a paid plan. Choose Grassroots or Movement first.');
  }
  if (!isModifiableSubscriptionStatus(tenant.subscription_status) || tenant.subscription_status === 'past_due') {
    throw new PreconditionFailedError(
      'Your last payment did not go through. Update your payment method first, then add a custom domain.',
    );
  }

  if (isMockMode) {
    assertMockModeAllowed();
    const end = new Date();
    if (tenant.subscription_interval === 'year') end.setFullYear(end.getFullYear() + 1);
    else end.setMonth(end.getMonth() + 1);
    await tenantsRepo.update({
      tenant_id: tenantId,
      id: tenantId,
      row: {
        domain_addon_subscription_id: 'sub_mock_domain_' + Math.random().toString(36).substring(7),
        domain_addon_status: 'active',
        domain_addon_ends_at: end.toISOString(),
        domain_addon_cancelled: false,
      },
    });
    return { url: `${domainPageUrl()}?domain_success=true` };
  }

  // The add-on would be cut off together with the plan, in a period that is paid for.
  const plan = await getStripe().subscriptions.retrieve(tenant.stripe_subscription_id);
  if (plannedCancellation(plan).planned) {
    throw new PreconditionFailedError(
      'This workspace is set to move to the Free plan. Resume your subscription first, then add a custom domain.',
    );
  }
  const price = PRICE_ID[tenant.subscription_interval];
  if (!price)
    throw new Error(`The Stripe price of the Custom domain add-on is not configured (${tenant.subscription_interval})`);
  if (!tenant.stripe_customer_id) throw new Error(`Tenant ${tenantId} has a subscription but no Stripe customer`);

  const url = await createSubscriptionCheckout({
    tenantId,
    customerId: tenant.stripe_customer_id,
    lineItems: [{ price, quantity: 1 }],
    metadata: ADDON_METADATA,
    successQuery: 'domain_success=true',
    returnUrl: domainPageUrl(),
  });
  if (!url) throw new Error('Stripe returned no address for the custom domain checkout');
  return { url };
}

/** End the add-on when the period that is paid for is over. The domain keeps working until then. */
export async function cancelCustomDomainAddon(tenantId: string): Promise<{ endsAt: string | null }> {
  const tenant = await readTenant(tenantId);
  if (!customDomainAddonIsOn(tenant.domain_addon_status) || !tenant.domain_addon_subscription_id) {
    throw new BadRequestError(`This workspace does not have the ${CUSTOM_DOMAIN_ADDON.name} add-on.`);
  }
  let endsAt = tenant.domain_addon_ends_at?.toISOString() ?? null;
  if (!isMockMode) {
    const updated = await getStripe().subscriptions.update(tenant.domain_addon_subscription_id, {
      cancel_at_period_end: true,
    });
    endsAt = subscriptionPeriodEnd(updated);
  }
  await tenantsRepo.update({
    tenant_id: tenantId,
    id: tenantId,
    row: { domain_addon_cancelled: true, domain_addon_ends_at: endsAt },
  });
  return { endsAt };
}

/** Take a planned end of the add-on back. */
export async function resumeCustomDomainAddon(tenantId: string): Promise<void> {
  const tenant = await readTenant(tenantId);
  const subscriptionId = tenant.domain_addon_subscription_id;
  if (!customDomainAddonIsOn(tenant.domain_addon_status) || !subscriptionId || !tenant.domain_addon_cancelled) {
    throw new BadRequestError(`The ${CUSTOM_DOMAIN_ADDON.name} add-on is not set to end.`);
  }
  if (!isMockMode) {
    const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
    await getStripe().subscriptions.update(subscriptionId, withoutCancellation(subscription));
  }
  await tenantsRepo.update({ tenant_id: tenantId, id: tenantId, row: { domain_addon_cancelled: false } });
}

/** Copy the state of an add-on subscription onto the workspace, and disconnect the domain when it ends. */
export async function applyCustomDomainAddon(tenantId: string, subscription: Stripe.Subscription): Promise<void> {
  const tenant = await readTenant(tenantId);
  const storedId = tenant.domain_addon_subscription_id;
  // Nothing is given before the first payment.
  if (subscription.status === INCOMPLETE_STATUS) return;

  if (!isModifiableSubscriptionStatus(subscription.status)) {
    if (storedId !== subscription.id) return;
    // It would keep writing invoices. Buying it again is a new subscription.
    if (subscription.status === UNPAID_STATUS) await cancelSupersededSubscription(tenantId, subscription.id);
    await clearCustomDomainAddon(tenantId);
    logger.info(`Custom domain add-on of tenant ${tenantId} ended (${subscription.status})`);
    return;
  }

  if (!onPaidPlan(tenant)) {
    logger.warn(`[applyCustomDomainAddon] Tenant ${tenantId} has no paid plan; cancelling add-on ${subscription.id}`);
    await cancelSupersededSubscription(tenantId, subscription.id);
    if (storedId === subscription.id) await clearCustomDomainAddon(tenantId);
    return;
  }
  if (storedId && storedId !== subscription.id) {
    // Bought twice, in two tabs. The workspace needs one.
    logger.error(
      `[applyCustomDomainAddon] Tenant ${tenantId} already has add-on ${storedId}; cancelling ${subscription.id}. Refund it.`,
    );
    await cancelSupersededSubscription(tenantId, subscription.id);
    return;
  }

  await tenantsRepo.update({
    tenant_id: tenantId,
    id: tenantId,
    row: {
      domain_addon_subscription_id: subscription.id,
      domain_addon_status: subscription.status,
      domain_addon_ends_at: subscriptionPeriodEnd(subscription),
      domain_addon_cancelled: plannedCancellation(subscription).planned,
    },
  });
}

/**
 * Bring the add-on in step with the customer's subscriptions in Stripe, for a customer who returns from
 * paying before the webhook arrives.
 */
export async function syncCustomDomainAddon(tenantId: string, subscriptions: Stripe.Subscription[]): Promise<void> {
  const tenant = await readTenant(tenantId);
  const addons = subscriptions.filter(isCustomDomainAddon);
  const stored = addons.find((subscription) => subscription.id === tenant.domain_addon_subscription_id);
  if (stored) await applyCustomDomainAddon(tenantId, stored);
  const live = addons.find((subscription) => isModifiableSubscriptionStatus(subscription.status));
  if (live && live !== stored) await applyCustomDomainAddon(tenantId, live);
}

/**
 * Cancel the add-on when the workspace has no paid plan any more. Call it after every move to Free.
 * Never throws: the move to Free has already happened.
 */
export async function endCustomDomainAddonWithoutPlan(tenantId: string): Promise<void> {
  try {
    const tenant = await readTenant(tenantId);
    if (!tenant.domain_addon_subscription_id || onPaidPlan(tenant)) return;
    await cancelSupersededSubscription(tenantId, tenant.domain_addon_subscription_id);
    await clearCustomDomainAddon(tenantId);
  } catch (err) {
    logger.error({ err }, `[endCustomDomainAddonWithoutPlan] Could not end the add-on of tenant ${tenantId}`);
  }
}

/** The add-on is over: the workspace's pages are at its pplforms address only. */
async function clearCustomDomainAddon(tenantId: string): Promise<void> {
  await tenantsRepo.update({ tenant_id: tenantId, id: tenantId, row: NO_ADDON_COLUMNS });
  await removeCustomDomain(tenantsRepo.db, tenantId);
}
