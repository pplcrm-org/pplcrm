import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { queueMatchAfterBillingChange } from '../../lib/gis/boundary-match';
import { queueSkippedHouseholds } from '../../lib/gis/geocode-queue';
import { logger } from '../../logger';

/**
 * Do for a workspace's addresses what its plan did not include before: look up the ones without a
 * position, and find the areas of the others on its boundary maps. Call it after every billing change that
 * may bring address lookups or maps. It does nothing when the workspace has neither.
 *
 * Never throws: a failure here must not undo or hide the change it follows.
 */
export async function catchUpAddresses(db: Kysely<Models>, tenantId: string): Promise<void> {
  try {
    await queueSkippedHouseholds(db, tenantId);
  } catch (err) {
    logger.error({ err }, `Failed to queue address lookups after a billing change of tenant ${tenantId}`);
  }
  try {
    await queueMatchAfterBillingChange(db, tenantId);
  } catch (err) {
    logger.error({ err }, `Failed to queue boundary matching after a billing change of tenant ${tenantId}`);
  }
}
