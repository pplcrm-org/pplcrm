import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Record on an email that it was answered, and by whom.
 *
 * - `replied_at` / `replied_by_id`: the latest reply. Written by the send route when the provider
 *   accepts a Reply / Reply all from the CRM (the sender's id), and by the mailbox sync when a reply
 *   written directly in Gmail or Outlook arrives in Sent (`replied_by_id` NULL: no CRM user is known).
 * - `forwarded_at` / `forwarded_by_id`: the latest forward sent from the CRM. A forward written in
 *   the mailbox carries no standard header naming the original, so the sync does not detect it.
 *
 * The user keys follow `persons.assigned_to`: a single-column key to `authusers` (its tenant_id may
 * be NULL, so it cannot be the target of a two-column key), ON DELETE SET NULL so removing a user
 * keeps the marker and only forgets the name.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.emails
      ADD COLUMN IF NOT EXISTS replied_at timestamp with time zone,
      ADD COLUMN IF NOT EXISTS replied_by_id bigint,
      ADD COLUMN IF NOT EXISTS forwarded_at timestamp with time zone,
      ADD COLUMN IF NOT EXISTS forwarded_by_id bigint
  `.execute(db);
  await sql`
    ALTER TABLE ONLY public.emails
      ADD CONSTRAINT fk_emails_replied_by FOREIGN KEY (replied_by_id) REFERENCES public.authusers(id) ON DELETE SET NULL
  `.execute(db);
  await sql`
    ALTER TABLE ONLY public.emails
      ADD CONSTRAINT fk_emails_forwarded_by FOREIGN KEY (forwarded_by_id) REFERENCES public.authusers(id) ON DELETE SET NULL
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.emails DROP CONSTRAINT IF EXISTS fk_emails_forwarded_by`.execute(db);
  await sql`ALTER TABLE public.emails DROP CONSTRAINT IF EXISTS fk_emails_replied_by`.execute(db);
  await sql`
    ALTER TABLE public.emails
      DROP COLUMN IF EXISTS forwarded_by_id,
      DROP COLUMN IF EXISTS forwarded_at,
      DROP COLUMN IF EXISTS replied_by_id,
      DROP COLUMN IF EXISTS replied_at
  `.execute(db);
}
