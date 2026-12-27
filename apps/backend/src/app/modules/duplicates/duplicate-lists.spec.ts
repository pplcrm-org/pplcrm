import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { CompaniesController } from '../companies/controller';
import { HouseholdsController } from '../households/controller';
import { PersonsService } from '../persons/services/persons.service';

// Untyped on purpose: the fixtures leave out columns with a database default.
const db = BaseRepository.dbInstance as any;

type Kind = 'persons' | 'households' | 'companies';
const COLUMN = { persons: 'person_id', households: 'household_id', companies: 'company_id' } as const;

/** The Duplicates page: a tab for each kind of record, with a number on it, and a list in pages. */
describe('the lists of possible duplicates', () => {
  let w: MergeWorkspace;
  let other: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    other = await seedMergeWorkspace();
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
    await removeMergeWorkspace(other);
  });

  const page = (kind: Kind, options: { page: number; pageSize: number }) =>
    ({
      persons: () => new PersonsService().getPotentialDuplicates(w.auth, options),
      households: () => new HouseholdsController().getPotentialDuplicates(w.auth, options),
      companies: () => new CompaniesController().getPotentialDuplicates(w.auth, options),
    })[kind]();

  /** Adds this many records of one kind, all in the group `group_key`. Returns their ids. */
  async function addGroup(of: MergeWorkspace, kind: Kind, group_key: string, size: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < size; i++) {
      const id = await addRecord(of, kind);
      await db
        .insertInto('potential_duplicates')
        .values({ tenant_id: of.tenantId, group_key, [COLUMN[kind]]: id, reason: 'Same name' })
        .execute();
      ids.push(id);
    }
    return ids.sort();
  }

  it.each(['persons', 'households', 'companies'] as const)(
    'counts and pages the groups of %s that hold two records or more, of this workspace only',
    async (kind) => {
      const first = await addGroup(w, kind, 'first', 2);
      const second = await addGroup(w, kind, 'second', 3);
      // The second record of this group was deleted, so there is nothing left to compare.
      await addGroup(w, kind, 'alone', 1);
      await addGroup(other, kind, 'first', 2);
      await addGroup(other, kind, 'theirs', 2);

      const counts = await new PersonsService().getDuplicateCounts(w.auth);
      const tab = kind === 'persons' ? 'people' : kind;
      expect(counts).toEqual({ people: 0, households: 0, companies: 0, [tab]: 2 });

      const pages: { total: number; groups: [string, string[]][] }[] = [];
      for (const number of [1, 2, 3]) {
        const { total, groups } = await page(kind, { page: number, pageSize: 1 });
        const list = groups as ({ group_key: string } & Record<Kind, { id: string }[]>)[];
        pages.push({ total, groups: list.map((group) => [group.group_key, group[kind].map((r) => r.id).sort()]) });
      }
      expect(pages).toEqual([
        { total: 2, groups: [['first', first]] },
        { total: 2, groups: [['second', second]] },
        { total: 2, groups: [] },
      ]);
    },
  );

  // Staff choose which record to keep by who belongs to it.
  it.each(['households', 'companies'] as const)('shows the people of each of two similar %s', async (kind) => {
    const [full = '', empty = ''] = await addGroup(w, kind, 'first', 2);
    for (const first_name of ['Ann', 'Ben']) await addRecord(w, 'persons', { first_name, [COLUMN[kind]]: full });
    await addRecord(w, 'persons', { first_name: 'Elsewhere' });

    const { groups } = await page(kind, { page: 1, pageSize: 20 });
    const [group] = groups as Record<Kind, { id: string; persons: { first_name: string }[] }[]>[];
    const people = Object.fromEntries((group?.[kind] ?? []).map((r) => [r.id, r.persons.map((p) => p.first_name)]));
    expect({ ...people, [full]: people[full]?.sort() }).toEqual({ [full]: ['Ann', 'Ben'], [empty]: [] });
  });
});
