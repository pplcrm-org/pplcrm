import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * When the last duplicate check of a workspace that finished without an error was STARTED.
 *
 * The nightly check skips a workspace in which nothing changed. It compared with a time that a failed
 * check also moved forward, so a workspace whose check failed was not checked again. The start and not
 * the end is stored, because a person changed while the check runs may be missed by it.
 *
 * NULL means never checked. Every workspace starts there, so each is checked once more after the release.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.tenants ADD COLUMN duplicates_checked_at timestamptz`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.tenants DROP COLUMN IF EXISTS duplicates_checked_at`.execute(db);
}
