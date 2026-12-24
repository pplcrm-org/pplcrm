import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * One step per position in an automation.
 *
 * Two saves of the same automation that ran at once could each delete the old steps and insert their
 * own, which left two complete sets of steps. The worker then took either step of a number.
 *
 * Where that already happened, the last save is kept. All steps of one save are inserted together and
 * share `created_at`, so the last save is every step with the same `created_at` as the newest row. If
 * those steps are not a complete list 1, 2, 3 ... the newest step of each number is kept instead. Each
 * step removed is written to the activity log in full first, so the text of an email is not lost.
 *
 * People in the automation point at a step by number. A number that still exists stays as it is. A
 * number that is gone moves to the kept step with the same content, if there is one. Otherwise it stays
 * and the worker ends that person's run, as it does for any step that is gone; nobody is sent a step
 * they did not reach.
 *
 * A save deletes the steps and inserts the new ones in one transaction, so the index does not stop it.
 * The old index had the same columns and is dropped.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // Until this transaction ends nobody can add a step between the clean-up and the index.
  await lockSteps(db);

  await sql`
    CREATE TEMPORARY TABLE steps_to_remove ON COMMIT DROP AS
    WITH doubled AS (
      SELECT DISTINCT tenant_id, workflow_id
      FROM public.workflow_steps
      GROUP BY tenant_id, workflow_id, step_number
      HAVING count(*) > 1
    ),
    ranked AS (
      SELECT s.id, s.tenant_id, s.workflow_id, s.step_number,
        s.created_at = first_value(s.created_at) OVER (PARTITION BY s.tenant_id, s.workflow_id ORDER BY s.id DESC)
          AS in_last_save,
        row_number() OVER (PARTITION BY s.tenant_id, s.workflow_id, s.step_number ORDER BY s.id DESC) = 1
          AS newest_of_number
      FROM public.workflow_steps s
      JOIN doubled d ON d.tenant_id = s.tenant_id AND d.workflow_id = s.workflow_id
    ),
    last_save AS (
      SELECT tenant_id, workflow_id,
        count(*) = max(step_number) AND count(DISTINCT step_number) = count(*) AND min(step_number) = 1 AS complete
      FROM ranked
      WHERE in_last_save
      GROUP BY tenant_id, workflow_id
    )
    SELECT r.id, r.tenant_id, r.workflow_id, r.step_number
    FROM ranked r
    JOIN last_save l ON l.tenant_id = r.tenant_id AND l.workflow_id = r.workflow_id
    WHERE NOT (CASE WHEN l.complete THEN r.in_last_save ELSE r.newest_of_number END)
  `.execute(db);

  await sql`
    INSERT INTO public.user_activity
      (tenant_id, user_id, activity, entity, entity_id, quantity, metadata, createdby_id, updatedby_id)
    SELECT s.tenant_id, w.updatedby_id, 'delete', 'workflow_steps', s.id::text, 1,
      jsonb_build_object(
        'id', s.id::text,
        'workflow_id', s.workflow_id::text,
        'step_number', s.step_number,
        'kind', s.kind,
        'config', s.config,
        'delay_days', s.delay_days,
        'delay_unit', s.delay_unit,
        'subject', s.subject,
        'preview_text', s.preview_text,
        'html_content', s.html_content,
        'plain_text_content', s.plain_text_content,
        'created_at', s.created_at
      ),
      w.updatedby_id, w.updatedby_id
    FROM public.workflow_steps s
    JOIN steps_to_remove r ON r.id = s.id AND r.tenant_id = s.tenant_id
    JOIN public.workflows w ON w.id = s.workflow_id AND w.tenant_id = s.tenant_id
  `.execute(db);

  await sql`
    UPDATE public.workflow_enrollments e
    SET current_step_number = moved.new_number
    FROM (
      SELECT r.tenant_id, r.workflow_id, r.step_number, min(kept.step_number) AS new_number
      FROM steps_to_remove r
      JOIN public.workflow_steps gone ON gone.id = r.id AND gone.tenant_id = r.tenant_id
      JOIN public.workflow_steps kept ON kept.tenant_id = r.tenant_id AND kept.workflow_id = r.workflow_id
        AND (kept.kind, kept.delay_days, kept.delay_unit) = (gone.kind, gone.delay_days, gone.delay_unit)
        AND kept.config IS NOT DISTINCT FROM gone.config
        AND kept.subject IS NOT DISTINCT FROM gone.subject
        AND kept.preview_text IS NOT DISTINCT FROM gone.preview_text
        AND kept.html_content IS NOT DISTINCT FROM gone.html_content
        AND kept.plain_text_content IS NOT DISTINCT FROM gone.plain_text_content
      WHERE NOT EXISTS (SELECT 1 FROM steps_to_remove k WHERE k.id = kept.id)
      GROUP BY r.tenant_id, r.workflow_id, r.step_number
    ) moved
    WHERE e.tenant_id = moved.tenant_id AND e.workflow_id = moved.workflow_id
      AND e.current_step_number = moved.step_number AND e.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM public.workflow_steps s
        WHERE s.tenant_id = e.tenant_id AND s.workflow_id = e.workflow_id AND s.step_number = e.current_step_number
          AND NOT EXISTS (SELECT 1 FROM steps_to_remove k WHERE k.id = s.id)
      )
  `.execute(db);

  await sql`
    DELETE FROM public.workflow_steps s
    USING steps_to_remove r
    WHERE s.id = r.id AND s.tenant_id = r.tenant_id
  `.execute(db);
  await sql`DROP TABLE steps_to_remove`.execute(db);

  await sql`
    CREATE UNIQUE INDEX uq_workflow_steps_number
      ON public.workflow_steps (tenant_id, workflow_id, step_number)
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_workflow_steps_tenant_workflow`.execute(db);
}

/** Puts the indexes back as they were. Steps removed by `up` stay in the activity log only. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await lockSteps(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_workflow_steps_tenant_workflow
      ON public.workflow_steps (tenant_id, workflow_id, step_number)
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.uq_workflow_steps_number`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function lockSteps(db: Kysely<any>): Promise<void> {
  await sql`LOCK TABLE public.workflow_steps IN ACCESS EXCLUSIVE MODE`.execute(db);
}
