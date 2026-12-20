import type { Kysely, Transaction } from 'kysely';
import Stripe from 'stripe';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { logger } from '../../../logger';
import { getStripe } from '../../stripe-platform-client';
import { OutsideServiceError } from '../job-errors';
import type { JobPayloadOf } from '../job-payloads';

const RATE_LIMITED_STATUS = 429;
const SERVER_ERROR_STATUS = 500;

/** Queues the return of our platform fee on a gift that was refunded in full. */
export async function enqueueApplicationFeeRefund(
  db: Kysely<Models> | Transaction<Models>,
  { tenantId, applicationFeeId }: { tenantId: string; applicationFeeId: string },
): Promise<void> {
  await db
    .insertInto('background_jobs')
    .values({
      tenant_id: tenantId,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({
        type: 'refund-application-fee',
        tenant_id: tenantId,
        application_fee_id: applicationFeeId,
      }),
      run_at: new Date(),
      max_attempts: 3,
    })
    .execute();
}

/**
 * Returns what is left of one platform fee. Application fees live on the PLATFORM account, so there is
 * no stripeAccount option.
 *
 * A fee can be queued twice (Stripe delivers events more than once) and a lost answer makes the worker
 * try again. It is still returned once: the fee is read first, the idempotency key is the same for
 * every attempt at the same fee, and Stripe never refunds more than the fee itself.
 *
 * An outage is retried for about eight hours. A job that is given up is reported in the operator digest
 * with the message thrown here, so that message names the fee and the workspace.
 */
export async function handleRefundApplicationFee(payload: JobPayloadOf<'refund-application-fee'>): Promise<void> {
  const { tenant_id: tenantId, application_fee_id: feeId } = payload;
  const { applicationFees } = getStripe();
  try {
    const fee = await applicationFees.retrieve(feeId);
    if (fee.refunded) {
      logger.info({ tenantId, applicationFee: feeId }, 'Platform fee was already returned');
      return;
    }
    await applicationFees.createRefund(feeId, {}, { idempotencyKey: `application-fee-refund-${feeId}` });
    logger.info({ tenantId, applicationFee: feeId }, 'Platform fee returned after a full donation refund');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const message = `Platform fee ${feeId} of tenant ${tenantId} was not returned after a full donation refund: ${reason}`;
    if (isTemporaryStripeFailure(err)) {
      logger.warn({ err, tenantId, applicationFee: feeId }, 'Stripe did not return the platform fee');
      throw new OutsideServiceError(message);
    }
    throw new Error(message, { cause: err });
  }
}

/** A network failure, a rate limit or a fault at Stripe: the same request can succeed later. */
function isTemporaryStripeFailure(err: unknown): boolean {
  if (err instanceof Stripe.errors.StripeConnectionError) return true;
  if (!(err instanceof Stripe.errors.StripeError)) return false;
  const status = err.statusCode ?? 0;
  return status === RATE_LIMITED_STATUS || status >= SERVER_ERROR_STATUS;
}
