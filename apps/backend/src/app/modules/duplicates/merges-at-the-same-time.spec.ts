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

/**
 * Two staff members merge the people of a family and their households or companies at one moment. The two
 * merges lock the same rows in opposite order, so the database cancels one of them, which must then run
 * again (G3-9). Rows are committed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;
/** One pair of merges can miss the time window, so several pairs are tried. */
const ROUNDS = 12;

describe('merging two people while their other records are merged', () => {
  let w: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });
  afterEach(async () => {
    await removeMergeWorkspace(w);
  });

  const outcome = async (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'saved',
      (err: { code?: string }) => `error ${err.code}`,
    );
  const count = async (table: 'companies' | 'households' | 'persons'): Promise<number> =>
    (await db.selectFrom(table).select('id').where('tenant_id', '=', w.tenantId).execute()).length;

  it('saves the merge of the people and the merge of their households', async () => {
    const results: string[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const h1 = await addRecord(w, 'households', { street1: `${i} Elm St` });
      const h2 = await addRecord(w, 'households', { street1: `${i} Elm Street` });
      const kept = await addRecord(w, 'persons', { household_id: h1 });
      const removed = await addRecord(w, 'persons', { household_id: h2 });
      results.push(
        ...(await Promise.all([
          outcome(new HouseholdsController().mergeHouseholds(h1, h2, w.auth)),
          outcome(new PersonsService().mergePersons({ target_id: kept, source_id: removed }, w.auth)),
        ])),
      );
    }
    expect(results.filter((result) => result.includes('40P01'))).toEqual([]);
    expect(await count('persons')).toBe(ROUNDS);
  });

  it('saves the merge of the people and the merge of their companies', async () => {
    const results: string[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const c1 = await addRecord(w, 'companies', { name: `Acme ${i}` });
      const c2 = await addRecord(w, 'companies', { name: `Acme Inc ${i}` });
      const kept = await addRecord(w, 'persons');
      const removed = await addRecord(w, 'persons', { company_id: c2 });
      results.push(
        ...(await Promise.all([
          outcome(new CompaniesController().mergeCompanies(c1, c2, w.auth)),
          outcome(new PersonsService().mergePersons({ target_id: kept, source_id: removed }, w.auth)),
        ])),
      );
    }
    expect(results.filter((result) => result !== 'saved')).toEqual([]);
    expect(await count('persons')).toBe(ROUNDS);
    expect(await count('companies')).toBe(ROUNDS);
  });
});
