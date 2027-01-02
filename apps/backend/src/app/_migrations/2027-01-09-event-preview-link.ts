import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * A private link to an event that is not published: whoever has the link sees the RSVP page, and it
 * takes no registrations. The link is a random word kept here; clearing it turns the link off.
 * (A donation page keeps its word in `web_forms.preview_token`, like every other form.)
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.events ADD COLUMN preview_token text`.execute(db);
  await sql`
    ALTER TABLE public.events
      ADD CONSTRAINT chk_events_preview_token CHECK (preview_token IS NULL OR length(preview_token) >= 32)
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.events DROP CONSTRAINT chk_events_preview_token`.execute(db);
  await sql`ALTER TABLE public.events DROP COLUMN preview_token`.execute(db);
}
