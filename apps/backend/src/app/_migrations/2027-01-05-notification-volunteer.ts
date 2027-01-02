import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * `notifications.companion_volunteer_id`: the volunteer that a "Volunteer waiting for approval" notice
 * is about, so the notice can be deleted for every admin when one of them approves or declines.
 *
 * NULL on every other notice, and on the requests sent before this column existed. Those stay in the
 * bell until they are pruned. Deleting the volunteer deletes the notice too.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.notifications
      ADD COLUMN companion_volunteer_id bigint,
      ADD CONSTRAINT fk_notifications_companion_volunteer
        FOREIGN KEY (companion_volunteer_id, tenant_id)
        REFERENCES public.companion_volunteers (id, tenant_id) ON DELETE CASCADE
  `.execute(db);
  await sql`
    CREATE INDEX idx_notifications_companion_volunteer
      ON public.notifications (companion_volunteer_id, tenant_id)
      WHERE companion_volunteer_id IS NOT NULL
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS public.idx_notifications_companion_volunteer`.execute(db);
  await sql`ALTER TABLE public.notifications DROP COLUMN IF EXISTS companion_volunteer_id`.execute(db);
}
