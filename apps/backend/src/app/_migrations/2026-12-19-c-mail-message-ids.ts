import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Give synced mail two indexed identity columns.
 *
 * - `emails.provider_message_id` takes over from `emails.preview`, which held the provider's message
 *   id under a misleading name and with no index. `preview` stays for now, because the previous
 *   release still writes it while a deploy rolls out; nothing in this release writes it.
 *   The index is not unique on purpose: one message per key is enforced by the ingester's advisory
 *   lock, and copies made before that lock existed must not stop this migration.
 * - `email_headers.internet_message_id` is generated from the first line of `raw_headers`, replacing
 *   a search inside the raw text that no index could serve. The sender chooses this value and it can
 *   be too long for a btree entry, so the index is a hash index.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.emails ADD COLUMN provider_message_id text`.execute(db);
  // The trigger would mark every message as just updated.
  await sql`ALTER TABLE public.emails DISABLE TRIGGER trg_emails_updated_at`.execute(db);
  await sql`UPDATE public.emails SET provider_message_id = preview WHERE preview IS NOT NULL`.execute(db);
  await sql`ALTER TABLE public.emails ENABLE TRIGGER trg_emails_updated_at`.execute(db);
  await sql`
    CREATE INDEX idx_emails_provider_message_id
      ON public.emails (tenant_id, campaign_id, provider_message_id) WHERE provider_message_id IS NOT NULL
  `.execute(db);

  await sql`
    ALTER TABLE public.email_headers ADD COLUMN internet_message_id text
      GENERATED ALWAYS AS (NULLIF(substring(raw_headers from '^Message-ID: ([^\r\n]*)'), '')) STORED
  `.execute(db);
  await sql`
    CREATE INDEX idx_email_headers_internet_message_id ON public.email_headers USING hash (internet_message_id)
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.email_headers DROP COLUMN IF EXISTS internet_message_id`.execute(db);
  await sql`UPDATE public.emails SET preview = provider_message_id WHERE provider_message_id IS NOT NULL`.execute(db);
  await sql`ALTER TABLE public.emails DROP COLUMN IF EXISTS provider_message_id`.execute(db);
}
