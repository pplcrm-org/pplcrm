import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The campaign whose facts the "Only enroll if" conditions of an automation read. An automation belongs
 * to the workspace, but support level, giving and door knocks belong to one campaign. NULL means that
 * no campaign was chosen, and those facts then count as unknown.
 *
 * The index serves "last volunteered", which looks up the canvassing outings of one person.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE public.workflows ADD COLUMN conditions_campaign_id bigint`.execute(db);
  await sql`
    ALTER TABLE public.workflows ADD CONSTRAINT fk_workflows_conditions_campaign
      FOREIGN KEY (conditions_campaign_id, tenant_id) REFERENCES public.campaigns(id, tenant_id)
      ON DELETE SET NULL (conditions_campaign_id)
  `.execute(db);
  await sql`CREATE INDEX idx_workflows_conditions_campaign ON public.workflows (conditions_campaign_id)`.execute(db);
  await sql`
    CREATE INDEX idx_canvass_shifts_volunteer_started
      ON public.canvass_shifts (tenant_id, volunteer_person_id, started_at)
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS public.idx_canvass_shifts_volunteer_started`.execute(db);
  await sql`ALTER TABLE public.workflows DROP COLUMN IF EXISTS conditions_campaign_id`.execute(db);
}
