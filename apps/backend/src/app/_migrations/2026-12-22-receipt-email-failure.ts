import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Record on a donation document that its email could not be delivered, and why. Until now a refused
 * address left no trace on the row, so staff could not tell it from a document still waiting to go.
 * `email_failed_at` is cleared when a later attempt sends the email.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.donation_receipts
      ADD COLUMN IF NOT EXISTS email_failed_at timestamp with time zone,
      ADD COLUMN IF NOT EXISTS email_error text
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.donation_receipts
      DROP COLUMN IF EXISTS email_error,
      DROP COLUMN IF EXISTS email_failed_at
  `.execute(db);
}
