import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * - Restrict six status columns to the values the application uses, as their sibling tables already do.
 * - Maintain `updated_at` by trigger on the 18 tables that had the column but not the trigger.
 * - Index newsletter consent by lowercase address, which is how an unsubscribe event now looks it up.
 *   It replaces the exact-case index, whose only query was that lookup.
 *
 * A check that existing rows do not satisfy is left NOT VALID with a warning, so old data cannot stop
 * a deploy: new and changed rows are still held to it.
 */
const STATUS_CHECKS = [
  ['donations', 'status', 'chk_donations_status', ['pending', 'succeeded', 'refunded', 'disputed']],
  [
    'newsletters',
    'status',
    'chk_newsletters_status',
    ['draft', 'pending', 'scheduled', 'queuing', 'sending', 'paused', 'sent', 'archived'],
  ],
  ['turfs', 'status', 'chk_turfs_status', ['draft', 'active', 'retired']],
  ['turf_assignments', 'status', 'chk_turf_assignments_status', ['active', 'revoked']],
  ['sessions', 'status', 'chk_sessions_status', ['active', 'rotated']],
  [
    'turf_knocks',
    'outcome',
    'chk_turf_knocks_outcome',
    [
      'conversation',
      'no_answer',
      'not_home',
      'moved',
      'refused',
      'inaccessible',
      'deceased',
      'data_error',
      'delivered',
      'undeliverable',
      'cleared',
    ],
  ],
] as const;

const TABLES_MISSING_TRIGGER = [
  'boundary_features',
  'boundary_sets',
  'campaign_join_codes',
  'campaign_person_facts',
  'campaign_subscriptions',
  'companion_sessions',
  'companion_volunteers',
  'delivery_requests',
  'delivery_route_stops',
  'delivery_routes',
  'donation_receipts',
  'map_newsletters_lists',
  'map_web_forms_lists',
  'receipt_statement_runs',
  'turf_assignments',
  'turf_households',
  'turf_knocks',
  'turfs',
] as const;

export async function up(db: Kysely<any>): Promise<void> {
  for (const [table, column, name, values] of STATUS_CHECKS) {
    const allowed = sql.join(values.map((value) => sql.lit(value)));
    await sql`
      ALTER TABLE ${sql.table(table)} ADD CONSTRAINT ${sql.ref(name)}
        CHECK (${sql.ref(column)} IN (${allowed})) NOT VALID
    `.execute(db);
    await sql`
      DO $$ BEGIN
        ALTER TABLE ${sql.table(table)} VALIDATE CONSTRAINT ${sql.ref(name)};
      EXCEPTION WHEN check_violation THEN
        RAISE WARNING 'Constraint % left NOT VALID: existing rows break it', ${sql.lit(name)};
      END $$
    `.execute(db);
  }

  for (const table of TABLES_MISSING_TRIGGER) {
    await sql`
      CREATE TRIGGER ${sql.ref(`trg_${table}_updated_at`)} BEFORE UPDATE ON ${sql.table(table)}
        FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()
    `.execute(db);
  }

  await sql`
    CREATE INDEX idx_csub_tenant_campaign_lower_email
      ON public.campaign_subscriptions (tenant_id, campaign_id, lower(email))
  `.execute(db);
  await sql`DROP INDEX public.idx_campaign_subscriptions_email`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE INDEX idx_campaign_subscriptions_email
      ON public.campaign_subscriptions (tenant_id, campaign_id, email)
  `.execute(db);
  await sql`DROP INDEX IF EXISTS public.idx_csub_tenant_campaign_lower_email`.execute(db);
  for (const table of TABLES_MISSING_TRIGGER) {
    await sql`DROP TRIGGER IF EXISTS ${sql.ref(`trg_${table}_updated_at`)} ON ${sql.table(table)}`.execute(db);
  }
  for (const [table, , name] of STATUS_CHECKS) {
    await sql`ALTER TABLE ${sql.table(table)} DROP CONSTRAINT IF EXISTS ${sql.ref(name)}`.execute(db);
  }
}
