import { sql, type Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

/**
 * Subscribes every person of a workspace in its first campaign, which is made when there is none, so that
 * they count towards the plan. Delete `campaigns` after `persons` in the clean-up.
 */
export async function subscribeEveryone(db: Kysely<Models>, tenantId: string, userId: string): Promise<void> {
  await sql`
    INSERT INTO campaigns (tenant_id, admin_id, createdby_id, updatedby_id, name)
    SELECT ${tenantId}::bigint, ${userId}::bigint, ${userId}::bigint, ${userId}::bigint, 'Office'
    WHERE NOT EXISTS (SELECT 1 FROM campaigns WHERE tenant_id = ${tenantId}::bigint)`.execute(db);
  await sql`
    INSERT INTO campaign_subscriptions (tenant_id, campaign_id, person_id, createdby_id, updatedby_id, email, status)
    SELECT p.tenant_id, (SELECT min(id) FROM campaigns WHERE tenant_id = p.tenant_id), p.id,
           ${userId}::bigint, ${userId}::bigint, p.email, 'subscribed'
    FROM persons p WHERE p.tenant_id = ${tenantId}::bigint AND p.email IS NOT NULL
    ON CONFLICT (tenant_id, campaign_id, person_id) DO NOTHING`.execute(db);
}
