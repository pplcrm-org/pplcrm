import type { Kysely, Transaction } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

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
