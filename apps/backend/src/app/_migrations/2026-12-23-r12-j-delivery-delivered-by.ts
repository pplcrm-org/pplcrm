import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Who handed over a delivery, and when.
 *
 * A volunteer who takes back "delivered" may only undo their own delivery, not one that staff or another
 * volunteer recorded at the same house. Only `updated_at` existed, which every later change moves, and
 * `updatedby_id`, which for a volunteer holds the user who made the link.
 *
 * - `delivered_at`: when it was handed over, by the clock of the phone for a result sent later.
 * - `delivered_by_person_id`: the volunteer. NULL on a delivered request means staff recorded it, or
 *   that it was delivered before this migration. It becomes NULL when the person is deleted.
 *
 * Requests already delivered take `updated_at`, the only time stored.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.delivery_requests
      ADD COLUMN delivered_at timestamptz,
      ADD COLUMN delivered_by_person_id bigint,
      ADD CONSTRAINT fk_delivery_requests_delivered_by FOREIGN KEY (delivered_by_person_id, tenant_id)
        REFERENCES public.persons(id, tenant_id) ON DELETE SET NULL (delivered_by_person_id)
  `.execute(db);
  await sql`
    CREATE INDEX idx_delivery_requests_delivered_by
      ON public.delivery_requests (delivered_by_person_id) WHERE delivered_by_person_id IS NOT NULL
  `.execute(db);
  // The trigger would mark every delivered request as just updated.
  await sql`ALTER TABLE public.delivery_requests DISABLE TRIGGER trg_delivery_requests_updated_at`.execute(db);
  await sql`UPDATE public.delivery_requests SET delivered_at = updated_at WHERE status = 'delivered'`.execute(db);
  await sql`ALTER TABLE public.delivery_requests ENABLE TRIGGER trg_delivery_requests_updated_at`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.delivery_requests
      DROP COLUMN IF EXISTS delivered_at,
      DROP COLUMN IF EXISTS delivered_by_person_id
  `.execute(db);
}
