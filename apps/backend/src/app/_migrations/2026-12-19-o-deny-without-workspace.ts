import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Make row-level security deny by default. The `tenant_isolation` policies allowed every row when
 * `app.tenant_id` was empty, so a connection that named no workspace could read all of them. Now it
 * sees nothing, unless it sets `app.all_tenants` to 'on' (lib/tenant-context.ts).
 *
 * Release order: the app version that sets `app.all_tenants` must already be running. An older one
 * would stop serving public pages and background jobs.
 *
 * In a manual psql session, run `SET app.all_tenants = 'on';` first to see rows.
 */
async function tablesWithPolicy(db: Kysely<any>): Promise<string[]> {
  const result = await sql<{ tablename: string }>`
    SELECT tablename FROM pg_policies
    WHERE schemaname = 'public' AND policyname = 'tenant_isolation'
    ORDER BY tablename
  `.execute(db);
  return result.rows.map((row) => row.tablename);
}

export async function up(db: Kysely<any>): Promise<void> {
  const rule = sql`(
    current_setting('app.all_tenants', true) = 'on'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint
  )`;
  for (const table of await tablesWithPolicy(db)) {
    await sql`ALTER POLICY tenant_isolation ON ${sql.table(`public.${table}`)} USING ${rule} WITH CHECK ${rule}`.execute(
      db,
    );
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  const rule = sql`(
    NULLIF(current_setting('app.tenant_id', true), '') IS NULL
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint
  )`;
  for (const table of await tablesWithPolicy(db)) {
    await sql`ALTER POLICY tenant_isolation ON ${sql.table(`public.${table}`)} USING ${rule} WITH CHECK ${rule}`.execute(
      db,
    );
  }
}
