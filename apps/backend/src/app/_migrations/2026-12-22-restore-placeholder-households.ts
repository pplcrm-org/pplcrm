import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Give a placeholder household back to every workspace that lost it. It holds the people who have no
 * address yet, and only sign-up created it. Merging away the last person in it used to delete it,
 * which cleared `tenants.placeholder_household_id`; after that, form submissions, event sign-ups and
 * volunteer sign-ups without an address failed. The merge no longer deletes it.
 *
 * It was only ever deleted when empty, so nobody has to be moved back. The new row matches the one
 * sign-up makes. A workspace with no user at all is skipped: a household needs a creator.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    WITH missing AS (
      SELECT t.id AS tenant_id,
             COALESCE(
               t.admin_id,
               (SELECT u.id FROM public.authusers u WHERE u.tenant_id = t.id ORDER BY u.id LIMIT 1)
             ) AS user_id,
             (SELECT c.id FROM public.campaigns c
               WHERE c.tenant_id = t.id AND c.kind = 'office' ORDER BY c.id LIMIT 1) AS campaign_id
      FROM public.tenants t
      WHERE t.placeholder_household_id IS NULL
    ), created AS (
      INSERT INTO public.households (tenant_id, campaign_id, createdby_id, updatedby_id)
      SELECT tenant_id, campaign_id, user_id, user_id FROM missing WHERE user_id IS NOT NULL
      RETURNING id, tenant_id
    )
    UPDATE public.tenants t
       SET placeholder_household_id = created.id
      FROM created
     WHERE t.id = created.tenant_id
  `.execute(db);
}

/** Nothing to undo: the workspaces need the household whichever version runs. */
export async function down(): Promise<void> {
  // Intentionally empty.
}
