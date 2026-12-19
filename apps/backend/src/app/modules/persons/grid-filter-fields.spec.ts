import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  GRID_FILTER_OPERATORS,
  HOUSEHOLD_FILTER_FIELDS,
  PEOPLE_FILTER_FIELDS,
  gridFilterField,
  gridFilterFieldNames,
  isValuelessFilterOperator,
} from '../../../../../../libs/common/src';
import type { GridFilterField, GridFilterMenu } from '../../../../../../libs/common/src';
import { BaseRepository } from '../../lib/base.repo';
import { exportFilterProblem } from '../exports/export-filters';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { ListsController } from '../lists/controller';
import { PersonsRepo } from './repositories/persons.repo';

/**
 * Every filter the People and Households pages offer, with every operator, against real rows. The
 * expected rows are worked out here from the seeded values, so a column the list query ignores, or
 * an operator that does not do what its label says, fails by name.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the untyped db handle
const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** What a row shows in each column. Tags and issues are lists; no value is an empty string. */
type Shown = Record<string, string | readonly string[]>;

const NOBODY = 'zz-none';
/** Must match the separator in electoral-areas.ts, which the page shows between two areas. */
const ALL_AREAS = ['Milton · Ward 4', 'Kanata · Ward 5'] as const;

const PEOPLE: readonly Shown[] = [
  {
    name: 'Ada Lovelace',
    first_name: 'Ada',
    last_name: 'Lovelace',
    address: 'Apt 4 12 Elm St Rear, Ottawa',
    email: 'ada@example.com',
    mobile: '6135550100',
    support_level: 'strong',
    voting_status: 'voted_advance',
    company_name: 'Maple Inc',
    electoral_area: 'Milton',
    any_electoral_area: ALL_AREAS[0],
    ward: 'Ward 4',
    tags: ['donor', 'vip'],
    issues: ['roads'],
    street_num: '12',
    street1: 'Elm St',
    city: 'Ottawa',
    state: 'ON',
    zip: 'K1A 0B1',
    country: 'Canada',
    notes: 'Met at the fair',
  },
  {
    name: 'Bo',
    first_name: 'Bo',
    last_name: '',
    address: '77 Oak Ave, Toronto',
    email: 'bo@other.org',
    mobile: '4165550199',
    support_level: 'against',
    voting_status: 'not_voting',
    company_name: 'Oak Ltd',
    electoral_area: 'Kanata',
    any_electoral_area: ALL_AREAS[1],
    ward: 'Ward 5',
    tags: ['volunteer'],
    issues: ['transit'],
    street_num: '77',
    street1: 'Oak Ave',
    city: 'Toronto',
    state: 'QC',
    zip: 'M5V 2T6',
    country: 'France',
    notes: 'Call in May',
  },
];
/** The third record has NULL in every column, the fourth an empty string where one is allowed. */
const BLANK: Shown = { tags: [], issues: [] };
const HOUSEHOLDS: readonly Shown[] = PEOPLE.map((person) => ({
  ...person,
  household: `${String(person['street_num'])} ${String(person['street1'])}`,
}));

function matches(shown: string | readonly string[] | undefined, op: string, value: string): boolean {
  if (Array.isArray(shown)) return shown.some((one: string) => matches(one, op, value));
  const text = String(shown ?? '').toLowerCase();
  const wanted = value.toLowerCase();
  switch (op) {
    case 'contains':
      return text.includes(wanted);
    case 'notContains':
      return !text.includes(wanted);
    case 'equals':
      return text === wanted;
    case 'notEquals':
      return text !== wanted;
    case 'startsWith':
      return text.startsWith(wanted);
    case 'endsWith':
      return text.endsWith(wanted);
    case 'isEmpty':
      return text === '';
    case 'isNotEmpty':
      return text !== '';
    default:
      throw new Error(`No expectation for operator ${op}`);
  }
}

/** A value that fits the operator, taken from the first record. */
function valueFor(shown: string | readonly string[] | undefined, op: string): string {
  const text = String(Array.isArray(shown) ? shown[0] : shown);
  if (op === 'startsWith') return text.slice(0, 2);
  if (op === 'endsWith') return text.slice(-2);
  return op === 'contains' || op === 'notContains' ? text.slice(1) : text;
}

