import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GRID_FILTER_OPERATORS } from '../../../../../../../libs/common/src';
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

  it('includes companies with no value in "does not contain"', async () => {
    const { names, count } = await list({ filterModel: { website: { op: 'notContains', value: 'law' } } });
    expect(names.sort()).toEqual(['Harbour Printing', 'Maple Bakery', 'Quiet Books']);
    expect(count).toBe(3);
  });
});

describe('Companies: the People filter', () => {
  const db: any = BaseRepository.dbInstance;
  const controller = new CompaniesController();
  let own: Seeded;
  let other: Seeded;

  async function addStaffed(seeded: Seeded, people: number): Promise<void> {
    const company_id = await addCompany(db, seeded, { name: `Has ${people}` });
    const audit = { tenant_id: seeded.tenantId, createdby_id: seeded.userId, updatedby_id: seeded.userId };
    const household = await db.insertInto('households').values(audit).returning('id').executeTakeFirstOrThrow();
    for (let i = 0; i < people; i++) {
      await db
        .insertInto('persons')
        .values({ household_id: household.id, company_id, first_name: `P${i}`, ...audit })
        .execute();
    }
  }

  /** The grid's request. Without a page window it is the request of "select all matching". */
  const list = (op: string | undefined, value: unknown, more: Record<string, unknown> = {}) =>
    controller.getAllWithCounts(own.tenantId, { filterModel: { persons_count: { op, value } }, ...more });
  const names = (rows: Record<string, unknown>[]) => rows.map((row) => String(row['name'])).sort();

  beforeEach(async () => {
    own = await seedTenant(db);
    other = await seedTenant(db);
    // 10 as well as 2: compared as text, 10 would be fewer than 2.
    for (const people of [0, 1, 2, 10]) await addStaffed(own, people);
    for (const people of [0, 1]) await addStaffed(other, people);
  });

  afterEach(async () => {
    const tenantIds = [own.tenantId, other.tenantId];
    for (const table of ['user_activity', 'persons', 'households', 'companies', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', 'in', tenantIds).execute();
    }
    await db.deleteFrom('tenants').where('id', 'in', tenantIds).execute();
  });

  it('offers exactly the operators tested here', () => {
    expect(GRID_FILTER_OPERATORS.number.map((op) => op.value)).toEqual(['equals', 'gt', 'lt', 'isEmpty']);
  });

  it.each([
    ['equals', '2', ['Has 2']],
    ['equals', '0', ['Has 0']],
    ['equals', ' 10 ', ['Has 10']],
    ['equals', 7, []],
    ['gt', '1', ['Has 10', 'Has 2']],
    ['gt', '0', ['Has 1', 'Has 10', 'Has 2']],
    ['lt', '2', ['Has 0', 'Has 1']],
    ['lt', '0', []],
    ['isEmpty', '', ['Has 0']],
  ])('gives the same companies to a page, the count and "select all matching": %s %o', async (op, value, expected) => {
    const all = await list(op, value);
    expect(names(all.rows)).toEqual(expected);
    expect(all.count).toBe(expected.length);
    const page = await list(op, value, { startRow: 0, endRow: 1 });
    expect(page.rows).toHaveLength(Math.min(1, expected.length));
    expect(page.count).toBe(expected.length);
  });

  it('combines with the search', async () => {
    expect(await list('isEmpty', '', { searchStr: 'has 1' })).toMatchObject({ rows: [], count: 0 });
  });

  it.each([
    ['equals', 'many'],
    ['gt', '-1'],
    ['lt', '2.5'],
    ['equals', '9999999999999999999999'],
    ['gt', "0' OR '1'='1"],
    ['contains', '1'],
    [undefined, '1'],
  ])('refuses %s %o instead of showing every company', async (op, value) => {
    await expect(list(op, value)).rejects.toThrow('whole number');
  });

  it('does nothing without a value', async () => {
    expect((await list('gt', ' ')).count).toBe(4);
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
