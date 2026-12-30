import type Stripe from 'stripe';
import {
  CAMPAIGN_ADDON,
  campaignAddonIsOn,
  extraSeatPriceLabel,
  getPlanDef,
  PLANS_BY_KEY,
  staffSeatLimit,
} from '@common';

import { env } from '../../../env';
import { BadRequestError, NotFoundError, PreconditionFailedError } from '../../errors/app-errors';
import { queueSkippedHouseholds } from '../../lib/gis/geocode-queue';
import { campaignAddonEndedEmail } from '../../lib/mail/messages/workspace';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { assertMockModeAllowed, getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { findStaffAlertRecipient } from '../../lib/tenant-members';
import { logger } from '../../logger';
import { extraSeatsNeeded, setExtraSeats } from './extra-seats';
import {
  asTenantBillingRow,
  billingPageUrl,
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
import { countStaffSeats, countOfUsers } from './staff-seats';

/*
 * The Campaign add-on (CAMPAIGN_ADDON in libs/common/src/lib/billing/plans.ts).
 *
 * It is a Stripe subscription of its own, always monthly, beside the one of the plan. That is what lets a
 * customer on annual billing buy single months, and lets either one be cancelled without touching the
 * other. It is cancelled at the end of a month that is paid for, never in the middle, so there is
 * nothing to refund. It cannot exist without a paid plan and is cancelled when that ends.
 *
 * Everything that handles a customer's subscriptions has to tell the two apart: `isCampaignAddon`.
 */

const ADDON_METADATA = { kind: 'campaign_addon' } as const;

const NO_ADDON_COLUMNS = {
  campaign_addon_subscription_id: null,
  campaign_addon_status: null,
  campaign_addon_ends_at: null,
  campaign_addon_cancelled: false,
} as const;

type AddonEndReason = 'cancelled' | 'unpaid';

/** Whether a Stripe subscription or Checkout session is for the add-on and not for a plan. */
export function isCampaignAddon(object: { metadata: Stripe.Metadata | null }): boolean {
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
export async function startCampaignAddon(tenantId: string): Promise<{ url: string }> {
  const tenant = await readTenant(tenantId);
  if (campaignAddonIsOn(tenant.campaign_addon_status)) {
    throw new BadRequestError(`This workspace already has the ${CAMPAIGN_ADDON.name}.`);
  }
  if (!onPaidPlan(tenant) || !tenant.stripe_subscription_id) {
    throw new BadRequestError(`The ${CAMPAIGN_ADDON.name} needs a paid plan. Choose Grassroots or Movement first.`);
  }
  if (!isModifiableSubscriptionStatus(tenant.subscription_status) || tenant.subscription_status === 'past_due') {
    throw new PreconditionFailedError(
      'Your last payment did not go through. Update your payment method first, then add the Campaign add-on.',
    );
  }

  if (isMockMode) {
    assertMockModeAllowed();
    const monthLater = new Date();
    monthLater.setMonth(monthLater.getMonth() + 1);
    await tenantsRepo.update({
      tenant_id: tenantId,
      id: tenantId,
      row: {
        campaign_addon_subscription_id: 'sub_mock_addon_' + Math.random().toString(36).substring(7),
        campaign_addon_status: 'active',
        campaign_addon_ends_at: monthLater.toISOString(),
        campaign_addon_cancelled: false,
      },
    });
    await queueLookups(tenantId);
    return { url: `${billingPageUrl()}?addon_success=true` };
  }

  // The add-on would be cut off together with the plan, in a month that is paid for.
  const plan = await getStripe().subscriptions.retrieve(tenant.stripe_subscription_id);
  if (plannedCancellation(plan).planned) {
    throw new PreconditionFailedError(
      'This workspace is set to move to the Free plan. Resume your subscription first, then add the Campaign add-on.',
    );
  }
  if (!env.stripeCampaignAddonPriceId) throw new Error('STRIPE_CAMPAIGN_ADDON_PRICE_ID is not configured');
  if (!tenant.stripe_customer_id) throw new Error(`Tenant ${tenantId} has a subscription but no Stripe customer`);

  const url = await createSubscriptionCheckout({
    tenantId,
    customerId: tenant.stripe_customer_id,
    lineItems: [{ price: env.stripeCampaignAddonPriceId, quantity: 1 }],
    metadata: ADDON_METADATA,
    successQuery: 'addon_success=true',
  });
  if (!url) throw new Error('Stripe returned no address for the add-on checkout');
  return { url };
}

/** End the add-on when the month that is paid for is over. It keeps working until then. */
export async function cancelCampaignAddon(tenantId: string): Promise<{ endsAt: string | null }> {
  const tenant = await readTenant(tenantId);
  if (!campaignAddonIsOn(tenant.campaign_addon_status) || !tenant.campaign_addon_subscription_id) {
    throw new BadRequestError(`This workspace does not have the ${CAMPAIGN_ADDON.name}.`);
  }
  await assertStaffFitWithoutAddon(tenant);

  let endsAt = tenant.campaign_addon_ends_at?.toISOString() ?? null;
  if (!isMockMode) {
    const updated = await getStripe().subscriptions.update(tenant.campaign_addon_subscription_id, {
      cancel_at_period_end: true,
    });
    endsAt = subscriptionPeriodEnd(updated);
  }
  await tenantsRepo.update({
    tenant_id: tenantId,
    id: tenantId,
    row: { campaign_addon_cancelled: true, campaign_addon_ends_at: endsAt },
  });
  return { endsAt };
}

/**
 * On a plan that sells seats, the users the add-on made room for are charged when it ends, and the page
 * says so before the customer confirms. On another plan they have to leave first.
 */
async function assertStaffFitWithoutAddon(tenant: TenantBillingRow): Promise<void> {
  const plan = getPlanDef(tenant.subscription_plan) ?? PLANS_BY_KEY.free;
  if (plan.sellsExtraSeats || plan.seats === null) return;
  const users = await countStaffSeats(tenant.id, tenantsRepo.db);
  if (users <= plan.seats) return;
  throw new PreconditionFailedError(
    `You have ${countOfUsers(users)}, including pending invitations, and the ${plan.name} plan includes ${plan.seats} ` +
      `without the ${CAMPAIGN_ADDON.name}. Deactivate or delete ${countOfUsers(users - plan.seats)} on the Users page first.`,
  );
}

/** Take a planned end of the add-on back. */
export async function resumeCampaignAddon(tenantId: string): Promise<void> {
  const tenant = await readTenant(tenantId);
  const subscriptionId = tenant.campaign_addon_subscription_id;
  if (!campaignAddonIsOn(tenant.campaign_addon_status) || !subscriptionId || !tenant.campaign_addon_cancelled) {
    throw new BadRequestError(`The ${CAMPAIGN_ADDON.name} is not set to end.`);
  }
  if (!isMockMode) {
    const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
    await getStripe().subscriptions.update(subscriptionId, withoutCancellation(subscription));
  }
  await tenantsRepo.update({ tenant_id: tenantId, id: tenantId, row: { campaign_addon_cancelled: false } });
}

/** Copy the state of an add-on subscription onto the workspace, and run what follows when it starts or ends. */
export async function applyCampaignAddon(tenantId: string, subscription: Stripe.Subscription): Promise<void> {
  const tenant = await readTenant(tenantId);
  const storedId = tenant.campaign_addon_subscription_id;
  // Nothing is given before the first payment.
  if (subscription.status === INCOMPLETE_STATUS) return;

  if (!isModifiableSubscriptionStatus(subscription.status)) {
    if (storedId !== subscription.id) return;
    // It would keep writing invoices. Buying it again is a new subscription.
    if (subscription.status === UNPAID_STATUS) await cancelSupersededSubscription(tenantId, subscription.id);
    await endCampaignAddon(tenant, tenant.campaign_addon_cancelled ? 'cancelled' : 'unpaid');
    return;
  }

  if (!onPaidPlan(tenant)) {
    logger.warn(`[applyCampaignAddon] Tenant ${tenantId} has no paid plan; cancelling add-on ${subscription.id}`);
    await cancelSupersededSubscription(tenantId, subscription.id);
    if (storedId === subscription.id) await clearCampaignAddon(tenantId);
    return;
  }
  if (storedId && storedId !== subscription.id) {
    // Bought twice, in two tabs. The workspace needs one.
    logger.error(
      `[applyCampaignAddon] Tenant ${tenantId} already has add-on ${storedId}; cancelling ${subscription.id}. Refund it.`,
    );
    await cancelSupersededSubscription(tenantId, subscription.id);
    return;
  }

  await tenantsRepo.update({
    tenant_id: tenantId,
    id: tenantId,
    row: {
      campaign_addon_subscription_id: subscription.id,
      campaign_addon_status: subscription.status,
      campaign_addon_ends_at: subscriptionPeriodEnd(subscription),
      campaign_addon_cancelled: plannedCancellation(subscription).planned,
    },
  });
  if (!storedId) await queueLookups(tenantId);
}

/**
 * Bring the add-on in step with the customer's subscriptions in Stripe, for a customer who returns from
 * paying before the webhook arrives.
 */
export async function syncCampaignAddon(tenantId: string, subscriptions: Stripe.Subscription[]): Promise<void> {
  const tenant = await readTenant(tenantId);
  const addons = subscriptions.filter(isCampaignAddon);
  const stored = addons.find((subscription) => subscription.id === tenant.campaign_addon_subscription_id);
  if (stored) await applyCampaignAddon(tenantId, stored);
  const live = addons.find((subscription) => isModifiableSubscriptionStatus(subscription.status));
  if (live && live !== stored) await applyCampaignAddon(tenantId, live);
}

/**
 * Cancel the add-on when the workspace has no paid plan any more. Call it after every move to Free.
 * Returns whether there was one. Never throws: the move to Free has already happened.
 */
export async function endCampaignAddonWithoutPlan(tenantId: string): Promise<boolean> {
  try {
    const tenant = await readTenant(tenantId);
    if (!tenant.campaign_addon_subscription_id || onPaidPlan(tenant)) return false;
    await cancelSupersededSubscription(tenantId, tenant.campaign_addon_subscription_id);
    await clearCampaignAddon(tenantId);
    return true;
  } catch (err) {
    logger.error({ err }, `[endCampaignAddonWithoutPlan] Could not end the add-on of tenant ${tenantId}`);
    return false;
  }
}

async function clearCampaignAddon(tenantId: string): Promise<void> {
  await tenantsRepo.update({ tenant_id: tenantId, id: tenantId, row: NO_ADDON_COLUMNS });
}

/** The add-on is over while the plan goes on: charge for the users who stay, and tell the owner. */
async function endCampaignAddon(tenant: TenantBillingRow, reason: AddonEndReason): Promise<void> {
  await clearCampaignAddon(tenant.id);
  logger.info(`Campaign add-on of tenant ${tenant.id} ended (${reason})`);
  if (!onPaidPlan(tenant)) return;

  const plan = getPlanDef(tenant.subscription_plan) ?? PLANS_BY_KEY.free;
  const users = await countStaffSeats(tenant.id, tenantsRepo.db);
  const needed = plan.sellsExtraSeats ? extraSeatsNeeded(plan.key, users, false) : 0;
  let seatCharge: string | null = null;
  // The daily usage check tries again when this fails.
  if (needed > tenant.extra_staff_seats && (await setExtraSeats(tenant.id, needed))) {
    seatCharge = `${countOfUsers(needed)} at ${extraSeatPriceLabel(needed, tenant.subscription_interval)}`;
  }

  try {
    const admin = await findStaffAlertRecipient(tenantsRepo.db, tenant.id);
    if (!admin?.email) return;
    await new TransactionalEmailService({ defaultAudience: 'account' }).sendMail({
      to: admin.email,
      ...campaignAddonEndedEmail({
        firstName: admin.first_name,
        unpaid: reason === 'unpaid',
        seatCharge,
        seats: staffSeatLimit(plan.key, { campaignAddon: false, extraSeats: 0 }),
      }),
    });
  } catch (err) {
    logger.error({ err }, `Failed to send the email about the end of the add-on to tenant ${tenant.id}`);
  }
}

/** Look up the addresses that were saved without the add-on. Never throws. */
async function queueLookups(tenantId: string): Promise<void> {
  try {
    await queueSkippedHouseholds(tenantsRepo.db, tenantId);
  } catch (err) {
    logger.error({ err }, `Failed to queue address lookups after the add-on started for tenant ${tenantId}`);
  }
}
