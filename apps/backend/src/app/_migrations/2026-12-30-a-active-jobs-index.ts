import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Replaces the index on the type of a waiting or running job by one on its workspace.
 *
 * The application could not search by the old one: `->>` is not leakproof, so under row-level security
 * Postgres read every active job to find those of one type (the same reason as in
 * 2026-12-24-drop-unused-search-indexes). The recurring jobs, which have no workspace, look for their
 * own next run after every run. With the new index such a lookup reads only the jobs without a
 * workspace, and a lookup for one workspace reads only its active jobs.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX idx_background_jobs_active_tenant ON public.background_jobs (tenant_id)
      WHERE status = ANY (ARRAY['pending'::text, 'processing'::text])
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_background_jobs_active_type`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX idx_background_jobs_active_type ON public.background_jobs ((payload ->> 'type'))
      WHERE status = ANY (ARRAY['pending'::text, 'processing'::text])
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_background_jobs_active_tenant`.execute(db);
}
