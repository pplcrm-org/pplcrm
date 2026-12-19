import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Store how much of each gift was refunded, and the amount kept.
 *
 * `refunded_amount` holds Stripe's cumulative `amount_refunded` while a gift is partly refunded. A
 * fully refunded gift is still marked by its status alone, so rows reversed before this migration
 * need no backfill: `kept_amount` is worked out by the database and is 0 for them.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE donations ADD COLUMN refunded_amount integer NOT NULL DEFAULT 0`.execute(db);
  await sql`
    ALTER TABLE donations ADD CONSTRAINT chk_donations_refunded_amount
      CHECK (refunded_amount >= 0 AND refunded_amount <= amount)
  `.execute(db);
  await sql`
    ALTER TABLE donations ADD COLUMN kept_amount integer NOT NULL
      GENERATED ALWAYS AS (CASE WHEN status = 'refunded' THEN 0 ELSE amount - refunded_amount END) STORED
  `.execute(db);

  // The last card-update session a donor completed, so that its notice is emailed once.
  await sql`ALTER TABLE donation_pledges ADD COLUMN last_card_session_id text`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE donation_pledges DROP COLUMN IF EXISTS last_card_session_id`.execute(db);
  await sql`ALTER TABLE donations DROP COLUMN IF EXISTS kept_amount`.execute(db);
  await sql`ALTER TABLE donations DROP COLUMN IF EXISTS refunded_amount`.execute(db);
}
