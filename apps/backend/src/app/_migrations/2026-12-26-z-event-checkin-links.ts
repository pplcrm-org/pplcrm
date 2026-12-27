import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Event check-in in the volunteer companion: a door volunteer marks guests as arrived from a phone.
 *
 * - `campaign_join_codes.event_id`: a check-in link is a join code that names one event. The
 *   volunteer gate (sign-up, code, one-time approval, device session) is the one every join code has.
 *   The code is deleted with its event, so it can never turn into a general campaign link. One event
 *   has at most one active link.
 * - `companion_ops` accepts the scope 'checkin', so a check-in or walk-in that a phone sends twice
 *   is applied once. 'stall' stays in the list: the sign-up sheet migration of the same day adds it,
 *   and this file runs after that one.
 * - `event_registrations` says which volunteer checked a guest in, so a second phone at the same
 *   door can show it. The name is stored with the row, like `turf_knocks.canvasser_name`.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.campaign_join_codes ADD COLUMN IF NOT EXISTS event_id bigint`.execute(db);
  await sql`
    ALTER TABLE public.campaign_join_codes
      ADD CONSTRAINT fk_campaign_join_codes_event FOREIGN KEY (event_id, tenant_id)
        REFERENCES public.events(id, tenant_id) ON DELETE CASCADE,
      ADD CONSTRAINT chk_campaign_join_codes_event_or_turf CHECK (event_id IS NULL OR turf_id IS NULL)
  `.execute(db);
  await sql`
    CREATE INDEX idx_campaign_join_codes_event ON public.campaign_join_codes (event_id, tenant_id)
      WHERE event_id IS NOT NULL
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX uq_campaign_join_codes_active_event ON public.campaign_join_codes (tenant_id, event_id)
      WHERE event_id IS NOT NULL AND status = 'active'
  `.execute(db);

  await sql`ALTER TABLE public.companion_ops DROP CONSTRAINT chk_cops_scope`.execute(db);
  await sql`
    ALTER TABLE public.companion_ops
      ADD CONSTRAINT chk_cops_scope
        CHECK (scope = ANY (ARRAY['canvass'::text, 'deliveries'::text, 'stall'::text, 'checkin'::text]))
  `.execute(db);

  await sql`
    ALTER TABLE public.event_registrations
      ADD COLUMN IF NOT EXISTS checked_in_by_name text,
      ADD COLUMN IF NOT EXISTS checked_in_by_volunteer_id bigint
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.event_registrations
      DROP COLUMN IF EXISTS checked_in_by_name,
      DROP COLUMN IF EXISTS checked_in_by_volunteer_id
  `.execute(db);

  await sql`DELETE FROM public.companion_ops WHERE scope = 'checkin'`.execute(db);
  await sql`ALTER TABLE public.companion_ops DROP CONSTRAINT chk_cops_scope`.execute(db);
  await sql`
    ALTER TABLE public.companion_ops
      ADD CONSTRAINT chk_cops_scope CHECK (scope = ANY (ARRAY['canvass'::text, 'deliveries'::text, 'stall'::text]))
  `.execute(db);

  await sql`DELETE FROM public.campaign_join_codes WHERE event_id IS NOT NULL`.execute(db);
  await sql`DROP INDEX IF EXISTS public.uq_campaign_join_codes_active_event`.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_campaign_join_codes_event`.execute(db);
  await sql`
    ALTER TABLE public.campaign_join_codes
      DROP CONSTRAINT IF EXISTS chk_campaign_join_codes_event_or_turf,
      DROP CONSTRAINT IF EXISTS fk_campaign_join_codes_event,
      DROP COLUMN IF EXISTS event_id
  `.execute(db);
}
