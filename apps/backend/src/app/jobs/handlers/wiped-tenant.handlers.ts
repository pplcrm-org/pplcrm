import { OutsideServiceError } from '../../lib/jobs/job-errors';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { StorageService } from '../../lib/storage.service';
import { isTemporaryStripeFailure } from '../../lib/stripe-errors';
import { getStripe } from '../../lib/stripe-platform-client';
import { logger } from '../../logger';
import { isAlreadyCancelledInStripe } from '../../modules/donations/controller';

/**
 * What is left to do outside the database after a workspace was wiped (lib/jobs/wiped-tenant-queue.ts).
 * Nothing in the database names these subscriptions and files any more, so a job that is given up
 * reports its ids in its message, and the work is then done by hand. The operator digest shows only the
 * number of failed jobs of a type and one of the messages; the others are in the failed rows of
 * `background_jobs`, which are kept for 30 days.
 */

const STRIPE_PAGE_SIZE = 100;

/** Subscription states in which Stripe will never charge again. */
const ENDED_SUBSCRIPTION_STATUSES = ['canceled', 'incomplete_expired'];

/** File deletes in flight at once within one job. */
const FILE_DELETE_CONCURRENCY = 16;

/** A temporary failure at Stripe is tried again for hours; anything else is an ordinary failure. */
function stripeFailure(message: string, err: unknown): Error {
  const full = `${message}: ${err instanceof Error ? err.message : String(err)}`;
  return isTemporaryStripeFailure(err) ? new OutsideServiceError(full) : new Error(full, { cause: err });
}

/** Cancels at once and with no last invoice. A subscription that has already ended is a success. */
async function cancelSubscription(subscriptionId: string, accountId: string | null): Promise<void> {
  const { subscriptions } = getStripe();
  try {
    if (accountId == null) await subscriptions.cancel(subscriptionId);
    else await subscriptions.cancel(subscriptionId, {}, { stripeAccount: accountId });
  } catch (err) {
    if (!isAlreadyCancelledInStripe(err)) throw err;
  }
}

/** Cancels the workspace's own subscription, or one donor's monthly gift on its connected account. */
export async function handleCancelWipedTenantSubscription(
  payload: JobPayloadOf<'cancel-wiped-tenant-subscription'>,
): Promise<void> {
  const { wiped_tenant_id: tenantId, subscription_id: subscriptionId, account_id: accountId } = payload;
  try {
    await cancelSubscription(subscriptionId, accountId);
  } catch (err) {
    const what =
      accountId == null
        ? `Subscription ${subscriptionId} of deleted workspace ${tenantId}`
        : `Monthly gift ${subscriptionId} on account ${accountId} of deleted workspace ${tenantId}`;
    throw stripeFailure(`${what} was not cancelled and can still be charged. Cancel it in Stripe`, err);
  }
  logger.info({ tenantId, subscriptionId, accountId }, 'Cancelled a Stripe subscription of a wiped tenant');
}

/**
 * Closes the checkout pages donors still have open, then cancels the monthly gifts Stripe holds for
 * the workspace. A gift started a moment before the wipe is in Stripe before its event reaches us, so
 * the stored pledges alone would miss it (same reasoning as `disconnect` in stripe-connect.ts).
 */
export async function handleCloseWipedTenantGifts(payload: JobPayloadOf<'close-wiped-tenant-gifts'>): Promise<void> {
  const { wiped_tenant_id: tenantId, account_id: accountId } = payload;
  const stripe = getStripe();
  const onAccount = { stripeAccount: accountId };
  try {
    const openCheckoutIds: string[] = [];
    for await (const session of stripe.checkout.sessions.list({ status: 'open', limit: STRIPE_PAGE_SIZE }, onAccount)) {
      if (session.mode === 'subscription') openCheckoutIds.push(session.id);
    }
    for (const sessionId of openCheckoutIds) {
      try {
        await stripe.checkout.sessions.expire(sessionId, {}, onAccount);
      } catch (err) {
        if (isTemporaryStripeFailure(err)) throw err;
        // The donor just paid: the subscription is in the list below.
        logger.info({ err, tenantId, sessionId }, 'A checkout of a wiped tenant could not be closed');
      }
    }

    const giftIds: string[] = [];
    for await (const subscription of stripe.subscriptions.list({ limit: STRIPE_PAGE_SIZE }, onAccount)) {
      if (subscription.metadata?.['tenantId'] !== tenantId) continue;
      if (!ENDED_SUBSCRIPTION_STATUSES.includes(subscription.status)) giftIds.push(subscription.id);
    }
    // One refusal must not keep the others charged: try them all, then fail with the first error.
    const refusals: unknown[] = [];
    for (const id of giftIds) {
      try {
        await cancelSubscription(id, accountId);
      } catch (err) {
        logger.warn({ err, tenantId, accountId, subscriptionId: id }, 'Stripe did not cancel a monthly gift');
        refusals.push(err);
      }
    }
    if (refusals.length > 0) throw refusals.find(isTemporaryStripeFailure) ?? refusals[0];
  } catch (err) {
    throw stripeFailure(
      `Monthly gifts on account ${accountId} of deleted workspace ${tenantId} may still be charged. Check that account in Stripe`,
      err,
    );
  }
}

/** Deletes files of the workspace from the storage account. A file that is already gone is a success. */
export async function handleDeleteWipedTenantFiles(payload: JobPayloadOf<'delete-wiped-tenant-files'>): Promise<void> {
  const { wiped_tenant_id: tenantId, keys } = payload;
  const storage = new StorageService();
  let next = 0;
  const failed: string[] = [];
  let lastError: unknown;
  const worker = async (): Promise<void> => {
    for (let key = keys[next++]; key != null; key = keys[next++]) {
      try {
        await storage.delete(key);
      } catch (err) {
        failed.push(key);
        lastError = err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(FILE_DELETE_CONCURRENCY, keys.length) }, worker));
  if (failed.length === 0) return;

  logger.warn({ err: lastError, tenantId, failed: failed.length }, 'Files of a wiped tenant could not be deleted');
  throw new OutsideServiceError(
    `${failed.length} of ${keys.length} files of deleted workspace ${tenantId} were not deleted, the first is ${failed[0]}`,
  );
}
