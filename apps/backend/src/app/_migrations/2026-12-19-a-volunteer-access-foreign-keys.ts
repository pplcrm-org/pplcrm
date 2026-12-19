import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Volunteer access ends when the person behind it is deleted.
 *
 * `companion_volunteers.person_id`, `companion_sessions.volunteer_id` and
 * `turf_assignments.volunteer_person_id` had no foreign key, so a code path that deleted people
 * without also revoking their access left an approved volunteer and a working phone session behind.
 * The volunteer row, its sessions and (through the existing key) its approval tokens now go with
 * the person. An assignment stays as turf history with no volunteer on it, which `requireSession`
 * refuses.
 *
 * Rows that already name a deleted person are cleaned up first: they grant access to nobody.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    DELETE FROM public.companion_volunteers v
    WHERE NOT EXISTS (SELECT 1 FROM public.persons p WHERE p.id = v.person_id AND p.tenant_id = v.tenant_id)
  `.execute(db);
  await sql`
    DELETE FROM public.companion_sessions s
    WHERE NOT EXISTS (
      SELECT 1 FROM public.companion_volunteers v WHERE v.id = s.volunteer_id AND v.tenant_id = s.tenant_id
    )
  `.execute(db);
  await sql`
    UPDATE public.turf_assignments a
    SET status = 'revoked', volunteer_person_id = NULL
    WHERE a.volunteer_person_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.persons p WHERE p.id = a.volunteer_person_id AND p.tenant_id = a.tenant_id)
  `.execute(db);

  await sql`
    ALTER TABLE public.companion_volunteers ADD CONSTRAINT fk_companion_volunteers_person
      FOREIGN KEY (person_id, tenant_id) REFERENCES public.persons(id, tenant_id) ON DELETE CASCADE
  `.execute(db);
  await sql`
    ALTER TABLE public.companion_sessions ADD CONSTRAINT fk_companion_sessions_volunteer
      FOREIGN KEY (volunteer_id, tenant_id) REFERENCES public.companion_volunteers(id, tenant_id) ON DELETE CASCADE
  `.execute(db);
  await sql`
    ALTER TABLE public.turf_assignments ADD CONSTRAINT fk_turf_assignments_volunteer
      FOREIGN KEY (volunteer_person_id, tenant_id) REFERENCES public.persons(id, tenant_id)
      ON DELETE SET NULL (volunteer_person_id)
  `.execute(db);
  // Deleting a person looks their assignments up by this column.
  await sql`
    CREATE INDEX idx_turf_assignments_volunteer ON public.turf_assignments (volunteer_person_id, tenant_id)
      WHERE volunteer_person_id IS NOT NULL
  `.execute(db);
}

/** The rows `up` removed named people who no longer existed; they are not restored. */
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS public.idx_turf_assignments_volunteer`.execute(db);
  await sql`ALTER TABLE public.turf_assignments DROP CONSTRAINT IF EXISTS fk_turf_assignments_volunteer`.execute(db);
  await sql`ALTER TABLE public.companion_sessions DROP CONSTRAINT IF EXISTS fk_companion_sessions_volunteer`.execute(
    db,
  );
  await sql`ALTER TABLE public.companion_volunteers DROP CONSTRAINT IF EXISTS fk_companion_volunteers_person`.execute(
    db,
  );
}
