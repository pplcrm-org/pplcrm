import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * A gift and a monthly pledge remember the donation page (`web_forms` row) that took the payment.
 * Null for gifts entered by staff and for everything recorded before this column: nothing is
 * backfilled.
 *
 * The keys compare the workspace too (see 2026-12-19-g), and clear only `web_form_id` when the page
 * is deleted.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.donations
      ADD COLUMN web_form_id uuid,
      ADD CONSTRAINT fk_donations_web_form FOREIGN KEY (web_form_id, tenant_id)
        REFERENCES public.web_forms (id, tenant_id) ON DELETE SET NULL (web_form_id)
  `.execute(db);
  await sql`
    ALTER TABLE public.donation_pledges
      ADD COLUMN web_form_id uuid,
      ADD CONSTRAINT fk_donation_pledges_web_form FOREIGN KEY (web_form_id, tenant_id)
        REFERENCES public.web_forms (id, tenant_id) ON DELETE SET NULL (web_form_id)
  `.execute(db);
  await sql`
    CREATE INDEX idx_donations_tenant_web_form ON public.donations (tenant_id, web_form_id)
      WHERE web_form_id IS NOT NULL
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  // Dropping a column drops its foreign key and index with it.
  await sql`ALTER TABLE public.donation_pledges DROP COLUMN IF EXISTS web_form_id`.execute(db);
  await sql`ALTER TABLE public.donations DROP COLUMN IF EXISTS web_form_id`.execute(db);
}
