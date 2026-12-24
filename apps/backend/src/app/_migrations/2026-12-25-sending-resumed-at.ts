import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * When support last lifted a sending pause or a suspension of a workspace.
 *
 * The checks for bounces and spam complaints count what is stored about a newsletter. Without this time
 * they counted the bounces that support had already reviewed, so the next open or delivery of the same
 * newsletter paused the workspace again. Only what arrived after this time counts.
 *
 * Support sets it by hand together with clearing the pause; the statement is in the sending-guards
 * skill. NULL means never lifted: everything counts, as before.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS sending_resumed_at timestamptz`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.tenants DROP COLUMN IF EXISTS sending_resumed_at`.execute(db);
}
