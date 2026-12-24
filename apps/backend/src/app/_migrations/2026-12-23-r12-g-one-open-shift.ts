import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * One open canvassing shift per volunteer.
 *
 * Two requests from one phone could both find no open shift and both start one. The person then counted
 * twice in the field and their time was split.
 *
 * Where that already happened, the shift with the latest activity stays open. The others are closed at
 * their own last activity with the reason `timeout`, exactly as the app closes a shift it finds stale.
 * Nothing is deleted.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // Until this transaction ends nobody can open a shift between the clean-up and the index.
  await lockShifts(db);

  await sql`
    UPDATE public.canvass_shifts s
    SET ended_at = s.last_activity_at, end_reason = 'timeout'
    FROM (
      SELECT id, tenant_id,
        row_number() OVER (
          PARTITION BY tenant_id, volunteer_person_id ORDER BY last_activity_at DESC, started_at DESC, id DESC
        ) AS place
      FROM public.canvass_shifts
      WHERE ended_at IS NULL
    ) open_shift
    WHERE s.id = open_shift.id AND s.tenant_id = open_shift.tenant_id AND open_shift.place > 1
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX uq_canvass_shifts_open_volunteer
      ON public.canvass_shifts (tenant_id, volunteer_person_id) WHERE ended_at IS NULL
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.ix_canvass_shifts_open_volunteer`.execute(db);
}

/** Puts the indexes back as they were. Shifts closed by `up` stay closed. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await lockShifts(db);
  await sql`
    CREATE INDEX IF NOT EXISTS ix_canvass_shifts_open_volunteer
      ON public.canvass_shifts (tenant_id, volunteer_person_id) WHERE ended_at IS NULL
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.uq_canvass_shifts_open_volunteer`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function lockShifts(db: Kysely<any>): Promise<void> {
  await sql`LOCK TABLE public.canvass_shifts IN ACCESS EXCLUSIVE MODE`.execute(db);
}
