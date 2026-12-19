import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * One active enrollment per person per automation.
 *
 * `enrollPerson` checked for an active row and then inserted one, so two triggers arriving together
 * could both pass the check and the person got every email twice. Where duplicates already exist,
 * the one furthest through the steps (then the oldest) keeps running and the others are cancelled.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    UPDATE public.workflow_enrollments e
    SET status = 'cancelled', next_run_at = NULL
    FROM (
      SELECT id, row_number() OVER (
        PARTITION BY tenant_id, workflow_id, person_id ORDER BY current_step_number DESC, id
      ) AS position
      FROM public.workflow_enrollments
      WHERE status = 'active'
    ) ranked
    WHERE ranked.id = e.id AND ranked.position > 1
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX uq_workflow_enrollments_active
      ON public.workflow_enrollments (tenant_id, workflow_id, person_id) WHERE status = 'active'
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS public.uq_workflow_enrollments_active`.execute(db);
}
