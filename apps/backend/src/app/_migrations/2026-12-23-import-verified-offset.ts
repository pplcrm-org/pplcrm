import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Remember how many rows of a people import have had their email addresses checked. An import that a
 * restart interrupts continues after the last saved row (`processed_row_offset`), and the rows saved
 * before the restart never got their check. With this offset the next run knows which ones to check.
 *
 * Imports that already exist start at their saved row, so their addresses are not checked and
 * counted a second time.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.data_imports ADD COLUMN IF NOT EXISTS verified_row_offset bigint DEFAULT 0 NOT NULL
  `.execute(db);
  await sql`UPDATE public.data_imports SET verified_row_offset = processed_row_offset`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.data_imports DROP COLUMN IF EXISTS verified_row_offset`.execute(db);
}
