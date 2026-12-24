import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Drops the text-search indexes and the generated `search_vector` columns. No query reads the
 * columns, and the application cannot use the indexes: ILIKE and `@@` are not leakproof, so under
 * row-level security Postgres never uses an index for them. Every write still had to update them.
 * The one lookup that compares with `=` instead (a volunteer who joins by phone number) reads the
 * workspace's people without an index: about 15 ms at 100,000 people.
 *
 * The pg_trgm extension stays, so provisioning a database does not change.
 */
// [index, table, column]
const TRIGRAM_INDEXES = [
  ['idx_persons_trgm_first_name', 'persons', 'first_name'],
  ['idx_persons_trgm_last_name', 'persons', 'last_name'],
  ['idx_persons_trgm_email', 'persons', 'email'],
  ['idx_persons_trgm_mobile', 'persons', 'mobile'],
  ['idx_households_trgm_city', 'households', 'city'],
  ['idx_households_trgm_street1', 'households', 'street1'],
  ['idx_households_trgm_zip', 'households', 'zip'],
  ['idx_companies_trgm_name', 'companies', 'name'],
] as const;

// [index on search_vector, table, text search configuration, [column, weight]...]
const SEARCH_VECTORS = [
  [
    'idx_persons_fts',
    'persons',
    'simple',
    [
      ['first_name', 'A'],
      ['last_name', 'A'],
      ['email', 'B'],
      ['email2', 'B'],
      ['mobile', 'B'],
      ['home_phone', 'C'],
    ],
  ],
  [
    'idx_households_fts',
    'households',
    'simple',
    [
      ['street1', 'A'],
      ['city', 'A'],
      ['address_fp_full', 'A'],
      ['zip', 'B'],
      ['state', 'B'],
      ['home_phone', 'B'],
      ['street_num', 'C'],
      ['apt', 'C'],
      ['street2', 'C'],
      ['country', 'C'],
    ],
  ],
  [
    'idx_companies_fts',
    'companies',
    'simple',
    [
      ['name', 'A'],
      ['email', 'B'],
      ['website', 'B'],
      ['phone', 'B'],
      ['industry', 'C'],
    ],
  ],
  [
    'events_search_vector_idx',
    'events',
    'english',
    [
      ['name', 'A'],
      ['location_address', 'B'],
      ['description', 'C'],
    ],
  ],
  [
    'idx_volunteer_events_fts',
    'volunteer_events',
    'simple',
    [
      ['name', 'A'],
      ['location_address', 'B'],
      ['contact_email', 'B'],
      ['description', 'C'],
    ],
  ],
] as const;

export async function up(db: Kysely<any>): Promise<void> {
  for (const [index] of TRIGRAM_INDEXES) {
    await sql`DROP INDEX IF EXISTS ${sql.table(`public.${index}`)}`.execute(db);
  }
  await sql`DROP INDEX IF EXISTS public.idx_email_bodies_text_search`.execute(db);
  // Dropping the column drops its index too.
  for (const [, table] of SEARCH_VECTORS) {
    await sql`ALTER TABLE ${sql.table(`public.${table}`)} DROP COLUMN IF EXISTS search_vector`.execute(db);
  }
}

export async function down(db: Kysely<any>): Promise<void> {
  for (const [index, table, config, columns] of SEARCH_VECTORS) {
    const vector = columns.map(
      ([column, weight]) =>
        sql`setweight(to_tsvector(${sql.lit(config)}::regconfig, coalesce(${sql.ref(column)}, '')), ${sql.lit(weight)})`,
    );
    await sql`
      ALTER TABLE ${sql.table(`public.${table}`)}
      ADD COLUMN IF NOT EXISTS search_vector tsvector GENERATED ALWAYS AS (${sql.join(vector, sql` || `)}) STORED
    `.execute(db);
    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.ref(index)} ON ${sql.table(`public.${table}`)} USING gin (search_vector)
    `.execute(db);
  }
  await sql`
    CREATE INDEX IF NOT EXISTS idx_email_bodies_text_search ON public.email_bodies
    USING gin (to_tsvector('english'::regconfig, coalesce(body_text, '')))
  `.execute(db);
  for (const [index, table, column] of TRIGRAM_INDEXES) {
    await sql`
      CREATE INDEX IF NOT EXISTS ${sql.ref(index)} ON ${sql.table(`public.${table}`)}
      USING gin (${sql.ref(column)} public.gin_trgm_ops)
    `.execute(db);
  }
}
