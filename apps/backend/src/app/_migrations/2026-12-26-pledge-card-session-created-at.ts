import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * When the payment provider created the card page that a monthly gift confirmed last.
 *
 * The return address of a card page stays valid, so a donor can open an old one again after a later
 * card change. With this time the confirmation can tell that the page is older than the last one
 * confirmed, and leave the card alone. Null for a gift whose card was never changed here.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE donation_pledges ADD COLUMN IF NOT EXISTS last_card_session_created_at timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE donation_pledges DROP COLUMN IF EXISTS last_card_session_created_at`.execute(db);
}
