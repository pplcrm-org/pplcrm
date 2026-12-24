import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The event that put a person into an automation, so that the same event cannot do it twice.
 *
 * A background job can run a second time after it did its work. For a person whose first run of the
 * automation had already ended, the second run of the job started the automation again and sent the
 * emails again. `uq_workflow_enrollments_active` only stops a second run while the first is active.
 *
 * `trigger_key` names one event and one person, for example `job:<background job id>:<person id>`. The
 * same key cannot be stored twice for one automation. A later event has another key and may enrol the
 * person again. NULL means that no event is recorded (enrolled by hand, or before this migration), and
 * such rows do not limit anything.
 *
 * The person is inside the key and not a column of the index, because a merge of two people changes
 * `person_id` and must not fail on it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.workflow_enrollments ADD COLUMN trigger_key text`.execute(db);
  await sql`
    CREATE UNIQUE INDEX uq_workflow_enrollments_trigger_key
      ON public.workflow_enrollments (tenant_id, workflow_id, trigger_key) WHERE trigger_key IS NOT NULL
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.workflow_enrollments DROP COLUMN IF EXISTS trigger_key`.execute(db);
}
