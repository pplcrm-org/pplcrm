import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { isRecord } from './stripe-invoice-shape';

/**
 * Decides whether a connected-account event that matches no pledge or no gift is about something
 * pplCRM created. The connected account belongs to the campaign, so it can in principle hold
 * subscriptions and charges that have nothing to do with us.
 *
 * - `pplcrm`: the payload shows we created it, so a missing record is a real problem.
 * - `other`: the payload shows we did not.
 * - `unknown`: the payload lacks the fields that would say. Treated as a problem by the worker,
 *   because staying silent could hide a payment that was never recorded.
 */
export type StripeObjectOwner = 'pplcrm' | 'other' | 'unknown';

/**
 * `createRecurringCheckoutSession` puts `tenantId` and `personId` on every subscription it creates,
 * and Stripe copies the subscription's metadata onto each of its invoices: at
 * `parent.subscription_details.metadata` in the new invoice layout, `subscription_details.metadata`
 * in the old one.
 */
export function invoiceSubscriptionOwner(invoice: unknown, tenantId: string): StripeObjectOwner {
  if (!isRecord(invoice)) return 'unknown';
  const parent = invoice['parent'];
  const details = isRecord(parent) ? parent['subscription_details'] : invoice['subscription_details'];
  if (!isRecord(details) || !('metadata' in details)) return 'unknown';
  const metadata = details['metadata'];
  if (!isRecord(metadata)) return 'other';
  return metadata['personId'] && String(metadata['tenantId']) === tenantId ? 'pplcrm' : 'other';
}

/** Whether a subscription object is a monthly gift to this workspace, from the metadata named above. */
export function isPledgeSubscription(subscription: unknown, tenantId: string): boolean {
  const metadata = isRecord(subscription) ? subscription['metadata'] : null;
  return isRecord(metadata) && Boolean(metadata['personId']) && String(metadata['tenantId']) === tenantId;
}

/**
 * Our one-time checkouts put no metadata on the charge, but Stripe does record on every charge the
 * Connect platform that created it (`application`) and the fee that platform took
 * (`application_fee`). pplCRM is the only platform these accounts are connected to.
 */
export function chargeOwner(charge: unknown): StripeObjectOwner {
  if (!isRecord(charge)) return 'unknown';
  if (charge['application'] || charge['application_fee']) return 'pplcrm';
  return 'application' in charge ? 'other' : 'unknown';
}

/**
 * A dispute payload names its payment intent but says nothing about who created the charge. The
 * remaining evidence is our own queue: an event for the gift with that payment intent that has not
 * been processed yet, or that failed. (A new-layout invoice does not name its payment intent, so a
 * monthly gift whose own event failed is not found here. That failed event is reported by itself.)
 */
export async function hasUnfinishedGiftEvent(
  db: Kysely<Models>,
  tenantId: string,
  paymentIntentId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('webhook_events')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('status', '!=', 'processed')
    .where('type', 'in', ['checkout.session.completed', 'invoice.payment_succeeded'])
    .where(sql<boolean>`payload -> 'data' -> 'object' ->> 'payment_intent' = ${paymentIntentId}`)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}
