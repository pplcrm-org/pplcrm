import type { Transaction } from 'kysely';
import type Stripe from 'stripe';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../lib/base.repo';
import { TenantsRepo } from '../auth/repositories/tenants.repo';
import { logger } from '../../logger';
import { isPaymentFailure } from '../../lib/stripe-errors';
import { getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { planItem } from './services/billing-shared';
import { paidColumnsAfterChange, paidQuantity, type StoredSubscription } from './paid-quantity';

const tenantsRepo = new TenantsRepo();

/** The columns of a workspace's own row that say what it is subscribed to and has paid for. */
function readSubscription(
  tenantId: string,
): Promise<(StoredSubscription & { subscription_ends_at: Date | null }) | undefined> {
  return BaseRepository.dbInstance
    .selectFrom('tenants')
    .select([
      'stripe_subscription_id',
      'subscription_plan',
      'subscription_interval',
      'subscription_quantity',
      'subscription_paid_quantity',
      'subscription_paid_until',
      'subscription_ends_at',
    ])
    .where('id', '=', tenantId)
    .executeTakeFirst();
}

/** The workspace's Stripe subscriptions: the plan's and the Campaign add-on's. Empty when it has none. */
async function storedSubscriptionIds(tenantId: string): Promise<string[]> {
  const row = await BaseRepository.dbInstance
    .selectFrom('tenants')
    .select(['stripe_subscription_id', 'campaign_addon_subscription_id', 'domain_addon_subscription_id'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  return [row?.stripe_subscription_id, row?.campaign_addon_subscription_id, row?.domain_addon_subscription_id].filter(
    (id) => id != null,
  );
}

/** Tries of the job that stops or restarts invoices. The wait grows by 30 seconds each time, so these
 * tries cover about 22 minutes of Stripe being unavailable. */
const COLLECTION_JOB_MAX_ATTEMPTS = 10;

/** Times one job corrects Stripe when the workspace's state changed while Stripe was answering. */
const MAX_COLLECTION_PASSES = 3;

/**
 * Queue the job that makes Stripe invoicing match the workspace's state. Call it inside the
 * transaction that pauses or reactivates a workspace, or that schedules or cancels its deletion, so
 * the job exists exactly when the change was saved, and is tried again when Stripe is unavailable.
 */
export async function enqueueSubscriptionCollectionSync(trx: Transaction<Models>, tenantId: string): Promise<void> {
  await trx
    .insertInto('background_jobs')
    .values({
      tenant_id: tenantId,
      payload: JSON.stringify({ type: 'sync_subscription_collection', tenant_id: tenantId }),
      status: 'pending',
      max_attempts: COLLECTION_JOB_MAX_ATTEMPTS,
    })
    .execute();
}

/** Whether invoices must be stopped now, or null when the workspace no longer exists. */
async function shouldStopInvoices(tenantId: string): Promise<boolean | null> {
  const tenant = await BaseRepository.dbInstance
    .selectFrom('tenants')
    .select(['paused_at', 'deletion_scheduled_at'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  if (!tenant) return null;
  return tenant.paused_at != null || tenant.deletion_scheduled_at != null;
}

/**
 * Stop Stripe invoices while a workspace is paused or scheduled for deletion, and restart them when
 * it is neither. The decision comes from the stored state and not from the caller, so reactivating a
 * workspace whose deletion is still scheduled does not restart invoices, and neither does cancelling
 * the deletion of a paused one.
 *
 * `behavior: 'void'` keeps the subscription, its price and its bracket quantity intact and voids
 * the invoices Stripe would otherwise raise, so a returning workspace resumes on exactly what it
 * had. Resuming clears the field (Stripe's empty-string unset).
 *
 * No-ops in mock mode and for a tenant with no stored subscription. Throws when Stripe refuses or
 * cannot be reached, so the job is tried again.
 */
export async function syncSubscriptionCollection(tenantId: string): Promise<void> {
  if (isMockMode) return;

  const subscriptionIds = await storedSubscriptionIds(tenantId);
  if (subscriptionIds.length === 0) return;

  let stop = await shouldStopInvoices(tenantId);
  for (let pass = 0; pass < MAX_COLLECTION_PASSES && stop != null; pass++) {
    for (const subscriptionId of subscriptionIds) {
      await getStripe().subscriptions.update(subscriptionId, {
        pause_collection: stop ? { behavior: 'void' } : '',
      });
    }
    logger.info(`[syncSubscriptionCollection] Tenant ${tenantId}: Stripe collection ${stop ? 'paused' : 'resumed'}`);

    // Two of these jobs can run at once (deletion scheduled, then cancelled straight away). Reading
    // the state again after the write means the last write always matches what is stored.
    const latest = await shouldStopInvoices(tenantId);
    if (latest === stop) return;
    stop = latest;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long before its renewal a subscription may be lowered. The usage check runs once a day, so a
 * few failed runs still leave one in time. Not earlier: the list may grow back in the meantime.
 */
const LOWER_BEFORE_RENEWAL_MS = 7 * DAY_MS;

function isShortlyBefore(renewal: Date, now: Date): boolean {
  const left = renewal.getTime() - now.getTime();
  return left > 0 && left <= LOWER_BEFORE_RENEWAL_MS;
}

function itemPeriodEnd(item: Stripe.SubscriptionItem | undefined): Date | null {
  const seconds = item?.current_period_end;
  return typeof seconds === 'number' ? new Date(seconds * 1000) : null;
}

/**
 * Lower the billed size to `quantity` when the subscription renews within a week, so that the renewal
 * charges the lower price. What was already paid for stays available until then (paid-quantity.ts).
 * Returns whether the subscription is now at `quantity`; false means it is not time yet.
 *
 * It has to be done before the renewal: Stripe charges the size it holds at that moment, and the
 * `invoice.paid` event only arrives after the charge.
 */
export async function lowerQuantityBeforeRenewal(tenantId: string, quantity: number): Promise<boolean> {
  return (await renewsWithinAWeek(tenantId)) && (await syncSubscriptionQuantity(tenantId, quantity));
}

/** Whether the plan's subscription renews within a week, so that what it bills may be lowered now. */
export async function renewsWithinAWeek(tenantId: string): Promise<boolean> {
  const stored = await readSubscription(tenantId);
  if (!stored) return false;
  const now = new Date();
  const storedEnd = stored.subscription_ends_at;
  // Most days this is all that is needed. A stored date that has passed is out of date: ask Stripe.
  const storedEndIsAhead = storedEnd != null && storedEnd > now;
  if (storedEndIsAhead && !isShortlyBefore(storedEnd, now)) return false;

  if (isMockMode) {
    if (!storedEndIsAhead) return false;
  } else {
    if (!stored.stripe_subscription_id) return false;
    const subscription = await getStripe().subscriptions.retrieve(stored.stripe_subscription_id);
    const renewal = itemPeriodEnd(planItem(subscription.items.data));
    if (renewal == null || !isShortlyBefore(renewal, now)) return false;
  }
  return true;
}

/**
 * Put the subscription back at the size that was already paid for, without a charge. Call it before a
 * change that Stripe prorates: Stripe credits or charges against the size the subscription has at that
 * moment, which can be lower than the size paid for.
 */
export async function restorePaidQuantity(tenantId: string, item: Stripe.SubscriptionItem): Promise<void> {
  const stored = await readSubscription(tenantId);
  const live = item.quantity ?? 0;
  const paid = stored ? (paidQuantity(stored, new Date()) ?? 0) : 0;
  if (!stored?.stripe_subscription_id || paid <= live) return;
  await getStripe().subscriptions.update(stored.stripe_subscription_id, {
    items: [{ id: item.id, quantity: paid }],
    proration_behavior: 'none',
  });
}

/**
 * Sync a tenant's billed Stripe `quantity` (the 1-based bracket index — see
 * `libs/common/src/lib/billing/plans.ts`) to `quantity`.
 *
 * - **Mock mode:** no live Stripe subscription exists, so this just writes
 *   `tenants.subscription_quantity` directly.
 * - **Live mode:** fetches the live subscription; if its plan item's quantity already equals
 *   `quantity`, this is an idempotent no-op. Otherwise it calls `stripe.subscriptions.update`
 *   and writes the column optimistically — the `customer.subscription.updated` webhook
 *   re-syncs it authoritatively afterward. Proration depends on the direction of the change:
 *   - **Any increase** (monthly or annual): `proration_behavior: 'always_invoice'` — Stripe
 *     invoices the prorated difference for the remainder of the current period immediately.
 *     Deferring to renewal would let a tenant buy the lowest bracket, grow into a big send,
 *     then cancel before the higher bracket ever billed. It also keeps the invariant the
 *     send-time email allowance relies on: it always comes from a PAID-FOR bracket (see
 *     newsletters/send-guards.ts).
 *   - **An increase up to a size this period already paid for** (the size was lowered before the
 *     renewal and the list grew back): `'none'`. Beyond it, only the difference with the paid size is
 *     invoiced.
 *   - **Any decrease**: `proration_behavior: 'none'` — never a mid-cycle credit. The size that was
 *     paid for is stored with its end date, and stays the allowance until then (paid-quantity.ts).
 *
 * Returns whether the subscription is now at `quantity`. False means nothing was changed or charged,
 * because the workspace has no Stripe subscription, the subscription has no line item, or the
 * payment for a larger size failed (`payment_behavior: 'error_if_incomplete'`).
 *
 * Split out of `controller.ts` into its own module (rather than exported from there) so
 * `usage-limits.ts` can import it without creating an import cycle with `controller.ts` (which
 * itself imports `getPlanLimits` from `usage-limits.ts`).
 */
export async function syncSubscriptionQuantity(tenantId: string, quantity: number): Promise<boolean> {
  const stored = await readSubscription(tenantId);
  if (!stored) return false;

  if (isMockMode) {
    await storeQuantity(tenantId, stored, quantity, stored.subscription_ends_at);
    return true;
  }

  const subscriptionId = stored.stripe_subscription_id;
  if (!subscriptionId) {
    logger.warn(`[syncSubscriptionQuantity] Tenant ${tenantId} has no Stripe subscription — skipping sync`);
    return false;
  }

  const subscription = await getStripe().subscriptions.retrieve(subscriptionId);
  const item = planItem(subscription.items.data);
  if (!item) {
    logger.warn(`[syncSubscriptionQuantity] Tenant ${tenantId}'s subscription has no line items — skipping sync`);
    return false;
  }

  if (item.quantity === quantity) {
    return true; // Already in sync — idempotent no-op.
  }

  const isIncrease = quantity > (item.quantity ?? 0);
  const paid = paidQuantity(stored, new Date()) ?? 0;
  const alreadyPaid = isIncrease && quantity <= paid;
  if (isIncrease && !alreadyPaid) await restorePaidQuantity(tenantId, item);

  const isCharged = isIncrease && !alreadyPaid;
  try {
    await getStripe().subscriptions.update(subscriptionId, {
      items: [{ id: item.id, quantity }],
      proration_behavior: isCharged ? 'always_invoice' : 'none',
      // When the difference cannot be collected, Stripe refuses the change and leaves the size as it
      // was. Without this Stripe raises the size anyway and leaves an unpaid invoice, and the larger
      // email allowance would be given for a size that was not paid for.
      ...(isCharged ? { payment_behavior: 'error_if_incomplete' as const } : {}),
    });
  } catch (err) {
    if (!isCharged || !isPaymentFailure(err)) throw err;
    logger.warn({ err }, `[syncSubscriptionQuantity] Payment failed for tenant ${tenantId}; the size stays as it was`);
    return false;
  }

  await storeQuantity(tenantId, stored, quantity, itemPeriodEnd(item));
  return true;
}

async function storeQuantity(
  tenantId: string,
  stored: StoredSubscription,
  quantity: number,
  periodEnd: Date | null,
): Promise<void> {
  const size = {
    stripe_subscription_id: stored.stripe_subscription_id,
    subscription_plan: stored.subscription_plan,
    subscription_interval: stored.subscription_interval,
    subscription_quantity: quantity,
  };
  await tenantsRepo.update({
    tenant_id: tenantId,
    id: tenantId,
    row: {
      subscription_quantity: quantity,
      ...paidColumnsAfterChange(stored, size, periodEnd?.toISOString() ?? null, new Date()),
    },
  });
}
