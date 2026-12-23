import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * When a gift was entered into pplCRM. `created_at` holds the date the gift was received, so staff who
 * enter last week's cheque today store last week there. An automation that stops for a person who gave
 * after joining it needs the time of entry, and had no column for it.
 *
 * New rows get the time of the insert without any code. For gifts that already exist the time of entry
 * was never stored, so they take `created_at`. That is what the automations compared until now, so no
 * running automation stops or continues because of this migration. A received date in the future is
 * cut to the time of the migration.
 *
 * The values are written by a change of column type and not by an UPDATE. An UPDATE would mark every
 * gift as just updated, and would stop the release at a gift that breaks `chk_donations_status`, which
 * 2026-12-19-d leaves NOT VALID when old gifts do not satisfy it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.donations ADD COLUMN recorded_at timestamptz`.execute(db);
  await sql`
    ALTER TABLE public.donations
      ALTER COLUMN recorded_at TYPE timestamptz USING LEAST(created_at, now()),
      ALTER COLUMN recorded_at SET DEFAULT now(),
      ALTER COLUMN recorded_at SET NOT NULL
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.donations DROP COLUMN IF EXISTS recorded_at`.execute(db);
}
