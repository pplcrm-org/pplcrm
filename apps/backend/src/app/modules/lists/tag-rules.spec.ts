import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { PersonsRepo } from '../persons/repositories/persons.repo';

/**
 * Smart-list rules on tags and issues, against real Postgres, for people and for households. The
 * query joins one row per tag, so each rule has to look up the record's tags by itself: two rules
 * read from the same joined row can never both hold.
 */

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const DONOR = { name: 'donor', type: 'tag' } as const;
const VOLUNTEER = { name: 'volunteer', type: 'tag' } as const;
const HOUSING_TAG = { name: 'housing', type: 'tag' } as const;
const HOUSING_ISSUE = { name: 'housing', type: 'issue' } as const;

/** The records, by what they carry. Each is one person alone in one household with the same tags. */
const RECORDS = {
  donorVolunteer: [DONOR, VOLUNTEER],
  donorOnly: [DONOR],
  donorHousingIssue: [DONOR, HOUSING_ISSUE],
  housingIssue: [HOUSING_ISSUE],
  housingTag: [HOUSING_TAG],
  bare: [],
} as const;

type RecordName = keyof typeof RECORDS;
const RECORD_NAMES = Object.keys(RECORDS) as RecordName[];

interface TestRule {
  kind: 'rule';
  id: string;
  field: string;
  op: string;
  value: string;
}
interface TestGroup {
  kind: 'group';
  id: string;
  conjunction: 'AND' | 'OR';
  rules: (TestRule | TestGroup)[];
}

const rule = (field: string, op: string, value = ''): TestRule => ({ kind: 'rule', id: rand(), field, op, value });
const group = (conjunction: 'AND' | 'OR', ...rules: (TestRule | TestGroup)[]): TestGroup => ({
  kind: 'group',
  id: rand(),
  conjunction,
  rules,
});

describe('smart-list rules on tags and issues', () => {
  const db = BaseRepository.dbInstance;
  const personsRepo = new PersonsRepo();
  const householdsRepo = new HouseholdRepo();
  let tenantId: string;
  let nameByPersonId: Map<string, RecordName>;
  let nameByHouseholdId: Map<string, RecordName>;

  beforeEach(async () => {
    tenantId = rand();
    nameByPersonId = new Map();
    nameByHouseholdId = new Map();
    const userId = rand();
    const campaignId = rand();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };

    await db.insertInto('tenants').values({ id: tenantId, name: 'Tag Rules Test' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `t-${userId}@example.com`,
        password: 'x',
        first_name: 'Tag',
        last_name: 'Tester',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, id: campaignId, admin_id: userId, name: 'C' })
      .execute();

    const tagIds = new Map<object, string>();
    for (const tag of [DONOR, VOLUNTEER, HOUSING_TAG, HOUSING_ISSUE]) {
      const id = rand();
      tagIds.set(tag, id);
      await db
        .insertInto('tags')
        .values({ ...by, id, name: tag.name, type: tag.type })
        .execute();
    }

    for (const name of RECORD_NAMES) {
      const householdId = rand();
      const personId = rand();
      nameByHouseholdId.set(householdId, name);
      nameByPersonId.set(personId, name);
      await db
        .insertInto('households')
        .values({ ...by, id: householdId, campaign_id: campaignId, street1: 'Elm St' })
        .execute();
      await db
        .insertInto('persons')
        .values({ ...by, id: personId, campaign_id: campaignId, household_id: householdId, first_name: name })
        .execute();
      for (const tag of RECORDS[name]) {
        const tag_id = tagIds.get(tag) ?? '';
        await db
          .insertInto('map_peoples_tags')
          .values({ ...by, person_id: personId, tag_id })
          .execute();
        await db
          .insertInto('map_households_tags')
          .values({ ...by, household_id: householdId, tag_id })
          .execute();
      }
    }
  });

  afterEach(async () => {
    for (const table of [
      'map_peoples_tags',
      'map_households_tags',
      'tags',
      'persons',
      'households',
      'campaigns',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  interface Answer {
    names: string[];
    count: number;
  }

  const namesOf = (rows: Record<string, unknown>[], byId: Map<string, RecordName>): string[] =>
    rows.map((row) => byId.get(String(row['id'])) ?? 'unknown').sort();

  async function people(advancedFilterModel: TestGroup, fullScan?: { afterId: null }): Promise<Answer> {
    const res = await personsRepo.getAllWithAddress({
      tenant_id: tenantId,
      options: { advancedFilterModel },
      ...(fullScan ? { fullScan } : {}),
    });
    return { names: namesOf(res.rows, nameByPersonId), count: res.count };
  }

  async function households(advancedFilterModel: TestGroup, fullScan?: { afterId: null }): Promise<Answer> {
    const res = await householdsRepo.getAllWithPeopleCount({
      tenant_id: tenantId,
      options: { advancedFilterModel },
      ...(fullScan ? { fullScan } : {}),
    });
    return { names: namesOf(res.rows, nameByHouseholdId), count: res.count };
  }

  const CASES: { name: string; rules: TestGroup; expected: RecordName[] }[] = [
    {
      name: 'two tags, match all',
      rules: group('AND', rule('tags', 'eq', 'donor'), rule('tags', 'eq', 'volunteer')),
      expected: ['donorVolunteer'],
    },
    {
      name: 'a tag and an issue, match all',
      rules: group('AND', rule('tags', 'eq', 'donor'), rule('issues', 'eq', 'housing')),
      expected: ['donorHousingIssue'],
    },
    {
      name: 'an issue does not match a tag of the same name',
      rules: group('AND', rule('issues', 'equals', 'housing')),
      expected: ['donorHousingIssue', 'housingIssue'],
    },
    {
      name: 'a tag does not match an issue of the same name',
      rules: group('AND', rule('tags', 'contains', 'hous')),
      expected: ['housingTag'],
    },
    {
      name: 'issues is empty includes records with only tags',
      rules: group('AND', rule('issues', 'isEmpty')),
      expected: ['bare', 'donorOnly', 'donorVolunteer', 'housingTag'],
    },
    {
      name: 'tags is empty includes records with only issues',
      rules: group('AND', rule('tags', 'isEmpty')),
      expected: ['bare', 'housingIssue'],
    },
    {
      name: 'issues is not empty',
      rules: group('AND', rule('issues', 'isNotEmpty')),
      expected: ['donorHousingIssue', 'housingIssue'],
    },
    {
      // Documented in the Help Center: "has one that's not" needs another tag, and leaves out
      // records with none.
      name: 'a negative rule matches records with at least one other tag',
      rules: group('AND', rule('tags', 'notEquals', 'donor')),
      expected: ['donorVolunteer', 'housingTag'],
    },
    {
      name: 'rules inside a nested OR group',
      rules: group(
        'AND',
        rule('tags', 'eq', 'donor'),
        group('OR', rule('tags', 'eq', 'volunteer'), rule('issues', 'eq', 'housing')),
      ),
      expected: ['donorHousingIssue', 'donorVolunteer'],
    },
  ];

  for (const { name, rules, expected } of CASES) {
    it(`people: ${name}`, async () => {
      const answer = { names: expected, count: expected.length };
      expect(await people(rules)).toEqual(answer);
      expect(await people(rules, { afterId: null })).toEqual(answer);
    });

    it(`households: ${name}`, async () => {
      const answer = { names: expected, count: expected.length };
      expect(await households(rules)).toEqual(answer);
      expect(await households(rules, { afterId: null })).toEqual(answer);
    });
  }
});
