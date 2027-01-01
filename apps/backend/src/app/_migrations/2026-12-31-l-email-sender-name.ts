import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The name the sender gave themselves in the From header ("Jane Smith <js@example.com>"). The inbox
 * list shows it, and its search finds it, when the sender is not in People. Emails stored before this
 * column keep NULL: the name was not saved with them.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.emails ADD COLUMN IF NOT EXISTS from_name text`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.emails DROP COLUMN IF EXISTS from_name`.execute(db);
}
