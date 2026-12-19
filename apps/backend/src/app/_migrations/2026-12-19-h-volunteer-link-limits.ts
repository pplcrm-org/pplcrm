import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * A volunteer link's limit counts the people who verified through it, not the requests it received.
 *
 * `verified_count` is the new counter. `use_count` stays as the request counter. `max_uses` is now
 * always set, between 1 and 500. Existing links keep their limit, with 500 for unlimited ones and for
 * anything above 500. A limit below the number of people who already verified is raised to that number,
 * so no link is over its limit unless more than 500 people used it.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.campaign_join_codes ADD COLUMN verified_count integer NOT NULL DEFAULT 0`.execute(db);
  await sql`
    ALTER TABLE public.campaign_join_codes
      ADD CONSTRAINT chk_cjc_verified_count CHECK (verified_count >= 0)
  `.execute(db);
  await sql`ALTER TABLE public.campaign_join_codes DROP CONSTRAINT chk_cjc_max_uses`.execute(db);

  // The backfill is not an edit by anyone, so `updated_at` stays as it was.
  await sql`ALTER TABLE public.campaign_join_codes DISABLE TRIGGER USER`.execute(db);
  await sql`
    UPDATE public.campaign_join_codes c
    SET verified_count = v.verified
    FROM (
      SELECT tenant_id, join_code_id, count(*)::integer AS verified
      FROM public.companion_volunteers
      WHERE join_code_id IS NOT NULL AND verified_at IS NOT NULL
      GROUP BY tenant_id, join_code_id
    ) v
    WHERE v.join_code_id = c.id AND v.tenant_id = c.tenant_id
  `.execute(db);
  await sql`
    UPDATE public.campaign_join_codes
    SET max_uses = LEAST(GREATEST(COALESCE(max_uses, 500), verified_count), 500)
  `.execute(db);
  await sql`ALTER TABLE public.campaign_join_codes ENABLE TRIGGER USER`.execute(db);

  await sql`
    ALTER TABLE public.campaign_join_codes
      ALTER COLUMN max_uses SET DEFAULT 200,
      ALTER COLUMN max_uses SET NOT NULL,
      ADD CONSTRAINT chk_cjc_max_uses CHECK (max_uses BETWEEN 1 AND 500)
  `.execute(db);
}

/** Links that were unlimited, or above 500, keep the limit `up` gave them. */
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.campaign_join_codes
      DROP CONSTRAINT IF EXISTS chk_cjc_max_uses,
      DROP CONSTRAINT IF EXISTS chk_cjc_verified_count,
      ALTER COLUMN max_uses DROP NOT NULL,
      ALTER COLUMN max_uses DROP DEFAULT,
      DROP COLUMN IF EXISTS verified_count
  `.execute(db);
  await sql`
    ALTER TABLE public.campaign_join_codes
      ADD CONSTRAINT chk_cjc_max_uses CHECK (max_uses IS NULL OR max_uses > 0)
  `.execute(db);
}
