import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Drops 16 indexes whose work another index on the same table does, so they only slowed down writes.
 *
 * Fifteen are on one column (`person_id`) beside a longer index that starts with the workspace
 * (`tenant_id, person_id`). They served foreign keys on that column alone; since
 * 2026-12-19-g-workspace-scoped-foreign-keys those keys include tenant_id and use the longer index.
 *
 * Chosen by measurement on Postgres 16: every query the backend tests send was planned with and
 * without each index at 100,000 people, and none of these made a query more expensive. The other
 * indexes of this kind stay on purpose. Queries that join on the column without tenant_id need them:
 * without idx_persons_household_ri some household queries cost 60 times as much.
 */
// [index, table, columns, index that covers it, condition of a partial index]
const COVERED_INDEXES = [
  ['idx_boundary_features_set_ri', 'boundary_features', ['set_id'], 'idx_boundary_features_set'],
  ['idx_canvass_pings_shift_ri', 'canvass_location_pings', ['shift_id'], 'ix_canvass_pings_shift'],
  [
    'idx_delivery_requests_household_ri',
    'delivery_requests',
    ['household_id'],
    'idx_delivery_requests_tenant_household',
  ],
  ['idx_donations_person_ri', 'donations', ['person_id'], 'idx_donations_person'],
  ['idx_email_read_states_email_ri', 'email_read_states', ['email_id'], 'idx_email_read_states_email'],
  ['idx_email_trash_email_ri', 'email_trash', ['email_id'], 'idx_email_trash_tenant_email_unique'],
  ['idx_pne_newsletter', 'person_newsletter_engagements', ['newsletter_id'], 'person_newsletter_engagements_pkey'],
  ['idx_teams_team_captain_ri', 'teams', ['team_captain_id'], 'idx_teams_tenant_captain'],
  ['idx_turf_assignments_turf_ri', 'turf_assignments', ['turf_id'], 'idx_turf_assignments_turf'],
  ['idx_turf_households_household_ri', 'turf_households', ['household_id'], 'idx_turf_households_household'],
  ['idx_turf_households_turf_ri', 'turf_households', ['turf_id'], 'turf_households_pk'],
  ['idx_turf_knocks_household_ri', 'turf_knocks', ['household_id'], 'idx_turf_knocks_household'],
  ['idx_volunteer_shifts_person_ri', 'volunteer_shifts', ['person_id'], 'idx_volunteer_shifts_person'],
  ['idx_workflow_runs_workflow_ri', 'workflow_runs', ['workflow_id'], 'idx_workflow_runs_tenant_workflow_created'],
  ['idx_workflow_steps_workflow_ri', 'workflow_steps', ['workflow_id'], 'idx_workflow_steps_tenant_workflow'],
  [
    'idx_turf_segment_claims_live_turf',
    'turf_segment_claims',
    ['tenant_id', 'turf_id'],
    'idx_turf_segment_claims_live_assignment',
    'released_at IS NULL',
  ],
] as const;

export async function up(db: Kysely<any>): Promise<void> {
  for (const [index] of COVERED_INDEXES) {
    await sql`DROP INDEX IF EXISTS ${sql.table(`public.${index}`)}`.execute(db);
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  for (const [index, table, columns, , condition] of COVERED_INDEXES) {
    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.ref(index)} ON ${sql.table(`public.${table}`)} (${sql.join(columns.map((c) => sql.ref(c)))})
      ${condition ? sql`WHERE ${sql.raw(condition)}` : sql``}
    `.execute(db);
  }
}
