import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * How much of each gift a bank took back through a chargeback the workspace lost.
 *
 * An object of Stripe dispute id to cents, for example `{"dp_1": 3000}`. The total is part of
 * `refunded_amount`, because the donor has that money again. It is stored apart for two reasons:
 *
 * - Stripe reports refunds as a running total per charge, and that total leaves out chargebacks. A later
 *   refund is added to this amount.
 * - The same loss can be reported twice. The dispute id shows that it was already subtracted. The stored
 *   Stripe events cannot show it, because they are deleted after 90 days.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.donations
      ADD COLUMN lost_disputes jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD CONSTRAINT chk_donations_lost_disputes CHECK (jsonb_typeof(lost_disputes) = 'object')
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.donations DROP COLUMN IF EXISTS lost_disputes`.execute(db);
}
