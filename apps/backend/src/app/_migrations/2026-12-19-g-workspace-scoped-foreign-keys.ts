import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Foreign keys between workspace tables also compare the workspace.
 *
 * A key on the id alone lets a row in one workspace point at a row in another; row-level security
 * does not stop that, because foreign key checks bypass it. Each key below is replaced, under the
 * same name and with the same delete behaviour, by one on (id, tenant_id).
 *
 * Left as they are: keys to `tenants`, keys to `authusers` (its tenant_id may be NULL, so it cannot
 * be the target), and the two keys whose own row may have a NULL tenant_id (`authusers.campaign_id`,
 * `profiles.avatar_file_id`), where a two-column key would check nothing.
 *
 * A key that existing rows break is left NOT VALID with a warning, so old data cannot stop a deploy:
 * new and changed rows are still held to it. The down migration restores the single-column keys.
 */

/** Parents that had no unique (id, tenant_id) for a two-column key to point at. */
const PARENTS_WITHOUT_UNIQUE = [
  'canvass_shifts',
  'delivery_requests',
  'delivery_routes',
  'emails',
  'files',
  'newsletters',
  'workflows',
] as const;

type DeleteAction = 'CASCADE' | 'SET NULL' | 'NO ACTION';

/** [table, constraint, column, parent table, on delete] */
const FOREIGN_KEYS: readonly (readonly [string, string, string, string, DeleteAction])[] = [
  ['boundary_features', 'fk_boundary_features_set', 'set_id', 'boundary_sets', 'CASCADE'],
  ['boundary_sets', 'fk_boundary_sets_file', 'file_id', 'files', 'SET NULL'],
  ['campaign_areas', 'campaign_areas_campaign_id_fkey', 'campaign_id', 'campaigns', 'CASCADE'],
  ['campaign_areas', 'campaign_areas_set_id_fkey', 'set_id', 'boundary_sets', 'SET NULL'],
  ['campaign_join_codes', 'fk_campaign_join_codes_campaign', 'campaign_id', 'campaigns', 'SET NULL'],
  ['campaign_join_codes', 'fk_campaign_join_codes_turf', 'turf_id', 'turfs', 'SET NULL'],
  ['campaign_person_facts', 'fk_cpf_campaign', 'campaign_id', 'campaigns', 'CASCADE'],
  ['campaign_person_facts', 'fk_cpf_person', 'person_id', 'persons', 'CASCADE'],
  ['campaign_subscriptions', 'fk_csub_campaign', 'campaign_id', 'campaigns', 'CASCADE'],
  ['campaign_subscriptions', 'fk_csub_person', 'person_id', 'persons', 'CASCADE'],
  ['canvass_location_pings', 'canvass_location_pings_shift_id_fkey', 'shift_id', 'canvass_shifts', 'CASCADE'],
  ['canvass_shifts', 'canvass_shifts_campaign_id_fkey', 'campaign_id', 'campaigns', 'SET NULL'],
  ['canvass_shifts', 'canvass_shifts_turf_id_fkey', 'turf_id', 'turfs', 'CASCADE'],
  ['canvass_shifts', 'canvass_shifts_volunteer_person_id_fkey', 'volunteer_person_id', 'persons', 'CASCADE'],
  [
    'companion_approval_tokens',
    'fk_companion_approval_tokens_volunteer',
    'volunteer_id',
    'companion_volunteers',
    'CASCADE',
  ],
  [
    'companion_organizer_tokens',
    'fk_companion_organizer_tokens_join_code',
    'join_code_id',
    'campaign_join_codes',
    'CASCADE',
  ],
  ['data_imports', 'fk_data_imports_tag', 'tag_id', 'tags', 'SET NULL'],
  ['delivery_requests', 'fk_delivery_requests_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['delivery_requests', 'fk_delivery_requests_household', 'household_id', 'households', 'CASCADE'],
  ['delivery_requests', 'fk_delivery_requests_person', 'person_id', 'persons', 'SET NULL'],
  ['delivery_requests', 'fk_delivery_requests_turf', 'turf_id', 'turfs', 'SET NULL'],
  ['delivery_requests', 'fk_delivery_requests_web_form', 'web_form_id', 'web_forms', 'SET NULL'],
  ['delivery_route_stops', 'fk_delivery_route_stops_request', 'request_id', 'delivery_requests', 'CASCADE'],
  ['delivery_route_stops', 'fk_delivery_route_stops_route', 'route_id', 'delivery_routes', 'CASCADE'],
  ['delivery_routes', 'fk_delivery_routes_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['delivery_routes', 'fk_delivery_routes_volunteer', 'volunteer_person_id', 'persons', 'SET NULL'],
  ['donation_periods', 'fk_donation_periods_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['donation_pledges', 'fk_donation_pledges_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['donation_pledges', 'fk_donation_pledges_person', 'person_id', 'persons', 'SET NULL'],
  ['donation_receipt_items', 'fk_donation_receipt_items_donation', 'donation_id', 'donations', 'NO ACTION'],
  ['donation_receipt_items', 'fk_donation_receipt_items_receipt', 'receipt_id', 'donation_receipts', 'CASCADE'],
  ['donation_receipts', 'fk_donation_receipts_campaign', 'campaign_id', 'campaigns', 'SET NULL'],
  ['donation_receipts', 'fk_donation_receipts_file', 'file_id', 'files', 'SET NULL'],
  ['donation_receipts', 'fk_donation_receipts_person', 'person_id', 'persons', 'SET NULL'],
  ['donation_receipts', 'fk_donation_receipts_replaces', 'replaces_receipt_id', 'donation_receipts', 'NO ACTION'],
  ['donations', 'fk_donations_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['donations', 'fk_donations_person', 'person_id', 'persons', 'SET NULL'],
  ['donations', 'fk_donations_pledge', 'pledge_id', 'donation_pledges', 'SET NULL'],
  ['email_attachments', 'fk_email_attachments_email', 'email_id', 'emails', 'CASCADE'],
  ['email_attachments', 'fk_email_attachments_file', 'file_id', 'files', 'SET NULL'],
  ['email_bodies', 'fk_email_bodies_email', 'email_id', 'emails', 'CASCADE'],
  ['email_comments', 'email_comments_email_id_fkey', 'email_id', 'emails', 'CASCADE'],
  ['email_drafts', 'fk_email_drafts_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['email_headers', 'fk_email_headers_email', 'email_id', 'emails', 'CASCADE'],
  ['email_read_states', 'fk_email_read_states_email', 'email_id', 'emails', 'CASCADE'],
  ['email_recipients', 'fk_email_recipients_email', 'email_id', 'emails', 'CASCADE'],
  ['email_trash', 'email_trash_email_id_fkey', 'email_id', 'emails', 'CASCADE'],
  ['emails', 'fk_emails_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['event_registrations', 'fk_event_registrations_ticket_type', 'ticket_type_id', 'event_ticket_types', 'SET NULL'],
  ['events', 'fk_events_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['google_oauth_tokens', 'fk_google_oauth_tokens_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['household_districts', 'fk_household_districts_household', 'household_id', 'households', 'CASCADE'],
  ['household_districts', 'fk_household_districts_set', 'set_id', 'boundary_sets', 'CASCADE'],
  ['households', 'fk_campaign_id', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['lists', 'fk_lists_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['map_campaigns_users', 'fk_campaign_id', 'campaign_id', 'campaigns', 'CASCADE'],
  ['map_households_tags', 'map_households_tags_household_id_fkey', 'household_id', 'households', 'CASCADE'],
  ['map_households_tags', 'map_households_tags_tag_id_fkey', 'tag_id', 'tags', 'CASCADE'],
  ['map_lists_households', 'map_lists_households_household_id_fkey', 'household_id', 'households', 'CASCADE'],
  ['map_lists_households', 'map_lists_households_list_id_fkey', 'list_id', 'lists', 'CASCADE'],
  ['map_lists_persons', 'map_lists_persons_list_id_fkey', 'list_id', 'lists', 'CASCADE'],
  ['map_lists_persons', 'map_lists_persons_person_id_fkey', 'person_id', 'persons', 'CASCADE'],
  ['map_newsletters_lists', 'fk_map_newsletters_lists_list', 'list_id', 'lists', 'CASCADE'],
  ['map_newsletters_lists', 'fk_map_newsletters_lists_newsletter', 'newsletter_id', 'newsletters', 'CASCADE'],
  ['map_peoples_tags', 'map_peoples_tags_person_id_fkey', 'person_id', 'persons', 'CASCADE'],
  ['map_peoples_tags', 'map_peoples_tags_tag_id_fkey', 'tag_id', 'tags', 'CASCADE'],
  ['map_teams_lists', 'map_teams_lists_list_id_fkey', 'list_id', 'lists', 'CASCADE'],
  ['map_teams_lists', 'map_teams_lists_team_id_fkey', 'team_id', 'teams', 'CASCADE'],
  ['map_teams_persons', 'map_teams_persons_person_id_fkey', 'person_id', 'persons', 'CASCADE'],
  ['map_teams_persons', 'map_teams_persons_team_id_fkey', 'team_id', 'teams', 'CASCADE'],
  ['map_web_forms_lists', 'fk_map_web_forms_lists_form', 'web_form_id', 'web_forms', 'CASCADE'],
  ['map_web_forms_lists', 'fk_map_web_forms_lists_list', 'list_id', 'lists', 'CASCADE'],
  ['ms_oauth_tokens', 'fk_ms_oauth_tokens_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['newsletter_events', 'fk_newsletter_events_newsletter_id', 'newsletter_id', 'newsletters', 'CASCADE'],
  ['newsletters', 'fk_newsletters_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['newsletters', 'newsletters_resend_of_id_fkey', 'resend_of_id', 'newsletters', 'SET NULL'],
  ['person_newsletter_engagements', 'fk_pne_newsletter', 'newsletter_id', 'newsletters', 'CASCADE'],
  ['persons', 'fk_campaign_id', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['persons', 'fk_household_id', 'household_id', 'households', 'NO ACTION'],
  ['persons', 'fk_persons_company', 'company_id', 'companies', 'SET NULL'],
  ['potential_duplicates', 'fk_potential_duplicates_person', 'person_id', 'persons', 'CASCADE'],
  ['potential_duplicates', 'potential_duplicates_company_id_fkey', 'company_id', 'companies', 'CASCADE'],
  ['potential_duplicates', 'potential_duplicates_household_id_fkey', 'household_id', 'households', 'CASCADE'],
  ['receipt_statement_runs', 'fk_receipt_statement_runs_cursor_person', 'cursor_person_id', 'persons', 'SET NULL'],
  ['task_attachments', 'task_attachments_task_id_fkey', 'task_id', 'tasks', 'CASCADE'],
  ['task_comments', 'task_comments_task_id_fkey', 'task_id', 'tasks', 'CASCADE'],
  ['task_subtasks', 'task_subtasks_task_id_fkey', 'task_id', 'tasks', 'CASCADE'],
  ['tasks', 'fk_tasks_person_id', 'person_id', 'persons', 'SET NULL'],
  ['tasks', 'fk_tasks_team_id', 'team_id', 'teams', 'SET NULL'],
  ['teams', 'fk_teams_team_captain', 'team_captain_id', 'persons', 'SET NULL'],
  ['turf_assignments', 'fk_turf_assignments_team', 'team_id', 'teams', 'SET NULL'],
  ['turf_assignments', 'fk_turf_assignments_turf', 'turf_id', 'turfs', 'CASCADE'],
  ['turf_households', 'fk_turf_households_household', 'household_id', 'households', 'CASCADE'],
  ['turf_households', 'fk_turf_households_turf', 'turf_id', 'turfs', 'CASCADE'],
  ['turf_knocks', 'fk_turf_knocks_person', 'person_id', 'persons', 'SET NULL'],
  ['turf_knocks', 'fk_turf_knocks_turf', 'turf_id', 'turfs', 'CASCADE'],
  ['turf_segment_claims', 'fk_turf_segment_claims_assignment', 'assignment_id', 'turf_assignments', 'CASCADE'],
  ['turf_segment_claims', 'fk_turf_segment_claims_turf', 'turf_id', 'turfs', 'CASCADE'],
  ['turf_segment_claims', 'fk_turf_segment_claims_volunteer', 'volunteer_person_id', 'persons', 'SET NULL'],
  ['turfs', 'fk_turfs_boundary_set', 'boundary_set_id', 'boundary_sets', 'SET NULL'],
  ['turfs', 'fk_turfs_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['turfs', 'fk_turfs_list', 'list_id', 'lists', 'SET NULL'],
  ['volunteer_shifts', 'fk_shifts_event', 'event_id', 'volunteer_events', 'CASCADE'],
  ['volunteer_shifts', 'fk_shifts_person', 'person_id', 'persons', 'CASCADE'],
  ['web_forms', 'fk_web_forms_campaign', 'campaign_id', 'campaigns', 'NO ACTION'],
  ['workflow_enrollments', 'fk_workflow_enrollments_person', 'person_id', 'persons', 'CASCADE'],
  ['workflow_enrollments', 'fk_workflow_enrollments_workflow', 'workflow_id', 'workflows', 'CASCADE'],
  ['workflow_runs', 'fk_workflow_runs_workflow_id', 'workflow_id', 'workflows', 'CASCADE'],
  ['workflow_steps', 'fk_workflow_steps_workflow', 'workflow_id', 'workflows', 'CASCADE'],
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const parent of PARENTS_WITHOUT_UNIQUE) {
    await sql`
      ALTER TABLE ${sql.table(parent)} ADD CONSTRAINT ${sql.ref(`uq_${parent}_id_tenant`)} UNIQUE (id, tenant_id)
    `.execute(db);
  }
  for (const [table, name, column, parent, action] of FOREIGN_KEYS) {
    // SET NULL must name its column: without it Postgres would also clear tenant_id, which is NOT NULL.
    const onDelete = action === 'SET NULL' ? sql`SET NULL (${sql.ref(column)})` : sql.raw(action);
    await sql`
      ALTER TABLE ${sql.table(table)}
        DROP CONSTRAINT ${sql.ref(name)},
        ADD CONSTRAINT ${sql.ref(name)} FOREIGN KEY (${sql.ref(column)}, tenant_id)
          REFERENCES ${sql.table(parent)} (id, tenant_id) ON DELETE ${onDelete} NOT VALID
    `.execute(db);
    await sql`
      DO $$ BEGIN
        ALTER TABLE ${sql.table(table)} VALIDATE CONSTRAINT ${sql.ref(name)};
      EXCEPTION WHEN foreign_key_violation THEN
        RAISE WARNING 'Foreign key % on % left NOT VALID: existing rows break it', ${sql.lit(name)}, ${sql.lit(table)};
      END $$
    `.execute(db);
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  for (const [table, name, column, parent, action] of FOREIGN_KEYS) {
    await sql`
      ALTER TABLE ${sql.table(table)}
        DROP CONSTRAINT ${sql.ref(name)},
        ADD CONSTRAINT ${sql.ref(name)} FOREIGN KEY (${sql.ref(column)})
          REFERENCES ${sql.table(parent)} (id) ON DELETE ${sql.raw(action)}
    `.execute(db);
  }
  for (const parent of PARENTS_WITHOUT_UNIQUE) {
    await sql`ALTER TABLE ${sql.table(parent)} DROP CONSTRAINT ${sql.ref(`uq_${parent}_id_tenant`)}`.execute(db);
  }
}
