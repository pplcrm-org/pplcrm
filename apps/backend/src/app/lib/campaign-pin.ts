import type { Kysely } from 'kysely';

import { isPrivilegedRole } from '../../../../../libs/common/src';
import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Campaigns §15 — the one campaign a user is limited to, or null when they may work in all of them.
 *
 * Admins and owners are not limited. Everyone else belongs to the campaign an admin assigned them,
 * or to the office campaign when they have none. The tRPC middleware, the REST routes and the
 * export job all ask here, so the answer cannot differ between them.
 */
export async function resolveCampaignPin(
  db: Kysely<Models>,
  input: {
    tenant_id: string;
    role: string | null | undefined;
    /** The user's stored `authusers.campaign_id`, never a value from the request. */
    campaign_id: string | null | undefined;
  },
): Promise<string | null> {
  if (isPrivilegedRole(input.role)) return null;
  if (input.campaign_id != null) return String(input.campaign_id);

  const office = await db
    .selectFrom('campaigns')
    .select('id')
    .where('tenant_id', '=', input.tenant_id)
    .where('kind', '=', 'office')
    .executeTakeFirst();
  return office ? String(office.id) : null;
}