describe('every filter the People and Households pages offer', () => {
  const [tenantId, otherTenantId, userId, office, election] = [rand(), rand(), rand(), rand(), rand()];
  const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  const personIds: string[] = [];
  const householdIds: string[] = [];
  let wardField = '';

  const add = async (table: string, values: Record<string, unknown>): Promise<string> => {
    const row = await db.insertInto(table).values(values).returning('id').executeTakeFirstOrThrow();
    return String(row.id);
  };

  /** The tables that link two records have no id of their own. */
  const link = (table: string, values: Record<string, unknown>) => db.insertInto(table).values(values).execute();

  beforeAll(async () => {
    for (const id of [tenantId, otherTenantId])
      await db.insertInto('tenants').values({ id, name: 'Filters' }).execute();
    await add('authusers', {
      id: userId,
      email: `grid-filters-${userId}@example.com`,
      password: 'x',
      first_name: 'Filter',
      last_name: 'Tester',
      verified: true,
      ...audit,
    });
    for (const [id, kind] of [
      [office, 'office'],
      [election, 'election'],
    ]) {
      await add('campaigns', { id, admin_id: userId, name: kind, kind, ...audit });
    }
    const set = (slug: string, role: string) =>
      add('boundary_sets', {
        tenant_id: tenantId,
        slug,
        label: slug,
        jurisdiction: 'ca_municipal',
        role,
        source: 'drawn',
        createdby_id: userId,
      });
    const seatSet = await set('ridings', 'seat_area');
    const wardSet = await set('wards', 'subdivision');
    wardField = `area_set_${wardSet}`;

    for (const [i, shown] of [...PEOPLE, BLANK, BLANK].entries()) {
      const text = (field: string): string | null => {
        const value = shown[field];
        if (typeof value === 'string') return value;
        return i === 3 ? '' : null;
      };
      const householdId = await add('households', {
        ...Object.fromEntries(
          ['street_num', 'street1', 'city', 'state', 'zip', 'country'].map((field) => [field, text(field)]),
        ),
        apt: i === 0 ? '4' : text('apt'),
        street2: i === 0 ? 'Rear' : text('street2'),
        ...audit,
      });
      householdIds.push(householdId);
      const companyId = shown['company_name']
        ? await add('companies', { name: shown['company_name'], ...audit })
        : null;
      const personId = await add('persons', {
        ...Object.fromEntries(
          ['first_name', 'last_name', 'email', 'mobile', 'notes'].map((field) => [field, text(field)]),
        ),
        household_id: householdId,
        company_id: companyId,
        ...audit,
      });
      personIds.push(personId);
      if (shown['ward']) {
        for (const [set_id, name] of [
          [seatSet, shown['electoral_area']],
          [wardSet, shown['ward']],
        ]) {
          await add('household_districts', { tenant_id: tenantId, household_id: householdId, set_id, name });
        }
      }
      for (const [field, type] of [
        ['tags', 'tag'],
        ['issues', 'issue'],
      ] as const) {
        for (const name of shown[field] ?? []) {
          const tag_id = await add('tags', { name, type, ...audit });
          await link('map_peoples_tags', { person_id: personId, tag_id, ...audit });
          await link('map_households_tags', { household_id: householdId, tag_id, ...audit });
        }
      }
      // The last two people have no answer in the office context. One has answers elsewhere.
      if (i !== 3) {
        await db
          .insertInto('campaign_person_facts')
          .values({
            person_id: personId,
            campaign_id: i === 2 ? election : office,
            support_level: shown['support_level'] ?? 'strong',
            voting_status: shown['voting_status'] ?? 'voted_advance',
            ...audit,
          })
          .execute();
      }
    }

    // Another workspace's blank record. It must never be returned, "is empty" included.
    const foreign = { tenant_id: otherTenantId, createdby_id: userId, updatedby_id: userId };
    const household_id = await add('households', foreign);
    await add('persons', { household_id, ...foreign });
  });

  afterAll(async () => {
    for (const table of [
      'map_peoples_tags',
      'map_households_tags',
      'campaign_person_facts',
      'household_districts',
      'boundary_sets',
      'persons',
      'households',
      'companies',
      'tags',
      'user_activity',
      'campaigns',
    ]) {
      await db.deleteFrom(table).where('tenant_id', 'in', [tenantId, otherTenantId]).execute();
    }
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', 'in', [tenantId, otherTenantId]).execute();
  });

  type Options = Record<string, unknown>;
  const fetchers = {
    persons: (input: Record<string, unknown>, options: Options) =>
      new PersonsRepo().getAllWithAddress({ tenant_id: tenantId, options: options as never, ...input }),
    households: (input: Record<string, unknown>, options: Options) =>
      new HouseholdRepo().getAllWithPeopleCount({ tenant_id: tenantId, options: options as never, ...input }),
  };
  const scan = (table: keyof typeof fetchers, options: Options): Promise<string[]> => {
    const lists = new ListsController();
    return table === 'persons'
      ? lists['scanMatchingPersonIds'](tenantId, options as never)
      : lists['scanMatchingHouseholdIds'](tenantId, options as never);
  };

  /** The positions of the rows that match, after checking that every reader gives the same answer. */
  async function matching(table: keyof typeof fetchers, filter: Options): Promise<number[]> {
    const options = { ...filter, campaignId: office };
    const ids = table === 'persons' ? personIds : householdIds;
    const toPositions = (found: readonly unknown[]) => found.map((id) => ids.indexOf(String(id))).sort();
    const page = await fetchers[table]({}, options);
    const positions = toPositions(page.rows.map((row) => row['id']));
    const selectAll = await fetchers[table]({ idsOnly: { limit: 100 } }, options);
    expect(page.count, 'count').toBe(positions.length);
    expect(toPositions(selectAll.rows.map((row) => row['id'])), 'select all matching').toEqual(positions);
    expect(toPositions(await scan(table, options)), 'smart-list membership').toEqual(positions);
    expect(await exportFilterProblem(db, tenantId, table, options as never), 'export').toBeNull();
    return positions;
  }

  /** The rule the grid's query builder sends: a negative text rule also matches blanks. */
  const ruleFor = (field: GridFilterField, name: string, op: string, value: string) => {
    const rule = { kind: 'rule', id: 'r', field: name, op, value };
    const negative = field.kind === 'text' && (op === 'notContains' || op === 'notEquals');
    return {
      kind: 'group',
      id: 'root',
      conjunction: 'OR',
      rules: negative ? [rule, { ...rule, id: 'e', op: 'isEmpty', value: '' }] : [rule],
    };
  };

  describe.each([
    ['persons', PEOPLE_FILTER_FIELDS, [...PEOPLE, BLANK, BLANK]],
    ['households', HOUSEHOLD_FILTER_FIELDS, [...HOUSEHOLDS, BLANK, BLANK]],
  ] as const)('%s', (table, offered, rows) => {
    it.each(['columns', 'rules'] as const)(
      'is applied, with every operator (%s)',
      async (menu: GridFilterMenu) => {
        const wrong: string[] = [];
        for (const name of [...gridFilterFieldNames(offered, menu), 'ward']) {
          const column = name === 'ward' ? wardField : name;
          const field = gridFilterField(offered, column, menu);
          if (!field) throw new Error(`${column} is not offered`);
          for (const { value: op } of GRID_FILTER_OPERATORS[field.kind]) {
            for (const value of isValuelessFilterOperator(op) ? [''] : [valueFor(rows[0]?.[name], op), NOBODY]) {
              const filter =
                menu === 'columns'
                  ? { filterModel: { [column]: { op, value } } }
                  : { advancedFilterModel: ruleFor(field, column, op, value) };
              const expected = rows.flatMap((row, i) => {
                // "is set, but not": a record with no value does not match.
                if (field.kind === 'choice' && op === 'notEquals' && !row[name]) return [];
                return matches(row[name], op, value) ? [i] : [];
              });
              const found = await matching(table, filter);
              if (JSON.stringify(found) !== JSON.stringify(expected)) {
                wrong.push(`${name} ${op} "${value}": found ${found.join()}, expected ${expected.join()}`);
              }
            }
          }
        }
        expect(wrong).toEqual([]);
      },
      60_000,
    );

    it('matches both a tag filter and an issue filter when both are set', async () => {
      const both = (tag: string, issue: string) =>
        matching(table, {
          filterModel: { tags: { op: 'equals', value: tag }, issues: { op: 'equals', value: issue } },
        });
      expect(await both('donor', 'roads')).toEqual([0]);
      expect(await both('donor', 'transit')).toEqual([]);
    });

    // UXC-7: the list of values was compared as the one text "donor,volunteer", so nothing matched.
    it('matches any of several values', async () => {
      const anyOf = (field: string, value: unknown) =>
        matching(table, { filterModel: { [field]: { op: 'in', value } } });
      expect(await anyOf('tags', ['donor', 'volunteer'])).toEqual([0, 1]);
      expect(await anyOf('tags', ['VIP', 'zz-none'])).toEqual([0]);
      expect(await anyOf('city', ['Toronto', 'Ottawa'])).toEqual([0, 1]);
      expect(await anyOf('city', ['Tor', '*'])).toEqual([]);
      // Computed from several columns, so it goes through the other filter helper.
      const computed = table === 'persons' ? 'name' : 'household';
      const shown = rows.slice(0, 2).map((row) => row[computed]);
      expect(await anyOf(computed, shown)).toEqual([0, 1]);
      // One value, as the filter panel sends it, and a list with nothing in it.
      expect(await anyOf('city', 'ottawa')).toEqual([0]);
      expect(await anyOf('city', ['', ' '])).toEqual([0, 1, 2, 3]);
    });
  });

  it('reads support level and voting status from the campaign in use', async () => {
    const options = { filterModel: { support_level: { op: 'isNotEmpty', value: '' } }, campaignId: election };
    const { rows } = await fetchers.persons({}, options);
    expect(rows.map((row) => row['id'])).toEqual([personIds[2]]);
  });

  // The third record has NULL in these columns and the fourth an empty string.
  it.each([
    ['persons', 'city', 'notEquals', 'Ottawa'],
    ['persons', 'city', 'neq', 'Ottawa'],
    ['persons', 'email', 'notContains', 'ada@'],
    ['persons', 'notes', 'notContains', 'fair'],
    ['persons', 'street_num', 'notEquals', '12'],
    ['persons', 'street_num', 'notContains', '12'],
    ['households', 'city', 'notEquals', 'Ottawa'],
    ['households', 'street_num', 'notEquals', '12'],
  ] as const)('a smart-list rule leaves out %s with no value: %s %s', async (table, field, op, value) => {
    const rules = [{ field, op, value }];
    expect(await matching(table, { advancedFilterModel: { conjunction: 'AND', rules } })).toEqual([1]);
  });
});
