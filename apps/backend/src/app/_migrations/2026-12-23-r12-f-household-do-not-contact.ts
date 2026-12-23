import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * "Do not contact" for a whole household. A volunteer can tick it on the survey of a household instead
 * of a resident, and that answer marked nobody.
 *
 * - `do_not_contact`: no door visits and no deliveries until staff clear it. The residents carry their
 *   own mark (`persons.do_not_contact`), which stops letters, email and calls.
 * - `do_not_contact_at`, `do_not_contact_by`: when it was asked for, and the name of the volunteer or
 *   staff member who recorded it. A name and not a link, like `turf_knocks.canvasser_name`.
 *
 * The shared placeholder household holds everybody without an address and must never be marked. That is
 * up to the code that writes the mark: only `tenants.placeholder_household_id` says which one it is.
 * `households.is_placeholder` is never set, so a CHECK on it would protect nothing.
 *
 * Answers given before this migration are applied: a household is marked when, on any turf, the last
 * answer for the household that nobody took back has the tick. Every resident who was in the workspace
 * at that time is marked too. These are the doors a volunteer's phone already shows as "do not contact".
 *
 * Deleting a person empties `turf_knocks.person_id`, and that person's own answer then looks like one for
 * the household. The activity log has an entry for the person from the same transaction, so with the same
 * time and turf. Such an answer is left out: the others who live there did not ask for anything. The log
 * goes back 90 days; an older answer of a deleted person cannot be recognised and counts for the household.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.households
      ADD COLUMN do_not_contact boolean NOT NULL DEFAULT false,
      ADD COLUMN do_not_contact_at timestamptz,
      ADD COLUMN do_not_contact_by text,
      ADD CONSTRAINT chk_households_do_not_contact_details
        CHECK (do_not_contact OR (do_not_contact_at IS NULL AND do_not_contact_by IS NULL))
  `.execute(db);

  await sql`
    CREATE TEMPORARY TABLE household_refusals ON COMMIT DROP AS
    WITH last_answer AS (
      SELECT DISTINCT ON (k.tenant_id, k.turf_id, k.household_id)
        k.tenant_id, k.household_id, k.knocked_at, k.canvasser_name, k.updatedby_id, k.set_dnc
      FROM public.turf_knocks k
      WHERE k.person_id IS NULL AND k.household_id IS NOT NULL AND k.outcome = 'conversation'
        -- Not taken back: the same rule as knockNotUndone in lib/undone-knock.ts.
        AND NOT EXISTS (
          SELECT 1 FROM public.turf_knocks undone
          WHERE undone.tenant_id = k.tenant_id AND undone.turf_id = k.turf_id
            AND undone.household_id = k.household_id AND undone.outcome = 'cleared'
            AND (undone.knocked_at, undone.id) > (k.knocked_at, k.id)
        )
        -- Not the answer of one resident who was deleted later.
        AND NOT EXISTS (
          SELECT 1 FROM public.user_activity a
          WHERE a.tenant_id = k.tenant_id AND a.created_at = k.created_at AND a.entity = 'person'
            AND a.metadata->>'turf_id' = k.turf_id::text
        )
      ORDER BY k.tenant_id, k.turf_id, k.household_id, k.knocked_at DESC, k.id DESC
    )
    SELECT DISTINCT ON (l.tenant_id, l.household_id)
      l.tenant_id, l.household_id, l.knocked_at, l.canvasser_name, l.updatedby_id
    FROM last_answer l
    JOIN public.tenants t ON t.id = l.tenant_id
    WHERE l.set_dnc AND t.placeholder_household_id IS DISTINCT FROM l.household_id
    ORDER BY l.tenant_id, l.household_id, l.knocked_at DESC
  `.execute(db);
  await sql`
    UPDATE public.households h
    SET do_not_contact = true, do_not_contact_at = r.knocked_at, do_not_contact_by = r.canvasser_name,
      updatedby_id = r.updatedby_id
    FROM household_refusals r
    WHERE h.id = r.household_id AND h.tenant_id = r.tenant_id
  `.execute(db);
  // No channels means all of them.
  await sql`
    UPDATE public.persons p
    SET do_not_contact = true, do_not_contact_channels = NULL, updatedby_id = r.updatedby_id
    FROM household_refusals r
    WHERE p.household_id = r.household_id AND p.tenant_id = r.tenant_id AND p.created_at <= r.knocked_at
      AND (NOT p.do_not_contact OR p.do_not_contact_channels IS NOT NULL)
  `.execute(db);
  await sql`DROP TABLE household_refusals`.execute(db);
}

/** Residents marked by `up` stay marked: their own column existed before. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.households
      DROP COLUMN IF EXISTS do_not_contact,
      DROP COLUMN IF EXISTS do_not_contact_at,
      DROP COLUMN IF EXISTS do_not_contact_by
  `.execute(db);
}
