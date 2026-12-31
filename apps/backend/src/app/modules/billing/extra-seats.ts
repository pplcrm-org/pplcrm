import type { Kysely } from 'kysely';
import type Stripe from 'stripe';
import { campaignAddonIsOn, hasSettledPlan, staffSeatLimit, type BillingInterval } from '@common';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { isPaymentFailure } from '../../lib/stripe-errors';
import { logger } from '../../logger';
import { asBillingInterval, extraSeatItem, extraSeatPriceId, tenantsRepo } from './services/billing-shared';
import { renewsWithinAWeek } from './subscription-sync';

/*
 * Staff seats beyond the ones a plan includes. They are a second line on the plan's Stripe
 * subscription, so they renew, pause and end with it. `tenants.extra_staff_seats` follows that line.
 *
 * A seat is bought when a user is added and charged for the rest of the period. When a user leaves, the
 * seat stays bought and can be used again, and it is given back shortly before the next renewal.
 */

/** The columns that decide how many staff seats a workspace has. */
export interface SeatColumns {
  subscription_plan: string | null;
  subscription_status: string | null;
  subscription_interval: string | null;
  stripe_subscription_id: string | null;
  campaign_addon_status: string | null;
  campaign_addon_cancelled: boolean;
  extra_staff_seats: number;
}

export function readSeatColumns(tenantId: string, db: Kysely<Models>): Promise<SeatColumns | undefined> {
  return db
    .selectFrom('tenants')
    .select([
      'subscription_plan',
      'subscription_status',
      'subscription_interval',
      'stripe_subscription_id',
      'campaign_addon_status',
      'campaign_addon_cancelled',
      'extra_staff_seats',
    ])
    .where('id', '=', tenantId)
    .executeTakeFirst();
}

/** The seats a workspace may use now. null = no limit. */
export function currentSeatLimit(row: SeatColumns | undefined): number | null {
  return staffSeatLimit(row?.subscription_plan, {
    campaignAddon: campaignAddonIsOn(row?.campaign_addon_status),
    extraSeats: row?.extra_staff_seats ?? 0,
  });
}

/** The seats that are left once a planned end of the Campaign add-on happens. null = no limit. */
export function seatLimitAfterCancelledAddon(row: SeatColumns | undefined): number | null {
  return staffSeatLimit(row?.subscription_plan, {
    campaignAddon: campaignAddonIsOn(row?.campaign_addon_status) && !row?.campaign_addon_cancelled,
    extraSeats: row?.extra_staff_seats ?? 0,
  });
}

/** How many seats have to be bought on `planName` for `users` users. */
export function extraSeatsNeeded(planName: string | null, users: number, campaignAddon: boolean): number {
  const included = staffSeatLimit(planName, { campaignAddon, extraSeats: 0 });
  return included === null ? 0 : Math.max(0, users - included);
}

/** Whether the subscription can be charged for a seat now. Not while its last payment is failing. */
export function canChargeForSeats(row: Pick<SeatColumns, 'subscription_status' | 'stripe_subscription_id'>): boolean {
  return (
    row.stripe_subscription_id !== null &&
    hasSettledPlan(row.subscription_status) &&
    row.subscription_status !== 'past_due'
  );
}

/** The change to a subscription's lines that makes it bill `count` extra seats. Empty when nothing changes. */
export function extraSeatChange(
  items: readonly Stripe.SubscriptionItem[],
  count: number,
  interval: BillingInterval,
): Stripe.SubscriptionUpdateParams.Item[] {
  const existing = extraSeatItem(items);
  if (count === 0) return existing ? [{ id: existing.id, deleted: true }] : [];
  const price = extraSeatPriceId(interval);
  if (!existing) return [{ price, quantity: count }];
  if (existing.price.id === price && existing.quantity === count) return [];
  return [{ id: existing.id, price, quantity: count }];
}

/**
 * Make the subscription bill exactly `count` extra seats. More seats are charged at once for the rest of
 * the period; fewer change nothing until the renewal, and nothing is refunded.
 *
 * Returns false when nothing was changed or charged, because the workspace has no subscription to charge
 * or the payment failed.
 */
export async function setExtraSeats(tenantId: string, count: number): Promise<boolean> {
  const row = await readSeatColumns(tenantId, tenantsRepo.db);
  if (!row || !canChargeForSeats(row) || !row.stripe_subscription_id) return false;

  if (!isMockMode) {
    const subscription = await getStripe().subscriptions.retrieve(row.stripe_subscription_id);
    const data = subscription.items.data;
    const items = extraSeatChange(data, count, asBillingInterval(row.subscription_interval));
    const isIncrease = count > (extraSeatItem(data)?.quantity ?? 0);
    if (items.length > 0) {
      try {
        await getStripe().subscriptions.update(row.stripe_subscription_id, {
          items,
          proration_behavior: isIncrease ? 'always_invoice' : 'none',
          // Without this Stripe adds the seat anyway and leaves an unpaid invoice.
          ...(isIncrease ? { payment_behavior: 'error_if_incomplete' as const } : {}),
        });
      } catch (err) {
        if (!isIncrease || !isPaymentFailure(err)) throw err;
        logger.warn({ err }, `[setExtraSeats] Payment failed for tenant ${tenantId}; no seat was added`);
        return false;
      }
    }
  }
  await tenantsRepo.update({ tenant_id: tenantId, id: tenantId, row: { extra_staff_seats: count } });
  return true;
}

/** Give back seats nobody uses, when the subscription renews within a week. */
export async function lowerExtraSeatsBeforeRenewal(tenantId: string, count: number): Promise<void> {
  if (await renewsWithinAWeek(tenantId)) await setExtraSeats(tenantId, count);
}
