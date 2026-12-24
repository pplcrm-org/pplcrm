import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import {
  addRecord,
  connectionsWaitingFor,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../../lib/test-utils/merge-workspace';
import { CompaniesController } from '../../companies/controller';
import { HouseholdsController } from '../../households/controller';
import { findOrCreateSubmittedAddressHousehold } from '../../households/submitted-address';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { HouseholdsMergeRepo } from '../../households/repositories/households-merge.repo';
import { PersonsMergeRepo } from '../repositories/persons-merge.repo';
import { ImportsRepo } from '../../imports/repositories/imports.repo';
import { TagsController } from '../../tags/controller';
import { TagsRepo } from '../../tags/repositories/tags.repo';
import { TasksController } from '../../tasks/controller';
import { PersonsService } from './persons.service';
import { sql, type Transaction } from 'kysely';

/**
 * A people import that runs while something else writes the same records. A chunk of 100 rows is one
 * transaction, which the database can cancel for a deadlock or a record that is gone; it is then run
 * again (G3-2, G3-6, G3-7).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = BaseRepository.dbInstance as any;
type Row = Record<string, string>;

describe('a people import at the same time as another write', () => {
  let w: MergeWorkspace;
  const by = () => ({ tenant_id: w.tenantId, createdby_id: w.userId, updatedby_id: w.userId });

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'background_jobs',
      'campaign_subscriptions',
      'map_peoples_tags',
      'map_households_tags',
      'map_lists_persons',
      'lists',
    ]) {
      await db.deleteFrom(table).where('tenant_id', '=', w.tenantId).execute();
    }
    await db.deleteFrom('tasks').where('tenant_id', '=', w.tenantId).execute();
    await db.deleteFrom('data_imports').where('tenant_id', '=', w.tenantId).execute();
    await db.deleteFrom('tags').where('tenant_id', '=', w.tenantId).execute();
    await removeMergeWorkspace(w);
  });

  /** Runs the import as its job does, and says how many rows were stored or lost. */
  async function importPeople(
    rows: Iterable<Row> | AsyncIterable<Row>,
    options: { duplicateDecision?: 'skip' | 'merge'; listName?: string } = {},
  ): Promise<{ inserted: number; merged: number; errors: number }> {
    const { id } = await db
      .insertInto('data_imports')
      .values({ ...by(), file_name: 'people.csv', source: 'persons', row_count: 0, status: 'processing' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const result = await new PersonsService().processImportRows(
      String(id),
      w.tenantId,
      w.userId,
      w.campaignId,
      [],
      0,
      rows as Iterable<Row>,
      options,
    );
    return { inserted: result.inserted, merged: result.merged, errors: result.errors };
  }
  const people = (prefix: string, more: Row = {}): Row[] =>
    Array.from({ length: 100 }, (_, k) => ({ first_name: `P${k}`, email: `${prefix}-${k}@example.com`, ...more }));

  describe('rows lost with their whole batch', () => {
    it('the same two files one after the other lose nothing', async () => {
      await importPeople(people('a'));
      const update = people('a', { mobile: '4165550100' });
      expect(await importPeople(update, { duplicateDecision: 'merge' })).toMatchObject({ merged: 100, errors: 0 });
      expect(await importPeople([...update].reverse(), { duplicateDecision: 'merge' })).toMatchObject({ errors: 0 });
    });

    it('two files that update the same people in a different order lose no rows', async () => {
      await importPeople(people('a'));
      let lost = 0;
      for (let round = 0; round < 4; round++) {
        const update = people('a', { last_name: `L${round}` });
        const results = await Promise.all([
          importPeople(update, { duplicateDecision: 'merge' }),
          importPeople([...update].reverse(), { duplicateDecision: 'merge' }),
        ]);
        lost += results.reduce((sum, r) => sum + r.errors, 0);
        await db.updateTable('persons').set({ last_name: null }).where('tenant_id', '=', w.tenantId).execute();
      }
      expect(lost).toBe(0);
    });

    it('two files that add the same people in a different order lose no rows', async () => {
      const results = await Promise.all([importPeople(people('n')), importPeople(people('n').reverse())]);
      expect(results.map((r) => r.errors)).toEqual([0, 0]);
      expect(results[0].inserted + results[1].inserted).toBe(100);
    });

    it('a batch that is run again is counted once, in the result and on the History page', async () => {
      const queue = vi.spyOn(TagsRepo.prototype, 'findOrAddAll');
      // Fails after the people were inserted, which the second run must do again.
      queue.mockRejectedValueOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
      queue.mockRejectedValueOnce(Object.assign(new Error('a person is gone'), { code: '23503' }));
      const rows = [...people('c', { company: 'Acme', street1: '9 Oak St', city: 'Ottawa' }), { city: '' }];
      expect(await importPeople(rows)).toEqual({ inserted: 100, merged: 0, errors: 0 });
      const stored = await db
        .selectFrom('data_imports')
        .select(['inserted_count', 'error_count', 'skipped_count', 'households_created', 'error_message'])
        .where('tenant_id', '=', w.tenantId)
        .executeTakeFirstOrThrow();
      expect(stored).toEqual({
        inserted_count: 100,
        error_count: 0,
        skipped_count: 1,
        households_created: 1,
        error_message: null,
      });
      for (const [table, rowCount] of [
        ['persons', 100],
        ['companies', 1],
      ] as const) {
        const found = await db.selectFrom(table).select('id').where('tenant_id', '=', w.tenantId).execute();
        expect(found).toHaveLength(rowCount);
      }
    });

    it('a file with one person at an address that staff are merging away loses no rows', async () => {
      const address = { street1: '3 Elm St', city: 'Ottawa', state: 'ON', zip: 'K1A0B1' };
      await importPeople([{ first_name: 'Rosa', email: 'rosa@example.com', ...address }]);
      const source = await db
        .selectFrom('households')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('street1', '=', '3 Elm St')
        .executeTakeFirstOrThrow();
      const target = await addRecord(w, 'households', { street1: '3 Elm Street' });

      // The merge has done everything except the removal of the household when the import starts.
      const remove = HouseholdsMergeRepo.prototype.delete;
      let importing: Promise<{ errors: number; inserted: number }> | undefined;
      vi.spyOn(HouseholdsMergeRepo.prototype, 'delete').mockImplementationOnce(async function (
        this: HouseholdsMergeRepo,
        ...args
      ) {
        const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(args[1] as never);
        const [first, ...others] = people('b');
        importing = importPeople([{ ...first, ...address }, ...others]);
        await vi.waitFor(async () => expect(await connectionsWaitingFor(rows[0]?.pid ?? 0)).toBeGreaterThan(0), 8000);
        return remove.apply(this, args);
      });
      await new HouseholdsController().mergeHouseholds(target, String(source.id), w.auth);
      expect(await importing).toMatchObject({ inserted: 100, errors: 0 });
    });

    it('a row about a person whom staff are merging away fills the person who is kept', async () => {
      const kept = await addRecord(w, 'persons');
      const removed = await addRecord(w, 'persons', { email: 'm-0@example.com' });
      // The merge has done everything except the removal of the person when the import starts.
      const remove = PersonsMergeRepo.prototype.delete;
      let importing: Promise<{ errors: number; inserted: number; merged: number }> | undefined;
      vi.spyOn(PersonsMergeRepo.prototype, 'delete').mockImplementationOnce(async function (
        this: PersonsMergeRepo,
        ...args
      ) {
        const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(args[1] as never);
        importing = importPeople(people('m', { mobile: '4165550100' }), { duplicateDecision: 'merge' });
        await vi.waitFor(async () => expect(await connectionsWaitingFor(rows[0]?.pid ?? 0)).toBeGreaterThan(0), 8000);
        return remove.apply(this, args);
      });
      await new PersonsService().mergePersons({ target_id: kept, source_id: removed }, w.auth);
      expect(await importing).toEqual({ inserted: 99, merged: 1, errors: 0 });
      const person = await db
        .selectFrom('persons')
        .select(['email', 'mobile'])
        .where('tenant_id', '=', w.tenantId)
        .where('id', '=', kept)
        .executeTakeFirstOrThrow();
      expect(person).toEqual({ email: 'm-0@example.com', mobile: '4165550100' });
    });
  });

  describe('a tag renamed while the file is read', () => {
    async function importWithRename(renameAtRow: number): Promise<string[]> {
      async function* rows(): AsyncGenerator<Row> {
        for (let k = 0; k < 300; k++) {
          if (k === renameAtRow) {
            const tag = await db
              .selectFrom('tags')
              .select('id')
              .where('tenant_id', '=', w.tenantId)
              .where('name', '=', 'canvassers')
              .executeTakeFirstOrThrow();
            await new TagsController().renameTag(String(tag.id), 'field team', w.auth);
          }
          yield { first_name: 'T', email: `t${k}@example.com`, tags: 'canvassers' };
        }
      }
      expect(await importPeople(rows())).toMatchObject({ inserted: 300, errors: 0 });
      const tagged = await db
        .selectFrom('map_peoples_tags')
        .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
        .select(['tags.name', sql<number>`count(*)::int`.as('people')])
        .where('tags.tenant_id', '=', w.tenantId)
        .groupBy('tags.name')
        .orderBy('tags.name')
        .execute();
      return tagged.map((row: { name: string; people: number }) => `${row.name}: ${row.people}`);
    }

    it('without a rename everybody has the one tag', async () => {
      expect(await importWithRename(-1)).toEqual(['canvassers: 300']);
    });

    it('everybody in the file ends with the renamed tag', async () => {
      expect(await importWithRename(150)).toEqual(['field team: 300']);
    });

    it.each([
      ['a deadlock', '40P01'],
      ['a missing record', '23503'],
    ])('the renamed tag, list and company are kept when the next batch is run again after %s', async (_name, code) => {
      const rename = (table: 'companies' | 'lists' | 'tags', name: string) =>
        db.updateTable(table).set({ name }).where('tenant_id', '=', w.tenantId).execute();
      async function* rows(): AsyncGenerator<Row> {
        for (let k = 0; k < 200; k++) {
          if (k === 150) {
            await rename('tags', 'field team');
            await rename('lists', 'Spring list');
            await rename('companies', 'Acme Inc');
            // The last write of the batch that follows the renames.
            vi.spyOn(ImportsRepo.prototype, 'update').mockRejectedValueOnce(Object.assign(new Error('x'), { code }));
          }
          yield { first_name: 'T', email: `t${k}@example.com`, tags: 'canvassers', company: 'Acme' };
        }
      }
      expect(await importPeople(rows(), { listName: 'Door list' })).toMatchObject({ inserted: 200, errors: 0 });
      for (const [table, name] of [
        ['tags', 'field team'],
        ['lists', 'Spring list'],
        ['companies', 'Acme Inc'],
      ] as const) {
        const found = await db.selectFrom(table).select('name').where('tenant_id', '=', w.tenantId).execute();
        expect(found).toEqual([{ name }]);
      }
    });
  });

  describe('two files with people at one new address', () => {
    const at = (i: number, first_name: string): Row => ({
      first_name,
      email: `${first_name.toLowerCase()}-${i}@example.com`,
      street1: `${i} Pine St`,
      city: 'Ottawa',
      state: 'ON',
      zip: 'K1A0B1',
    });
    const householdsAt = async (street1: string): Promise<number> =>
      (
        await db
          .selectFrom('households')
          .select('id')
          .where('tenant_id', '=', w.tenantId)
          .where('street1', '=', street1)
          .execute()
      ).length;

    it('one file after the other gives one household', async () => {
      await importPeople([at(1, 'Ann')]);
      await importPeople([at(1, 'Ben')]);
      expect(await householdsAt('1 Pine St')).toBe(1);
    });

    it('at the same time give one household', async () => {
      const counts: number[] = [];
      for (let i = 2; i < 8; i++) {
        await Promise.all([importPeople([at(i, 'Ann')]), importPeople([at(i, 'Ben')])]);
        counts.push(await householdsAt(`${i} Pine St`));
      }
      expect(counts).toEqual([1, 1, 1, 1, 1, 1]);
    });

    it('a file and a public form at the same time give one household', async () => {
      const otherParts = { street_num: null, street2: null, apt: null, country: null };
      let importing: Promise<{ errors: number }> | undefined;
      await db.transaction().execute(async (trx: Transaction<Models>) => {
        await findOrCreateSubmittedAddressHousehold(trx, {
          tenant_id: w.tenantId,
          campaign_id: w.campaignId,
          user_id: w.userId,
          address: { ...otherParts, street1: '9 Pine St', city: 'Ottawa', state: 'ON', zip: 'K1A0B1' },
        });
        const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
        // The form has not been saved yet. The import must wait for it.
        let finished = false;
        importing = importPeople([at(9, 'Ann')]).finally(() => (finished = true));
        await vi.waitFor(async () => {
          expect(finished || (await connectionsWaitingFor(rows[0]?.pid ?? 0)) > 0).toBe(true);
        }, 8000);
      });
      expect(await importing).toMatchObject({ errors: 0 });
      expect(await householdsAt('9 Pine St')).toBe(1);
    });
  });

  describe('the other importers', () => {
    const newImport = async (source: string): Promise<string> => {
      const { id } = await db
        .insertInto('data_imports')
        .values({ ...by(), file_name: 'rows.csv', source, row_count: 0, status: 'processing' })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(id);
    };
    const importHouseholds = async (rows: Iterable<Row> | AsyncIterable<Row>, tags: string[] = []) =>
      new HouseholdsController().processImportRows(
        await newImport('households'),
        w.tenantId,
        w.userId,
        w.campaignId,
        tags,
        0,
        rows,
      );
    const streets = (): Row[] =>
      Array.from({ length: 50 }, (_, k) => ({ street1: `${k + 1} Birch St`, city: 'Ottawa' }));
    const cancelled = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });

    it('two household files with the same new addresses create each household once', async () => {
      const results = await Promise.all([importHouseholds(streets()), importHouseholds(streets().reverse())]);
      expect(results.map((r) => r.errors)).toEqual([0, 0]);
      expect(results[0].inserted + results[1].inserted).toBe(50);
    });

    it('a household file and a people file with the same new addresses create each household once', async () => {
      const people = streets().map((row, k) => ({ ...row, first_name: 'Ann', email: `ann-${k}@example.com` }));
      await Promise.all([importHouseholds(streets()), importPeople(people.reverse())]);
      const found = await db
        .selectFrom('households')
        .select('id')
        .where('tenant_id', '=', w.tenantId)
        .where('street1', 'is not', null)
        .execute();
      expect(found).toHaveLength(50);
    });

    it('households all get a tag that is renamed while the file is read', async () => {
      async function* rows(): AsyncGenerator<Row> {
        for (let k = 0; k < 300; k++) {
          if (k === 150) {
            const tag = await db
              .selectFrom('tags')
              .select('id')
              .where('tenant_id', '=', w.tenantId)
              .executeTakeFirstOrThrow();
            await new TagsController().renameTag(String(tag.id), 'east side', w.auth);
          }
          // Also when the batch after the rename is run again.
          if (k === 250) vi.spyOn(ImportsRepo.prototype, 'update').mockRejectedValueOnce(cancelled());
          yield { street1: `${k + 1} Ash St`, city: 'Ottawa' };
        }
      }
      expect(await importHouseholds(rows(), ['North'])).toMatchObject({ inserted: 300, errors: 0 });
      const names = await db.selectFrom('tags').select('name').where('tenant_id', '=', w.tenantId).execute();
      expect(names).toEqual([{ name: 'east side' }]);
    });

    it('a cancelled batch of companies is saved once', async () => {
      const update = vi.spyOn(ImportsRepo.prototype, 'update').mockRejectedValueOnce(cancelled());
      const rows = [{ name: 'Acme' }, { name: 'Birch Ltd' }];
      const result = await new CompaniesController().processImportRows(
        await newImport('companies'),
        w.tenantId,
        w.userId,
        0,
        rows,
      );
      expect(update).toHaveBeenCalled();
      expect(result).toMatchObject({ inserted: 2, errors: 0 });
      const found = await db.selectFrom('companies').select('id').where('tenant_id', '=', w.tenantId).execute();
      expect(found).toHaveLength(2);
    });

    it('a cancelled batch of tasks is saved once', async () => {
      const update = vi.spyOn(ImportsRepo.prototype, 'update').mockRejectedValueOnce(cancelled());
      const result = await new TasksController().processImportRows(await newImport('tasks'), w.tenantId, w.userId, 0, [
        { name: 'Call Ann' },
        { name: 'Call Ben' },
      ]);
      expect(update).toHaveBeenCalled();
      expect(result).toMatchObject({ inserted: 2, errors: 0 });
      const found = await db.selectFrom('tasks').select('id').where('tenant_id', '=', w.tenantId).execute();
      expect(found).toHaveLength(2);
    });
  });
});
