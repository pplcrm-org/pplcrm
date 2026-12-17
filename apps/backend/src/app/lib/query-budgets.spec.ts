import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';

import { EmailRepo } from '../modules/emails/repositories/email.repo';
import { listHouseholdAreas } from '../modules/households/electoral-areas';
import { PersonsRepo } from '../modules/persons/repositories/persons.repo';
import { PersonsService } from '../modules/persons/services/persons.service';
import { TagsRepo } from '../modules/tags/repositories/tags.repo';
import { BaseRepository } from './base.repo';
import { countQueries, type QueryCounts } from './test-utils/query-counter';

/**
 * Resource budgets: the number of database round trips an operation makes must not grow with the
 * number of records it handles. Each test runs the same operation against a small and a large
 * tenant and compares statement counts (never wall-clock time). A regression to a per-row query
 * (N+1) shows up as the large count exceeding the small one.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const SMALL = 5;
const LARGE = 50;

const tenantIds: string[] = [];

interface Base {
  tenantId: string;
  userId: string;
  campaignId: string;
}

async function seedBase(): Promise<Base> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  tenantIds.push(tenantId);
  await db
    .insertInto('tenants')
    .values({ id: tenantId, name: `Budget Tenant ${tenantId}` })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `budget-${userId}@example.com`,
      first_name: 'Budget',
      last_name: 'Tester',
      verified: true,
      role: 'user',
      password: 'not-a-real-hash',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Office',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  return { tenantId, userId, campaignId };
}

async function seedHouseholds(base: Base, n: number): Promise<string[]> {
  const rows = await db
    .insertInto('households')
    .values(
      Array.from({ length: n }, () => ({
        tenant_id: base.tenantId,
        campaign_id: base.campaignId,
        createdby_id: base.userId,
        updatedby_id: base.userId,
      })),
    )
    .returning('id')
    .execute();
  return rows.map((r: { id: string }) => String(r.id));
}

async function seedPersons(base: Base, n: number): Promise<string[]> {
  const [householdId] = await seedHouseholds(base, 1);
  const rows = await db
    .insertInto('persons')
    .values(
      Array.from({ length: n }, (_, i) => ({
        tenant_id: base.tenantId,
        campaign_id: base.campaignId,
        household_id: householdId,
        first_name: `Person${i}`,
        createdby_id: base.userId,
        updatedby_id: base.userId,
      })),
    )
    .returning('id')
    .execute();
  return rows.map((r: { id: string }) => String(r.id));
}

/** Deletes every row of the tenants this file created, whichever tables the code under test wrote. */
afterAll(async () => {
  if (tenantIds.length === 0) return;
  const tables = await sql<{ table_name: string }>`
    select table_name from information_schema.columns
    where table_schema = 'public' and column_name = 'tenant_id'
      and table_name in (select table_name from information_schema.tables where table_type = 'BASE TABLE')`.execute(db);
  // Foreign keys decide the order; retry the tables that refused until a full pass makes no progress.
  let pending = tables.rows.map((r) => r.table_name);
  for (let pass = 0; pass < 6 && pending.length > 0; pass++) {
    const failed: string[] = [];
    for (const table of pending) {
      try {
        await sql`delete from ${sql.table(table)} where tenant_id in (${sql.join(tenantIds)})`.execute(db);
      } catch {
        failed.push(table);
      }
    }
    pending = failed;
  }
  await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
});

function expectSameBudget(small: QueryCounts, large: QueryCounts): void {
  expect(small.total).toBeGreaterThan(0);
  expect(large.total).toBe(small.total);
  expect(large.byKind).toEqual(small.byKind);
}

