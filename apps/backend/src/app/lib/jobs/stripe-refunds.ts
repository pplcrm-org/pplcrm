import { getStripe } from '../stripe-platform-client';

/** Refund states in which the donor does not get the money. The others are paid or on their way. */
const UNPAID_REFUND_STATUSES: readonly (string | null)[] = ['failed', 'canceled'];
/** Stripe's largest page. One donation does not have more refunds than this. */
const REFUNDS_LOOKUP_LIMIT = 100;

/**
 * Ask Stripe how much of a charge is refunded now, on the connected account that holds it. Added up from
 * the refunds themselves, so one that failed is left out. Read-only, so a retried event can repeat it.
 */
export async function fetchRefundedCents(chargeId: string, connectedAccountId: string): Promise<number> {
  const refunds = await getStripe().refunds.list(
    { charge: chargeId, limit: REFUNDS_LOOKUP_LIMIT },
    { stripeAccount: connectedAccountId },
  );
  return refunds.data
    .filter((refund) => !UNPAID_REFUND_STATUSES.includes(refund.status))
    .reduce((sum, refund) => sum + refund.amount, 0);
}
