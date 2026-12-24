import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { PersonsRepo } from './repositories/persons.repo';

/**
 * Two tag or issue filters of the People and Households pages used together, and the sort on the
 * "In your seat" column. The page, its count, "Select all" and an export must agree on the rows.
 */

const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

type Options = Record<string, unknown>;

describe('People and Households pages: filters used together', () => {
  const [tenantId, userId, campaignId] = [rand(), rand(), rand()];
  const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  const personIds: string[] = [];
  const householdIds: string[] = [];

  const add = async (table: string, values: Record<string, unknown>): Promise<string> => {
    const row = await db.insertInto(table).values(values).returning('id').executeTakeFirstOrThrow();
    return String(row.id);
  };

  beforeAll(async () => {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Filters together' }).execute();
    await add('authusers', {
      id: userId,
      email: `filters-${userId}@example.com`,
      password: 'x',
      first_name: 'Filter',
      last_name: 'Tester',
      verified: true,
      ...audit,
    });
    await add('campaigns', { id: campaignId, admin_id: userId, name: 'election', kind: 'election', ...audit });
    const setId = await add('boundary_sets', {
      tenant_id: tenantId,
      slug: 'ridings',
      label: 'ridings',
      jurisdiction: 'ca_municipal',
      role: 'seat_area',
      source: 'drawn',
      createdby_id: userId,
    });
    await db
      .insertInto('campaign_areas')
      .values({ tenant_id: tenantId, campaign_id: campaignId, name: 'Milton', createdby_id: userId })
      .execute();

    const tagIds: Record<string, string> = {};
    for (const [name, type] of [
      ['donor', 'tag'],
      ['vip', 'tag'],
      ['roads', 'issue'],
      ['transit', 'issue'],
    ] as const) {
      tagIds[name] = await add('tags', { name, type, ...audit });
    }

    // 0: donor + vip + roads, other riding. 1: donor + transit, own riding. 2: roads only, other riding.
    // 3: donor, own riding.
    const seeded = [
      { first: 'Ada', names: ['donor', 'vip', 'roads'], area: 'Kanata' },
      { first: 'Bo', names: ['donor', 'transit'], area: 'Milton' },
      { first: 'Cy', names: ['roads'], area: 'Kanata' },
      { first: 'Di', names: ['donor'], area: 'Milton' },
    ];
    for (const { first, names, area } of seeded) {
      const householdId = await add('households', {
        street_num: '1',
        street1: `${first} St`,
        city: 'Ottawa',
        ...audit,
      });
      const personId = await add('persons', { first_name: first, last_name: 'X', household_id: householdId, ...audit });
      householdIds.push(householdId);
      personIds.push(personId);
      await add('household_districts', { tenant_id: tenantId, household_id: householdId, set_id: setId, name: area });
      for (const name of names) {
        await db
          .insertInto('map_peoples_tags')
          .values({ person_id: personId, tag_id: tagIds[name], ...audit })
          .execute();
        await db
          .insertInto('map_households_tags')
          .values({ household_id: householdId, tag_id: tagIds[name], ...audit })
          .execute();
      }
    }
  });

  afterAll(async () => {
    for (const table of [
      'map_peoples_tags',
      'map_households_tags',
      'household_districts',
      'campaign_areas',
      'boundary_sets',
      'persons',
      'households',
      'tags',
      'campaigns',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  /** What the page's request reaches after the router: `tags` beside the other options. */
  const read = async (table: 'persons' | 'households', { tags, ...rest }: Options) => {
    const input = { tenant_id: tenantId, options: { campaignId, ...rest } as never, tags: tags as string[] };
    const query = (extra: Record<string, unknown>) =>
      table === 'persons'
        ? new PersonsRepo().getAllWithAddress({ ...input, ...extra })
        : new HouseholdRepo().getAllWithPeopleCount({ ...input, ...extra });
    const ids = table === 'persons' ? personIds : householdIds;
    const positionsOf = (rows: Record<string, unknown>[]) => rows.map((row) => ids.indexOf(String(row['id'])));
    const page = await query({});
    const positions = positionsOf(page.rows);
    expect(page.count, 'count and rows').toBe(positions.length);
    const selectAll = await query({ idsOnly: { limit: 100 } });
    expect(positionsOf(selectAll.rows), '"Select all" and record order').toEqual(positions);
    const wholeSet = await query({ fullScan: {} });
    expect(positionsOf(wholeSet.rows).sort(), 'the rows an export reads').toEqual([...positions].sort());
    return { positions, rows: page.rows };
  };
  const found = async (table: 'persons' | 'households', options: Options) =>
    (await read(table, options)).positions.sort();

  describe.each(['persons', 'households'] as const)('%s', (table) => {
    it('control: each pill alone finds its rows, and both as column filters find the row with both', async () => {
      expect(await found(table, { tags: ['donor'] })).toEqual([0, 1, 3]);
      expect(await found(table, { issues: ['roads'] })).toEqual([0, 2]);
      expect(
        await found(table, {
          filterModel: { tags: { op: 'equals', value: 'donor' }, issues: { op: 'equals', value: 'roads' } },
        }),
      ).toEqual([0]);
    });

    it('the Tags pill and the Issues pill together find the row that has both', async () => {
      expect(await found(table, { tags: ['donor'], issues: ['roads'] })).toEqual([0]);
    });

    it('the Tags pill and an Issues column filter together find the row that has both', async () => {
      expect(
        await found(table, { tags: ['donor'], filterModel: { issues: { op: 'contains', value: 'roads' } } }),
      ).toEqual([0]);
    });

    it('the Tags pill and a Tags column filter together find the row that has both tags', async () => {
      expect(await found(table, { tags: ['donor'], filterModel: { tags: { op: 'contains', value: 'vip' } } })).toEqual([
        0,
      ]);
    });

    it('finds nothing when no row has both', async () => {
      expect(await found(table, { tags: ['vip'], issues: ['transit'] })).toEqual([]);
    });

    it('shows every tag and issue of a row found by a tag and an issue', async () => {
      const [row] = (await read(table, { tags: ['donor'], issues: ['roads'] })).rows;
      expect([...(row?.['tags'] as string[])].sort()).toEqual(['donor', 'vip']);
      expect(row?.['issues']).toEqual(['roads']);
    });

    it('a sort on "In your seat" brings the rows with the same answer together', async () => {
      const read1 = await read(table, { sortModel: [{ colId: 'seat_status', sort: 'asc' }] });
      const shown = read1.rows.map((row) => row['seat_status']);
      expect([...shown].sort(), 'control: the column has both answers').toEqual(['in', 'in', 'other', 'other']);
      expect(shown).toEqual(['in', 'in', 'other', 'other']);
      const last = await read(table, { sortModel: [{ colId: 'seat_status', sort: 'desc' }] });
      expect(last.rows.map((row) => row['seat_status'])).toEqual(['other', 'other', 'in', 'in']);
    });

    it('a sort on "In your seat" without a campaign keeps the default order', async () => {
      const sortModel = [{ colId: 'seat_status', sort: 'asc' }];
      expect((await read(table, { sortModel, campaignId: undefined })).positions).toEqual([0, 1, 2, 3]);
    });
  });

  // The same search on People is a known defect that was left in place: see quick-search.spec.ts.
  it('the Tags pill and a search for another tag of the same household find that household', async () => {
    expect(await found('households', { tags: ['donor'], searchStr: 'vip' })).toEqual([0]);
  });
});
