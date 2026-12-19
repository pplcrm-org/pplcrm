import type { RawBuilder } from 'kysely';
import { sql } from 'kysely';

import { pinnedCampaignId } from '../../../lib/tenant-context';

/**
 * Condition for tables that hang off a turf and carry no campaign of their own (turf_knocks,
 * turf_households, canvass_shifts): true when the row's turf is in the caller's campaign (§15).
 *
 * Always true for callers who are not limited to one campaign: admins and owners, volunteers on a
 * companion link, and background jobs. `turfIdColumn` is the column holding the turf id, qualified
 * when the query joins other tables.
 */
export function turfInCallersCampaign(tenant_id: string, turfIdColumn: string): RawBuilder<boolean> {
  const pin = pinnedCampaignId();
  if (pin === null) return sql<boolean>`true`;
  return sql<boolean>`${sql.ref(turfIdColumn)} IN (
    SELECT pinned_turf.id FROM turfs AS pinned_turf
    WHERE pinned_turf.tenant_id = ${tenant_id} AND pinned_turf.campaign_id = ${pin}
  )`;
}
