import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Drops 14 indexes whose columns are the first columns, in the same order, of a longer index on the
 * same table. The longer index serves the same lookups, so the short one only adds work to writes.
 *
 * Production usage was read on 2026-12-19 before choosing these. `idx_cpf_tenant_campaign` on
 * campaign_person_facts is covered too, and is kept on purpose: it is in constant use (75,488 scans).
 */
// [index, table, columns, longer index that covers it]
const COVERED_INDEXES = [
  ['event_registrations_event_idx', 'event_registrations', ['tenant_id', 'event_id'], 'event_registrations_unique'],
  ['pc_from_idx', 'person_connections', ['tenant_id', 'from_person_id'], 'pc_unique_edge'],
  ['idx_donations_tenant_campaign', 'donations', ['tenant_id', 'campaign_id'], 'idx_donations_tenant_campaign_created'],
  ['idx_emails_tenant_campaign', 'emails', ['tenant_id', 'campaign_id'], 'idx_emails_inbox_sort'],
  ['idx_emails_tenant_folder', 'emails', ['tenant_id', 'folder_id'], 'idx_emails_tenant_folder_status'],
  [
    'idx_dismissed_duplicate_groups_tenant',
    'dismissed_duplicate_groups',
    ['tenant_id'],
    'dismissed_duplicate_groups_pkey',
  ],
  ['idx_turfs_tenant', 'turfs', ['tenant_id'], 'idx_turfs_tenant_campaign'],
  ['idx_lists_tenant_campaign', 'lists', ['tenant_id', 'campaign_id'], 'uq_lists_tenant_campaign_name'],
  ['web_forms_tenant_index', 'web_forms', ['tenant_id'], 'idx_web_forms_tenant_campaign'],
  ['newsletters_tenant_idx', 'newsletters', ['tenant_id'], 'idx_newsletters_tenant_campaign'],
  ['idx_turf_households_turf', 'turf_households', ['tenant_id', 'turf_id'], 'turf_households_pk'],
  ['idx_files_tenant', 'files', ['tenant_id'], 'files_entity_idx'],
  [
    'idx_user_activity_tenant_entity',
    'user_activity',
    ['tenant_id', 'entity', 'entity_id'],
    'idx_user_activity_record_created',
  ],
  ['idx_esup_tenant_email', 'email_suppressions', ['tenant_id', 'email'], 'uq_esup_email_reason'],
] as const;

export async function up(db: Kysely<any>): Promise<void> {
  for (const [index] of COVERED_INDEXES) {
    await sql`DROP INDEX IF EXISTS ${sql.table(`public.${index}`)}`.execute(db);
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  for (const [index, table, columns] of COVERED_INDEXES) {
    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.ref(index)} ON ${sql.table(`public.${table}`)} (${sql.join(columns.map((c) => sql.ref(c)))})
    `.execute(db);
  }
}
