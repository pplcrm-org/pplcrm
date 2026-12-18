import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { useTestTransaction } from '../../../lib/test-utils/db-test-isolation';
import { CompaniesController } from '../controller';
import { CompaniesRepo } from './companies.repo';

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface Seeded {
  tenantId: string;
  userId: string;
}

/** A tenant with one user, written through `db` (a test transaction or the shared connection). */
async function seedTenant(db: any): Promise<Seeded> {
  const tenantId = rand();
  const userId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Companies search' }).execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `companies-${userId}@example.com`,
      password: 'x',
      first_name: 'Test',
      last_name: 'User',
      verified: true,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  return { tenantId, userId };
}

async function addCompany(
  db: any,
  { tenantId, userId }: Seeded,
  row: { name: string; website?: string; description?: string; industry?: string },
): Promise<string> {
  const inserted = await db
    .insertInto('companies')
    .values({ ...row, tenant_id: tenantId, createdby_id: userId, updatedby_id: userId })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(inserted.id);
}

describe('CompaniesRepo.getAllWithCounts', () => {
  const ctx = useTestTransaction();
  const repo = new CompaniesRepo();
  let own: Seeded;

  const list = async (options: Record<string, unknown>) => {
    const { rows, count } = await repo.getAllWithCounts({ tenant_id: own.tenantId, options }, ctx.trx);
    return { names: rows.map((row) => String(row['name'])), count, rows };
  };

  beforeEach(async () => {
    own = await seedTenant(ctx.trx);
    const other = await seedTenant(ctx.trx);
    await addCompany(ctx.trx, own, { name: 'Maple Bakery', website: 'https://bread.example' });
    await addCompany(ctx.trx, own, { name: 'Harbour Printing', description: 'Signs and MAPLE furniture' });
    await addCompany(ctx.trx, own, { name: 'Northern Law', website: 'https://maplelaw.example', industry: 'Legal' });
    await addCompany(ctx.trx, own, { name: 'Quiet Books' });
    await addCompany(ctx.trx, other, { name: 'Maple Elsewhere' });
  });

  it.each([
    ['the name', 'bakery', ['Maple Bakery']],
    ['the website', 'maplelaw', ['Northern Law']],
    ['the description', 'furniture', ['Harbour Printing']],
    ['any case and surrounding spaces', '  QUIET ', ['Quiet Books']],
    ['a * wildcard', 'nor*law', ['Northern Law']],
  ])('searches by %s', async (_label, searchStr, expected) => {
    expect(await list({ searchStr })).toMatchObject({ names: expected, count: 1 });
  });

  it('returns nothing, and a count of 0, when no company matches', async () => {
    expect(await list({ searchStr: 'no such company' })).toMatchObject({ names: [], count: 0 });
  });

  it('never returns a matching company of another workspace', async () => {
    const { names, count } = await list({ searchStr: 'maple' });
    expect(names.sort()).toEqual(['Harbour Printing', 'Maple Bakery', 'Northern Law']);
    expect(count).toBe(3);
  });

  it('returns every company for an empty search', async () => {
    expect(await list({ searchStr: '  ' })).toMatchObject({ count: 4 });
  });

  it('pages and sorts the matches, and counts all of them on every page', async () => {
    const search = { searchStr: 'maple', sortModel: [{ colId: 'name', sort: 'desc' }] };
    expect(await list({ ...search, startRow: 0, endRow: 2 })).toMatchObject({
      names: ['Northern Law', 'Maple Bakery'],
      count: 3,
    });
    expect(await list({ ...search, startRow: 2, endRow: 4 })).toMatchObject({ names: ['Harbour Printing'], count: 3 });
  });

  it('sorts the matches by number of people, and pages through equal numbers without repeating a company', async () => {
    const staffed = await ctx.trx
      .selectFrom('companies')
      .select('id')
      .where('tenant_id', '=', own.tenantId)
      .where('name', '=', 'Northern Law')
      .executeTakeFirstOrThrow();
    const household = await ctx.trx
      .insertInto('households')
      .values({ tenant_id: own.tenantId, createdby_id: own.userId, updatedby_id: own.userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    await ctx.trx
      .insertInto('persons')
      .values({
        tenant_id: own.tenantId,
        household_id: household.id,
        company_id: staffed.id,
        first_name: 'Ada',
        createdby_id: own.userId,
        updatedby_id: own.userId,
      })
      .execute();

    const sort = { searchStr: 'maple', sortModel: [{ colId: 'persons_count', sort: 'desc' }] };
    const pages = [];
    for (const startRow of [0, 1, 2]) pages.push(await list({ ...sort, startRow, endRow: startRow + 1 }));
    expect(pages.map((page) => page.names[0])).toEqual(['Northern Law', 'Maple Bakery', 'Harbour Printing']);
    expect(Number(pages[0]?.rows[0]?.['persons_count'])).toBe(1);
  });

  it.each([
    ['name', { value: 'bakery' }, ['Maple Bakery']],
    ['website', { op: 'contains', value: 'LAW' }, ['Northern Law']],
    ['description', { op: 'isNotEmpty', value: '' }, ['Harbour Printing']],
  ])('applies a column filter on %s', async (column, filter, expected) => {
    expect(await list({ filterModel: { [column]: filter } })).toMatchObject({ names: expected, count: 1 });
  });
});

describe('Companies: search, select all matching, delete', () => {
  const db: any = BaseRepository.dbInstance;
  const controller = new CompaniesController();
  let own: Seeded;

  beforeEach(async () => {
    own = await seedTenant(db);
  });

  afterEach(async () => {
    for (const table of ['user_activity', 'companies', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', own.tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', own.tenantId).execute();
  });

  it('selects and deletes only the companies the search matched', async () => {
    const matching = [
      await addCompany(db, own, { name: 'Old Import One' }),
      await addCompany(db, own, { name: 'Old Import Two' }),
    ];
    const kept = await addCompany(db, own, { name: 'Real Partner' });

    // Exactly what FetchController.selectAllMatching sends for Companies: the grid's options
    // without a page window. Its ids become the selection and then the deleteMany input.
    const { rows, count } = await controller.getAllWithCounts(own.tenantId, {
      searchStr: 'old import',
      tags: [],
      issues: [],
      filterModel: {},
      includeArchived: false,
      sortModel: [],
    });
    const ids = rows.map((row) => String(row['id']));
    expect(ids.sort()).toEqual(matching.sort());
    expect(count).toBe(ids.length);

    await controller.deleteMany(own.tenantId, ids);
    const left = await db.selectFrom('companies').select('id').where('tenant_id', '=', own.tenantId).execute();
    expect(left.map((row: { id: unknown }) => String(row.id))).toEqual([kept]);
  });
});
