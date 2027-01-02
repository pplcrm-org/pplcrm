import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * A household placed approximately (Statistics Canada) near a border may really be in the next riding or
 * ward. The matcher marks such an answer, so that the household's page can say so.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.household_districts ADD COLUMN unconfirmed boolean NOT NULL DEFAULT false`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.household_districts DROP COLUMN IF EXISTS unconfirmed`.execute(db);
}
