/**
 * The size a workspace has paid for in its current billing period, when that is more than
 * `tenants.subscription_quantity` (which follows Stripe). The size is lowered before the renewal, so
 * that the renewal charges the lower price, but what was already paid for stays until then.
 */

/** The `tenants` columns the allowance depends on. */
export interface QuantityColumns {
  subscription_quantity: number | null;
  subscription_paid_quantity: number | null;
  subscription_paid_until: Date | string | null;
}

/** What a stored or reported subscription is: the payment of one says nothing about another. */
interface SubscriptionIdentity {
  stripe_subscription_id: string | null;
  subscription_plan: string | null;
  subscription_interval: string | null;
}

export type StoredSubscription = QuantityColumns & SubscriptionIdentity;

/** Nothing beyond `subscription_quantity` is paid for. */
export const NOTHING_PAID_BEYOND = { subscription_paid_quantity: null, subscription_paid_until: null } as const;

/** The size paid for beyond `subscription_quantity`, or null when there is none now. */
export function paidQuantity(row: QuantityColumns, now: Date): number | null {
  const { subscription_paid_quantity: quantity, subscription_paid_until: until } = row;
  if (quantity == null || until == null) return null;
  return new Date(until).getTime() > now.getTime() ? quantity : null;
}

/** The size whose limits apply now. Every limit that depends on the size must use this one. */
export function allowanceQuantity(row: QuantityColumns, now: Date): number {
  return Math.max(Number(row.subscription_quantity ?? 1) || 1, paidQuantity(row, now) ?? 0);
}

/**
 * The paid-size columns to store together with a new size. Lowering the size of the same subscription
 * keeps the highest size paid for, until `periodEnd`. Another plan, interval or subscription is
 * invoiced on its own, and Stripe credits the unused part of the old one, so nothing is kept.
 */
export function paidColumnsAfterChange(
  stored: StoredSubscription,
  next: SubscriptionIdentity & { subscription_quantity: number },
  periodEnd: string | null,
  now: Date,
): Pick<QuantityColumns, 'subscription_paid_quantity'> & { subscription_paid_until: string | null } {
  const sameSubscription =
    stored.stripe_subscription_id === next.stripe_subscription_id &&
    stored.subscription_plan === next.subscription_plan &&
    stored.subscription_interval === next.subscription_interval;
  if (!sameSubscription) return NOTHING_PAID_BEYOND;

  const allowance = allowanceQuantity(stored, now);
  if (allowance <= next.subscription_quantity) return NOTHING_PAID_BEYOND;

  // Already lowered in this period: the end date stored then is the end of the period that was paid.
  const storedUntil = paidQuantity(stored, now) == null ? null : stored.subscription_paid_until;
  const until = storedUntil == null ? periodEnd : new Date(storedUntil).toISOString();
  return until == null
    ? NOTHING_PAID_BEYOND
    : { subscription_paid_quantity: allowance, subscription_paid_until: until };
}
