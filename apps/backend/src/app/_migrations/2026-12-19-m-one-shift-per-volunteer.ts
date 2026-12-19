import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * One shift per person per volunteer event.
 *
 * Signing up checked for an existing shift and then inserted one, so two sign-ups arriving together
 * could both pass and the person took two places. Where that already happened, one shift is kept:
 * attended before signed up, before no-show, before cancelled; then the one with hours; then the
 * oldest. It takes over the most hours and every note the others had, and each shift removed is
 * written to the activity log in full first, so nothing recorded is lost.
 *
 * Counts drop by one for every duplicate removed, which is the correction. The old index on
 * (tenant_id, event_id) is dropped because the new one starts with the same columns.
 */
export async function up(db: Kysely<any>): Promise<void> {
  // Until this transaction ends nobody can add a shift between the clean-up and the index. The
  // strongest lock, taken once: dropping an index needs it, and raising a weaker lock to it later
  // can deadlock with a request that has already read the table.
  await lockShifts(db);

  await sql`
    CREATE TEMPORARY TABLE shift_duplicates ON COMMIT DROP AS
    SELECT id, tenant_id, keep_id
    FROM (
      SELECT id, tenant_id,
        first_value(id) OVER best AS keep_id,
        count(*) OVER (PARTITION BY tenant_id, event_id, person_id) AS copies
      FROM public.volunteer_shifts
      WINDOW best AS (
        PARTITION BY tenant_id, event_id, person_id
        ORDER BY
          array_position(ARRAY['attended', 'signed_up', 'no_show', 'cancelled'], status),
          (hours_worked IS NULL),
          id
      )
    ) ranked
    WHERE copies > 1
  `.execute(db);

  await sql`
    INSERT INTO public.user_activity
      (tenant_id, user_id, activity, entity, entity_id, quantity, metadata, createdby_id, updatedby_id)
    SELECT s.tenant_id, s.updatedby_id, 'delete', 'volunteer_shifts', s.id::text, 1,
      jsonb_build_object(
        'id', s.id::text,
        'merged_into', d.keep_id::text,
        'event_id', s.event_id::text,
        'person_id', s.person_id::text,
        'status', s.status,
        'hours_worked', s.hours_worked,
        'notes', s.notes,
        'created_at', s.created_at
      ),
      s.updatedby_id, s.updatedby_id
    FROM public.volunteer_shifts s
    JOIN shift_duplicates d ON d.id = s.id AND d.tenant_id = s.tenant_id
    WHERE d.id <> d.keep_id
  `.execute(db);

  await sql`
    UPDATE public.volunteer_shifts kept
    SET hours_worked = merged.hours_worked, notes = merged.notes, updated_at = now()
    FROM (
      SELECT tenant_id, keep_id, max(hours_worked) AS hours_worked,
        string_agg(notes, E'\n\n' ORDER BY (id <> keep_id), id) AS notes
      FROM (
        SELECT DISTINCT ON (d.keep_id, d.tenant_id, btrim(s.notes))
          d.tenant_id, d.keep_id, s.id, nullif(btrim(s.notes), '') AS notes,
          max(s.hours_worked) OVER (PARTITION BY d.tenant_id, d.keep_id) AS hours_worked
        FROM shift_duplicates d
        JOIN public.volunteer_shifts s ON s.id = d.id AND s.tenant_id = d.tenant_id
        ORDER BY d.keep_id, d.tenant_id, btrim(s.notes), (s.id <> d.keep_id), s.id
      ) distinct_notes
      GROUP BY tenant_id, keep_id
    ) merged
    WHERE kept.id = merged.keep_id AND kept.tenant_id = merged.tenant_id
  `.execute(db);

  await sql`
    DELETE FROM public.volunteer_shifts s
    USING shift_duplicates d
    WHERE s.id = d.id AND s.tenant_id = d.tenant_id AND d.id <> d.keep_id
  `.execute(db);
  await sql`DROP TABLE shift_duplicates`.execute(db);

  await sql`
    CREATE UNIQUE INDEX uq_volunteer_shifts_person
      ON public.volunteer_shifts (tenant_id, event_id, person_id)
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_volunteer_shifts_event`.execute(db);
}

/** Puts the indexes back as they were. Shifts merged by `up` stay merged. */
export async function down(db: Kysely<any>): Promise<void> {
  await lockShifts(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_volunteer_shifts_event
      ON public.volunteer_shifts (tenant_id, event_id)
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.uq_volunteer_shifts_person`.execute(db);
}

async function lockShifts(db: Kysely<any>): Promise<void> {
  await sql`LOCK TABLE public.volunteer_shifts IN ACCESS EXCLUSIVE MODE`.execute(db);
}
