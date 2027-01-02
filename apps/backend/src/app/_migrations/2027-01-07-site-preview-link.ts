import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * A private link to a website that is not published: whoever has the link sees the saved page,
 * nobody else does. The link is a random word kept here; clearing it turns the link off.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.sites ADD COLUMN preview_token text`.execute(db);
  await sql`
    ALTER TABLE public.sites
      ADD CONSTRAINT chk_sites_preview_token CHECK (preview_token IS NULL OR length(preview_token) >= 32)
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.sites DROP CONSTRAINT chk_sites_preview_token`.execute(db);
  await sql`ALTER TABLE public.sites DROP COLUMN preview_token`.execute(db);
}
