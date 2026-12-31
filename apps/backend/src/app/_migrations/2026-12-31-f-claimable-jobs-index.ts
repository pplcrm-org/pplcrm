import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The index the job worker searches for its next job (lib/jobs/job-claim.ts). It holds the workspace
 * and the due time, so the search steps over a workspace at its limit and over jobs dated in the future
 * without reading them. It replaces the index on priority and id, which held neither.
 *
 * Only waiting jobs are in it, so building it is short (70 ms for 100,000). New jobs wait meanwhile.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX idx_background_jobs_claimable ON public.background_jobs (tenant_id, priority, run_at, id)
      WHERE status = 'pending'
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_background_jobs_claim`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX idx_background_jobs_claim ON public.background_jobs (priority DESC, id)
      WHERE status = 'pending'
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_background_jobs_claimable`.execute(db);
}
