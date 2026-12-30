import { Client } from 'pg';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';

import { env } from '../../env';
import { MIGRATION_LOCK_TIMEOUT_MS, prepareMigrationConnection } from '../migrations/run-migrations';
import { BaseRepository } from './base.repo';

const db = BaseRepository.dbInstance;

/** Covered, and kept on purpose: see 2026-12-19-i-drop-covered-indexes.ts. */
const KEPT_ON_PURPOSE = ['idx_cpf_tenant_campaign'];

/** Dropped by 2026-12-22-z-drop-covered-indexes.ts, as [table, column]: a longer index took over. */
const NOW_COVERED: [string, string][] = [
  ['boundary_features', 'set_id'],
  ['canvass_location_pings', 'shift_id'],
  ['delivery_requests', 'household_id'],
  ['donations', 'person_id'],
  ['email_read_states', 'email_id'],
  ['email_trash', 'email_id'],
  ['person_newsletter_engagements', 'newsletter_id'],
  ['teams', 'team_captain_id'],
  ['turf_assignments', 'turf_id'],
  ['turf_households', 'household_id'],
  ['turf_households', 'turf_id'],
  ['turf_knocks', 'household_id'],
  ['volunteer_shifts', 'person_id'],
  ['workflow_runs', 'workflow_id'],
  ['workflow_steps', 'workflow_id'],
];

describe('indexes', () => {
  it('no index repeats the first columns of a longer one', async () => {
    const { rows } = await sql<{ covered: string }>`
      with ix as (
        select i.indexrelid, i.indrelid, i.indisunique, c.relname, c.relam, i.indnkeyatts as n,
               coalesce(pg_get_expr(i.indpred, i.indrelid), '') as condition,
               string_to_array(i.indkey::text, ' ') as cols,
               string_to_array(i.indoption::text, ' ') as options,
               string_to_array(i.indclass::text, ' ') as classes
        from pg_index i join pg_class c on c.oid = i.indexrelid
        where c.relnamespace = 'public'::regnamespace and i.indexprs is null
      )
      select distinct a.relname::text as covered
      from ix a join ix b on a.indrelid = b.indrelid and a.indexrelid <> b.indexrelid
      where not a.indisunique and a.relam = b.relam and a.condition = b.condition and a.n <= b.n
        and a.cols = b.cols[1:cardinality(a.cols)]
        and a.options = b.options[1:a.n] and a.classes = b.classes[1:a.n]`.execute(db);
    expect(rows.map((r) => r.covered)).toEqual(KEPT_ON_PURPOSE);
  });

  it('the columns that lost their own index still have one that starts with the workspace', async () => {
    const { rows } = await sql<{ tbl: string; col: string }>`
      select distinct i.indrelid::regclass::text as tbl, second.attname::text as col
      from pg_index i
      join pg_attribute first on first.attrelid = i.indrelid and first.attnum = i.indkey[0]
      join pg_attribute second on second.attrelid = i.indrelid and second.attnum = i.indkey[1]
      where i.indpred is null and i.indisvalid and first.attname = 'tenant_id'`.execute(db);
    const covered = new Set(rows.map((r) => `${r.tbl}.${r.col}`));
    expect(NOW_COVERED.filter(([table, column]) => !covered.has(`${table}.${column}`))).toEqual([]);
  });

  it('none is on an expression that row-level security keeps the application from searching by', async () => {
    // `->`, `->>`, lower() and upper() are not leakproof, and neither are the operators of GIN and GiST
    // indexes used for text search. A unique index still does its work, so only the others count.
    const { rows } = await sql<{ name: string }>`
      select c.relname::text as name
      from pg_index i
      join pg_class c on c.oid = i.indexrelid
      join pg_class t on t.oid = i.indrelid
      join pg_am am on am.oid = c.relam
      where c.relnamespace = 'public'::regnamespace and t.relrowsecurity and not i.indisunique
        and (am.amname in ('gin', 'gist') or pg_get_expr(i.indexprs, i.indrelid) ~ '->|lower\\(|upper\\(')`.execute(db);
    expect(rows).toEqual([]);
  });
});

describe('migration connections', () => {
  it('see every workspace, and give up waiting for a lock', async () => {
    const client = new Client({ ...env.db });
    await client.connect();
    try {
      await prepareMigrationConnection({
        executeQuery: (query) => client.query(query.sql, [...query.parameters]),
      } as never);
      const { rows } = await client.query(
        `select current_setting('app.all_tenants') as scope, current_setting('lock_timeout') as lock_limit`,
      );
      expect(rows).toEqual([{ scope: 'on', lock_limit: `${MIGRATION_LOCK_TIMEOUT_MS / 1000}s` }]);
    } finally {
      await client.end();
    }
  });
});