describe('query budgets: round trips do not grow with record count', () => {
  it('persons.attachTagToMany issues exactly one INSERT into map_peoples_tags for 5 and for 50 ids', async () => {
    const run = async (n: number): Promise<QueryCounts> => {
      const base = await seedBase();
      const ids = await seedPersons(base, n);
      const auth = { tenant_id: base.tenantId, user_id: base.userId, session_id: 's', name: 'Budget' };
      let tagged = -1;
      const counts = await countQueries(async () => {
        tagged = (await new PersonsService().attachTagToMany(ids, 'budget-tag', 'tag', auth)).tagged;
      });
      expect(tagged).toBe(n);
      return counts;
    };
    const small = await run(SMALL);
    const large = await run(LARGE);

    const mapInserts = (c: QueryCounts) =>
      c.statements.filter((s) => s.kind === 'insert' && s.table === 'map_peoples_tags').length;
    expect(mapInserts(small)).toBe(1);
    expect(mapInserts(large)).toBe(1);

    // The TOTAL does grow with the number of people: measured 2026-12-17 at 14 queries for 5 ids
    // and 104 for 50, i.e. 2 per person (the per-person tag_added workflow trigger and Zapier
    // trigger) on top of a fixed 4. At the 2,000-id bulk cap that is about 4,000 round trips in
    // one request (REVIEW11.md, finding T11-17). This ceiling does not bless that cost; it stops
    // it getting worse unnoticed. When the side effects are batched, tighten it to `toBe(0)`.
    const MAX_QUERIES_PER_PERSON = 2;
    const perPerson = (large.total - small.total) / (LARGE - SMALL);
    expect(perPerson).toBeLessThanOrEqual(MAX_QUERIES_PER_PERSON);
  });

  it('tags.getAllWithCounts uses the same number of queries for 3 tags and for 30', async () => {
    const run = async (n: number): Promise<QueryCounts> => {
      const base = await seedBase();
      await db
        .insertInto('tags')
        .values(
          Array.from({ length: n }, (_, i) => ({
            tenant_id: base.tenantId,
            name: `tag-${i}`,
            type: 'tag',
            createdby_id: base.userId,
            updatedby_id: base.userId,
          })),
        )
        .execute();
      let rows = 0;
      const counts = await countQueries(async () => {
        rows = (await new TagsRepo().getAllWithCounts({ tenant_id: base.tenantId })).rows.length;
      });
      expect(rows).toBe(n);
      return counts;
    };
    expectSameBudget(await run(3), await run(30));
  });

  it('listHouseholdAreas uses the same number of queries for 5 and for 50 households', async () => {
    const run = async (n: number): Promise<QueryCounts> => {
      const base = await seedBase();
      const households = await seedHouseholds(base, n);
      const set = await db
        .insertInto('boundary_sets')
        .values({
          tenant_id: base.tenantId,
          slug: 'budget-wards',
          label: 'Wards',
          jurisdiction: 'ca_municipal',
          role: 'seat_area',
          source: 'drawn',
          createdby_id: base.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('household_districts')
        .values(
          households.map((household_id) => ({
            tenant_id: base.tenantId,
            household_id,
            set_id: String(set.id),
            name: 'Ward 1',
            code: '1',
          })),
        )
        .execute();
      let found = 0;
      const counts = await countQueries(async () => {
        found = (await listHouseholdAreas(BaseRepository.dbInstance, base.tenantId, households)).size;
      });
      expect(found).toBe(n);
      return counts;
    };
    const small = await run(SMALL);
    const large = await run(LARGE);
    expectSameBudget(small, large);
    expect(small.total).toBe(1);
  });

  it('the inbox page query uses the same number of queries for 5 and for 50 emails', async () => {
    const run = async (n: number): Promise<QueryCounts> => {
      const base = await seedBase();
      await db
        .insertInto('emails')
        .values(
          Array.from({ length: n }, (_, i) => ({
            tenant_id: base.tenantId,
            campaign_id: base.campaignId,
            folder_id: '11',
            from_email: `sender${i}@example.com`,
            to_email: 'recipient@example.com',
            subject: `Budget ${i}`,
            preview: 'Preview',
            is_favourite: false,
            status: 'open',
            createdby_id: base.userId,
            updatedby_id: base.userId,
          })),
        )
        .execute();
      let rows = 0;
      const counts = await countQueries(async () => {
        rows = (await new EmailRepo().getByFolderWithAttachmentFlag(base.userId, base.tenantId, base.campaignId, '11'))
          .length;
      });
      expect(rows).toBe(n);
      return counts;
    };
    expectSameBudget(await run(SMALL), await run(LARGE));
  });

  it('a persons list page uses the same number of queries for 5 and for 50 persons', async () => {
    const run = async (n: number): Promise<QueryCounts> => {
      const base = await seedBase();
      await seedPersons(base, n);
      let rows = 0;
      const counts = await countQueries(async () => {
        rows = (await new PersonsRepo().getAllWithAddress({ tenant_id: base.tenantId })).rows.length;
      });
      expect(rows).toBe(n);
      return counts;
    };
    expectSameBudget(await run(SMALL), await run(LARGE));
  });
});
