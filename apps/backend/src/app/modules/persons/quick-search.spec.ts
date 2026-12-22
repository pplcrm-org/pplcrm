import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { PersonsRepo } from './repositories/persons.repo';

/** What the search box finds in the People and Households grids. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the private db handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface Workspace {
  tenantId: string;
  userId: string;
  campaignId: string;
}

let ws: Workspace;
let other: Workspace;
const seeded: Workspace[] = [];

async function insert(table: string, own: Workspace, values: Record<string, unknown>): Promise<string> {
  const row = await db
    .insertInto(table)
    .values({ tenant_id: own.tenantId, createdby_id: own.userId, updatedby_id: own.userId, ...values })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
}

/** One workspace with John Smith (tags donor, sign-host; company; Elm St) and Ann_Lee (tag donor; Oak Ave). */
async function seedWorkspace(): Promise<Workspace> {
  const own: Workspace = { tenantId: rand(), userId: rand(), campaignId: rand() };
  seeded.push(own);
  await db.insertInto('tenants').values({ id: own.tenantId, name: 'Quick search' }).execute();
  await insert('authusers', own, {
    id: own.userId,
    email: `search-${own.userId}@example.com`,
    password: 'x',
    first_name: 'Search',
    last_name: 'Tester',
    verified: true,
  });
  await insert('campaigns', own, { id: own.campaignId, admin_id: own.userId, name: 'Office' });
  const scoped = { campaign_id: own.campaignId };
  const elm = await insert('households', own, { ...scoped, street_num: '214', street1: 'Elm St', city: 'Ottawa' });
  const oak = await insert('households', own, { ...scoped, street_num: '9', street1: 'Oak Ave', city: 'Kingston' });
  const company = await insert('companies', own, { name: 'Maple Bakery' });
  const john = await insert('persons', own, {
    ...scoped,
    household_id: elm,
    company_id: company,
    first_name: 'John',
    last_name: 'Smith',
    email: 'jsmith@example.org',
    mobile: '6135550142',
  });
  const ann = await insert('persons', own, {
    ...scoped,
    household_id: oak,
    first_name: 'Ann',
    last_name: 'Lee',
    email: 'ann_lee@example.org',
  });
  const donor = await insert('tags', own, { name: 'donor', type: 'tag' });
  const host = await insert('tags', own, { name: 'sign-host', type: 'tag' });
  const by = { tenant_id: own.tenantId, createdby_id: own.userId, updatedby_id: own.userId };
  await db
    .insertInto('map_peoples_tags')
    .values([
      { ...by, person_id: john, tag_id: donor },
      { ...by, person_id: john, tag_id: host },
      { ...by, person_id: ann, tag_id: donor },
    ])
    .execute();
  await db
    .insertInto('map_households_tags')
    .values([
      { ...by, household_id: elm, tag_id: donor },
      { ...by, household_id: elm, tag_id: host },
      { ...by, household_id: oak, tag_id: donor },
    ])
    .execute();
  return own;
}

beforeEach(async () => {
  ws = await seedWorkspace();
  other = await seedWorkspace(); // the same data, so a missing workspace filter doubles every answer
});

afterEach(async () => {
  for (const { tenantId } of seeded.splice(0)) {
    for (const table of [
      'map_peoples_tags',
      'map_households_tags',
      'tags',
      'persons',
      'companies',
      'households',
      'campaigns',
      'authusers',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  }
});

const sorted = (value: unknown): string[] => [...(value as string[])].sort();

async function people(searchStr: string, tags?: string[]) {
  const { rows, count } = await new PersonsRepo().getAllWithAddress({
    tenant_id: ws.tenantId,
    options: { searchStr, startRow: 0, endRow: 25, campaignId: ws.campaignId } as never,
    ...(tags ? { tags } : {}),
  });
  expect(count).toBe(rows.length);
  return rows;
}

async function households(searchStr: string) {
  const { rows, count } = await new HouseholdRepo().getAllWithPeopleCount({
    tenant_id: ws.tenantId,
    options: { searchStr, startRow: 0, endRow: 25, campaignId: ws.campaignId } as never,
  });
  expect(count).toBe(rows.length);
  return rows;
}

describe('searching people', () => {
  it.each([
    ['full name', 'John Smith', ['John']],
    ['full name with extra spaces and other capitals', '  jOHN   smith ', ['John']],
    ['part of the full name', 'hn smi', ['John']],
    ['part of the last name', 'mit', ['John']],
    ['part of the email', 'jsmith@', ['John']],
    ['part of the phone number', '5550142', ['John']],
    ['city', 'kingston', ['Ann']],
    ['street address', '214 elm', ['John']],
    ['company', 'maple bak', ['John']],
    ['tag', 'sign-host', ['John']],
    ['a tag two people have', 'donor', ['Ann', 'John']],
    ['a text in several places, once per person', 'example.org', ['Ann', 'John']],
    ['an underscore, only as itself', 'n_l', ['Ann']],
    ['an underscore that matches no other character', 'j_hn', []],
    ['a percent sign, only as itself', 'j%n', []],
    ['an asterisk, for any characters', 'j*n', ['John']],
    ['nothing', 'zzqq', []],
  ])('finds by %s', async (_label, text, expected) => {
    expect((await people(text)).map((row) => String(row['first_name'])).sort()).toEqual(expected);
  });

  // KNOWN DEFECT: the search tests each joined tag row, so a person found by one tag is shown without
  // their other tags. Left in place on purpose (2026-12-22): the query that fixes it was slower at
  // 100,000 people. When fixed, change it.fails to it.
  it.fails('shows every tag of a person found by one of them', async () => {
    expect(sorted((await people('sign-host'))[0]?.['tags'])).toEqual(['donor', 'sign-host']);
  });

  // KNOWN DEFECT, same cause: one joined row holds one tag, so it cannot match both.
  it.fails('finds a person whose one tag matches the text and another the tag filter', async () => {
    expect((await people('sign-host', ['donor'])).map((row) => row['first_name'])).toEqual(['John']);
  });

  it('combines the text with a tag filter', async () => {
    expect((await people('ann', ['donor'])).map((row) => row['first_name'])).toEqual(['Ann']);
    expect(await people('ann', ['sign-host'])).toEqual([]);
  });
});

describe('searching households', () => {
  it.each([
    ['street address', '214 elm', ['Elm St']],
    ['city', 'kings', ['Oak Ave']],
    ['tag', 'sign-host', ['Elm St']],
    ['a tag two households have', 'donor', ['Elm St', 'Oak Ave']],
    ['nothing', 'zzqq', []],
  ])('finds by %s', async (_label, text, expected) => {
    expect((await households(text)).map((row) => String(row['street1'])).sort()).toEqual(expected);
  });

  it('shows every tag of a household found by one of them', async () => {
    expect(sorted((await households('sign-host'))[0]?.['tags'])).toEqual(['donor', 'sign-host']);
  });
});
