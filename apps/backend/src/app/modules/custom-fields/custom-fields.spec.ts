import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../jobs/handlers/import-verification', () => ({
  runImportEmailVerification: vi.fn(async () => null),
}));

import {
  CUSTOM_FIELD_LIMIT,
  GRID_FILTER_OPERATORS,
  csvFromCells,
  customFieldFilter,
  customFieldKey,
  type AddCustomFieldType,
  type CustomField,
  type UpdatePersonsType,
} from '../../../../../../libs/common/src';
import { handleExportCsv } from '../../jobs/handlers/export.handlers';
import { handleImportCsvJob } from '../../jobs/handlers/import.handlers';
import { BaseRepository } from '../../lib/base.repo';
import type { JobPayloadOf } from '../../lib/jobs/job-payloads';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { removeMergeWorkspace, seedMergeWorkspace, type MergeWorkspace } from '../../lib/test-utils/merge-workspace';
import { exportFilterProblem } from '../exports/export-filters';
import { peopleMeetingConditions } from '../workflows/enrollment-conditions';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { PersonsService } from '../persons/services/persons.service';
import { CustomFieldsController } from './controller';

/** The fields an organization adds to its people, from the settings page to every place that shows a value. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the untyped db handle
const db: any = BaseRepository.dbInstance;
const fields = new CustomFieldsController();
const persons = new PersonsService();
const repo = new PersonsRepo();

describe('custom fields', () => {
  let ws: MergeWorkspace;
  let uploaded: string;

  beforeEach(async () => {
    ws = await seedMergeWorkspace();
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of ['lists', 'data_exports', 'data_imports', 'notifications']) {
      await db.deleteFrom(table).where('tenant_id', '=', ws.tenantId).execute();
    }
    await db.deleteFrom('custom_fields').where('tenant_id', '=', ws.tenantId).execute();
    await removeMergeWorkspace(ws);
  });

  const add = async (name: string, field_type: AddCustomFieldType['field_type'], choices?: string[]): Promise<string> =>
    (await fields.add({ name, field_type, ...(choices ? { choices } : {}) }, ws.auth)).id;

  const addPerson = async (first_name: string, custom_fields: Record<string, unknown> = {}): Promise<string> => {
    const person = await persons.addPerson({ first_name, custom_fields } as UpdatePersonsType, ws.auth);
    return String(person?.id);
  };
  const stored = async (id: string): Promise<Record<string, unknown>> =>
    (await db.selectFrom('persons').select('custom_fields').where('id', '=', id).executeTakeFirstOrThrow())
      .custom_fields;
  const save = (id: string, custom_fields: Record<string, unknown>): Promise<unknown> =>
    persons.updatePerson(id, { custom_fields } as UpdatePersonsType, ws.auth);

  const read = async (options: Record<string, unknown>, fullScan = false): Promise<string[]> => {
    const { rows } = await repo.getAllWithAddress({
      tenant_id: ws.tenantId,
      options: options as never,
      ...(fullScan ? { fullScan: { afterId: null } } : {}),
    });
    return rows.map((row) => String(row['first_name']));
  };
  const rule = (field: string, op: string, value?: unknown): Record<string, unknown> => ({
    advancedFilterModel: {
      kind: 'group',
      id: 'g',
      conjunction: 'AND',
      rules: [{ kind: 'rule', id: 'r', field, op, value }],
    },
  });

  describe('the definitions', () => {
    it('allows the 20th field, refuses the 21st, and allows one again after a deletion', async () => {
      const ids: string[] = [];
      for (let n = 1; n <= CUSTOM_FIELD_LIMIT; n += 1) ids.push(await add(`Field ${n}`, 'text'));
      expect(CUSTOM_FIELD_LIMIT).toBe(20);
      await expect(add('One more', 'text')).rejects.toThrow(/at most 20/);
      await fields.delete(ids[0] ?? '', ws.auth);
      await add('One more', 'text');
      expect(await fields.list(ws.auth)).toHaveLength(20);
    });

    it('does not go over the limit when two fields are added at the same moment', async () => {
      for (let n = 1; n < CUSTOM_FIELD_LIMIT; n += 1) await add(`Field ${n}`, 'text');
      const results = await Promise.allSettled([add('A', 'text'), add('B', 'text')]);
      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(await fields.list(ws.auth)).toHaveLength(20);
    });

    it('is not limited by plan', async () => {
      await db.updateTable('tenants').set({ subscription_plan: 'free' }).where('id', '=', ws.tenantId).execute();
      await expect(add('Shirt size', 'text')).resolves.toBeTruthy();
    });

    it('refuses a name in use, in any case, for a new field and for a rename', async () => {
      await add('Shirt size', 'text');
      const other = await add('Hat size', 'text');
      await expect(add('SHIRT SIZE', 'text')).rejects.toThrow(/already have a field/);
      await expect(fields.update({ id: other, name: 'shirt Size' }, ws.auth)).rejects.toThrow(/already have a field/);
      await fields.update({ id: other, name: 'HAT size' }, ws.auth);
      expect((await fields.list(ws.auth)).map(({ name }) => name)).toEqual(['Shirt size', 'HAT size']);
    });

    it('stores a new order, and refuses one that misses a field', async () => {
      const [a, b] = [await add('A', 'text'), await add('B', 'text')];
      await fields.reorder([b, a], ws.auth);
      expect((await fields.list(ws.auth)).map(({ name }) => name)).toEqual(['B', 'A']);
      await expect(fields.reorder([a], ws.auth)).rejects.toThrow(/changed since/);
      await expect(fields.reorder([a, a], ws.auth)).rejects.toThrow(/changed since/);
    });

    it('adds choices to a dropdown, and removes only a choice that nobody has', async () => {
      const size = await add('Size', 'choice', ['S', 'M', 'L']);
      await addPerson('Ada', { [size]: 'M' });
      await fields.update({ id: size, name: 'Size', choices: ['S', 'M', 'XL'] }, ws.auth);
      await expect(fields.update({ id: size, name: 'Size', choices: ['S'] }, ws.auth)).rejects.toThrow(
        /one person still has it/,
      );
      expect((await fields.list(ws.auth))[0]?.choices).toEqual(['S', 'M', 'XL']);
    });

    it('deletes a field with its values, and leaves the other values', async () => {
      const [gone, kept] = [await add('Gone', 'text'), await add('Kept', 'text')];
      const ada = await addPerson('Ada', { [gone]: 'x', [kept]: 'y' });
      expect(await fields.usesOf(gone, ws.auth)).toEqual({ lists: [], automations: [], people: 1 });
      await fields.delete(gone, ws.auth);
      expect(await stored(ada)).toEqual({ [kept]: 'y' });
    });

    it('refuses to delete a field that an automation uses, and an automation reads the value', async () => {
      const size = await add('Size', 'choice', ['S', 'M']);
      const [ada, bo] = [await addPerson('Ada', { [size]: 'M' }), await addPerson('Bo', { [size]: 'S' })];
      const { advancedFilterModel: conditions } = rule(customFieldKey(size), 'equals', 'M');
      const workflow = { conditions, conditions_campaign_id: null };
      const people = await db.selectFrom('persons').selectAll().where('id', 'in', [ada, bo]).execute();
      expect([...(await peopleMeetingConditions(workflow, ws.tenantId, people))]).toEqual([ada]);

      await db
        .insertInto('workflows')
        .values({
          tenant_id: ws.tenantId,
          name: 'Order shirts',
          trigger_type: 'manual',
          status: 'draft',
          conditions: JSON.stringify(conditions),
          createdby_id: ws.userId,
          updatedby_id: ws.userId,
        })
        .execute();
      await expect(fields.delete(size, ws.auth)).rejects.toThrow('used by the automation “Order shirts”');
      await db.deleteFrom('workflows').where('tenant_id', '=', ws.tenantId).execute();

      // A field that is gone has no answer, so the automation starts for nobody instead of everybody.
      const gone = rule(customFieldKey('999999'), 'equals', 'M')['advancedFilterModel'];
      expect((await peopleMeetingConditions({ ...workflow, conditions: gone }, ws.tenantId, people)).size).toBe(0);
    });

    it('refuses to delete a field that a list uses, and names the list', async () => {
      const [used, other] = [await add('Used', 'text'), await add('Other', 'text')];
      await db
        .insertInto('lists')
        .values({
          tenant_id: ws.tenantId,
          campaign_id: ws.campaignId,
          name: 'Medium shirts',
          object: 'people',
          is_dynamic: true,
          definition: JSON.stringify(rule(customFieldKey(used), 'equals', 'M')),
          createdby_id: ws.userId,
          updatedby_id: ws.userId,
        })
        .execute();
      await expect(fields.delete(used, ws.auth)).rejects.toThrow(/“Medium shirts”/);
      await fields.delete(other, ws.auth);
      expect((await fields.list(ws.auth)).map(({ name }) => name)).toEqual(['Used']);
    });
  });

  describe("another organization's fields", () => {
    it('are not listed, changed, deleted or accepted on a person', async () => {
      const mine = await add('Mine', 'text');
      const them = await seedMergeWorkspace();
      try {
        expect(await fields.list(them.auth)).toEqual([]);
        await expect(fields.update({ id: mine, name: 'Taken' }, them.auth)).rejects.toThrow(/no longer exists/);
        await expect(fields.delete(mine, them.auth)).rejects.toThrow(/no longer exists/);
        await expect(
          persons.addPerson({ first_name: 'Eve', custom_fields: { [mine]: 'x' } } as UpdatePersonsType, them.auth),
        ).rejects.toThrow(/was deleted/);
        expect((await fields.list(ws.auth)).map(({ name }) => name)).toEqual(['Mine']);
      } finally {
        await removeMergeWorkspace(them);
      }
    });
  });

  describe('the values of a person', () => {
    it('are stored in the form of their type', async () => {
      const text = await add('T', 'text');
      const number = await add('N', 'number');
      const date = await add('D', 'date');
      const yes = await add('B', 'boolean');
      const size = await add('C', 'choice', ['Small', 'Large']);
      const sent = { [text]: ' hi ', [number]: '1,250.5', [date]: '2026-05-31', [yes]: false, [size]: 'large' };
      const id = await addPerson('Ada', sent);
      expect(await stored(id)).toEqual({
        [text]: 'hi',
        [number]: 1250.5,
        [date]: '2026-05-31',
        [yes]: false,
        [size]: 'Large',
      });
    });

    it.each([
      ['number', 'ten', /must be a number/],
      ['date', '2026-02-30', /must be a date/],
      ['boolean', 'maybe', /must be Yes or No/],
      ['choice', 'Huge', /has no choice/],
    ] as const)('refuses a %s that does not fit, and saves nothing', async (type, value, message) => {
      const id = await add('Field', type, type === 'choice' ? ['Small'] : undefined);
      const ada = await addPerson('Ada');
      await expect(save(ada, { [id]: value })).rejects.toThrow(message);
      expect(await stored(ada)).toEqual({});
    });

    it('changes only the fields that were sent, and clears one with a blank', async () => {
      const [a, b, c] = [await add('A', 'text'), await add('B', 'text'), await add('C', 'text')];
      const ada = await addPerson('Ada', { [a]: '1', [b]: '2' });
      await save(ada, { [b]: '', [c]: '3' });
      expect(await stored(ada)).toEqual({ [a]: '1', [c]: '3' });
      await persons.updatePerson(ada, { first_name: 'Adah' }, ws.auth);
      expect(await stored(ada)).toEqual({ [a]: '1', [c]: '3' });
    });

    it('are logged under the name of the field, and only when they changed', async () => {
      const [member, size] = [await add('Member', 'boolean'), await add('Size', 'text')];
      const ada = await addPerson('Ada', { [size]: 'M' });
      await save(ada, { [member]: true, [size]: 'M' });
      const { metadata } = await db
        .selectFrom('user_activity')
        .select('metadata')
        .where('tenant_id', '=', ws.tenantId)
        .where('activity', '=', 'update')
        .executeTakeFirstOrThrow();
      expect(metadata.changes).toEqual({ Member: { from: null, to: 'Yes' } });
    });

    it('of a merged person fill the blanks of the kept one', async () => {
      const [a, b] = [await add('A', 'text'), await add('B', 'boolean')];
      const kept = await addPerson('Kept', { [a]: 'mine' });
      const other = await addPerson('Other', { [a]: 'theirs', [b]: false });
      await persons.mergePersons({ target_id: kept, source_id: other }, ws.auth);
      expect(await stored(kept)).toEqual({ [a]: 'mine', [b]: false });
    });
  });

  describe('filters, rules and sorting', () => {
    /** Ada has the middle value of each type, Bo a lower one, Cy a higher one and Di none. */
    async function seedPeople(type: CustomField['field_type'], [mid, low, high]: unknown[]): Promise<string> {
      const id = await add('Field', type, type === 'choice' ? ['Large', 'Medium', 'Small'] : undefined);
      for (const [name, value] of [
        ['Ada', mid],
        ['Bo', low],
        ['Cy', high],
        ['Di', null],
      ] as const) {
        await addPerson(name, { [id]: value });
      }
      return customFieldKey(id);
    }

    const CASES = [
      ['number', [10, 9, 100.5], { equals: '10', gt: '10', lt: '10' }],
      [
        'date',
        ['2026-05-31', '2025-12-31', '2026-06-01'],
        { equals: '2026-05-31', gt: '2026-05-31', lt: '2026-05-31' },
      ],
    ] as const;

    it.each(CASES)('compares a %s by its value, as a filter and as a rule', async (type, values, wanted) => {
      const key = await seedPeople(type, [...values]);
      const expected = { equals: ['Ada'], gt: ['Cy'], lt: ['Bo'], isEmpty: ['Di'], isNotEmpty: ['Ada', 'Bo', 'Cy'] };
      const field = customFieldFilter({ id: '1', name: 'F', field_type: type, choices: [] });
      expect(GRID_FILTER_OPERATORS[field.kind].map(({ value }) => value).sort()).toEqual(Object.keys(expected).sort());
      for (const [op, people] of Object.entries(expected)) {
        const value = (wanted as Record<string, string>)[op];
        expect((await read({ filterModel: { [key]: { op, value } } })).sort(), `filter ${op}`).toEqual(people);
        expect((await read(rule(key, op, value))).sort(), `rule ${op}`).toEqual(people);
        expect((await read(rule(key, op, value), true)).sort(), `full scan ${op}`).toEqual(people);
      }
      const sorted = (sort: string): Promise<string[]> => read({ sortModel: [{ colId: key, sort }] });
      expect((await sorted('asc')).slice(0, 3)).toEqual(['Bo', 'Ada', 'Cy']);
      expect((await sorted('desc')).filter((name) => name !== 'Di')).toEqual(['Cy', 'Ada', 'Bo']);
    });

    it('sorts the ids for record navigation as it sorts the rows', async () => {
      const key = await seedPeople('number', [10, 9, 100.5]);
      const sortModel = [{ colId: key, sort: 'asc' as const }];
      const page = await repo.getAllWithAddress({ tenant_id: ws.tenantId, options: { sortModel } });
      const ids = await repo.getAllWithAddress({
        tenant_id: ws.tenantId,
        options: { sortModel },
        idsOnly: { limit: 10 },
      });
      expect(ids.rows.map((row) => row['id'])).toEqual(page.rows.map((row) => row['id']));
    });

    it('filters a dropdown and a yes-or-no field on one value', async () => {
      const size = await seedPeople('choice', ['Medium', 'Small', 'Large']);
      expect(await read({ filterModel: { [size]: { op: 'equals', value: 'Medium' } } })).toEqual(['Ada']);
      expect((await read(rule(size, 'notEquals', 'Medium'))).sort()).toEqual(['Bo', 'Cy']);
      const member = customFieldKey(await add('Member', 'boolean'));
      await addPerson('Ed', { [member.replace('custom_field_', '')]: false });
      expect(await read({ filterModel: { [member]: { op: 'equals', value: 'false' } } })).toEqual(['Ed']);
      expect(await read(rule(member, 'equals', 'true'))).toEqual([]);
    });

    it('returns each value under the key of its field, and none under another', async () => {
      const key = await seedPeople('text', ['m', 'l', 'h']);
      const { rows } = await repo.getAllWithAddress({ tenant_id: ws.tenantId, options: {} });
      expect(rows.find((row) => row['first_name'] === 'Ada')).toMatchObject({ [key]: 'm' });
      expect(rows.find((row) => row['first_name'] === 'Di')).toMatchObject({ [key]: null });
      expect(rows[0]).not.toHaveProperty('custom_fields');
    });

    it('refuses a rule or a filter on a field that was deleted, instead of matching everybody', async () => {
      const key = await seedPeople('text', ['m', 'l', 'h']);
      await fields.delete(key.replace('custom_field_', ''), ws.auth);
      await expect(read(rule(key, 'equals', 'm'))).rejects.toThrow(/was deleted/);
      await expect(read(rule(key, 'equals', 'm'), true)).rejects.toThrow(/was deleted/);
      await expect(read({ filterModel: { [key]: { op: 'equals', value: 'm' } } })).rejects.toThrow(/was deleted/);
      expect(await read({ sortModel: [{ colId: key, sort: 'asc' }] })).toHaveLength(4);
    });

    it('refuses a rule whose value is not a date', async () => {
      const key = await seedPeople('date', ['2026-05-31', '2025-12-31', '2026-06-01']);
      await expect(read(rule(key, 'lt', 'soon'))).rejects.toThrow(/not a date/);
    });
  });

  describe('a CSV import', () => {
    async function importFile(
      header: string[],
      rows: string[][],
      duplicate_decision: 'merge' | 'skip' = 'skip',
    ): Promise<{ row: number; reason: string }[]> {
      const bytes = Buffer.from(csvFromCells([header, ...rows]), 'utf8');
      vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(() =>
        Promise.resolve({ stream: Readable.from([Buffer.from(bytes)]), contentLength: bytes.length }),
      );
      const record = await db
        .insertInto('data_imports')
        .values({
          tenant_id: ws.tenantId,
          file_name: 'f.csv',
          source: 'persons',
          row_count: 0,
          status: 'processing',
          createdby_id: ws.userId,
          updatedby_id: ws.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await handleImportCsvJob(
        {
          type: 'import_csv',
          import_id: String(record.id),
          tenant_id: ws.tenantId,
          user_id: ws.userId,
          source: 'persons',
          storage_key: 'imports/source/f.csv',
          mapping: Object.fromEntries(header.map((name, i) => [String(i), name])),
          campaign_id: ws.campaignId,
          tags: [],
          file_name: 'f.csv',
          duplicate_decision,
          list_name: null,
        } as JobPayloadOf<'import_csv'>,
        db,
      );
      const { skip_reasons } = await db
        .selectFrom('data_imports')
        .select('skip_reasons')
        .where('id', '=', record.id)
        .executeTakeFirstOrThrow();
      return skip_reasons ?? [];
    }
    const valuesOf = async (first_name: string): Promise<Record<string, unknown>> =>
      (
        await db
          .selectFrom('persons')
          .select('custom_fields')
          .where('tenant_id', '=', ws.tenantId)
          .where('first_name', '=', first_name)
          .executeTakeFirstOrThrow()
      ).custom_fields;

    it('stores the values that fit, and imports the person without the ones that do not', async () => {
      const [joined, shirts] = [await add('Joined', 'date'), await add('Shirts', 'number')];
      const reasons = await importFile(
        ['first_name', customFieldKey(joined), customFieldKey(shirts)],
        [
          ['Ada', '2026-05-31', '2'],
          ['Bo', '31/05/2026', '3'],
        ],
      );
      expect(await valuesOf('Ada')).toEqual({ [joined]: '2026-05-31', [shirts]: 2 });
      expect(await valuesOf('Bo')).toEqual({ [shirts]: 3 });
      expect(reasons).toEqual([
        expect.objectContaining({ row: 2, reason: expect.stringMatching(/^Imported without: Joined must be a date/) }),
      ]);
    });

    it('fills blanks of a matched person and replaces nothing, also between two rows of the file', async () => {
      const [a, b, c] = [await add('A', 'text'), await add('B', 'text'), await add('C', 'text')];
      const email = `ada-${ws.tenantId}@example.com`;
      await persons.addPerson(
        { first_name: 'Ada', email, custom_fields: { [a]: 'old' } } as UpdatePersonsType,
        ws.auth,
      );
      const header = ['first_name', 'email', customFieldKey(a), customFieldKey(b), customFieldKey(c)];
      await importFile(header, [['Ada', email, 'new', 'filled', '']], 'merge');
      expect(await valuesOf('Ada')).toEqual({ [a]: 'old', [b]: 'filled' });

      const other = `bo-${ws.tenantId}@example.com`;
      const rows = [
        ['Bo', other, 'first', '', ''],
        ['Bo', other, 'second', '', 'later'],
      ];
      await importFile(header, rows, 'merge');
      expect(await valuesOf('Bo')).toEqual({ [a]: 'first', [c]: 'later' });
    });
  });

  describe('a CSV export', () => {
    async function exportPeople(columns: string[] | null, options: Record<string, unknown> = {}): Promise<string[]> {
      uploaded = '';
      vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
        async (_key: string, stream: Readable): Promise<void> => {
          for await (const chunk of stream) uploaded += String(chunk);
        },
      );
      vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
      const row = await db
        .insertInto('data_exports')
        .values({
          tenant_id: ws.tenantId,
          user_id: ws.userId,
          entity: 'persons',
          file_name: 'x.csv',
          status: 'pending',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await handleExportCsv(
        {
          type: 'export_csv',
          export_id: String(row.id),
          tenant_id: ws.tenantId,
          user_id: ws.userId,
          entity: 'persons',
          table: 'persons',
          options,
          columns,
          file_name: 'x.csv',
        },
        db,
      );
      return uploaded
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .filter(Boolean);
    }

    it('heads the chosen fields with their names, in the chosen order, and leaves out a deleted one', async () => {
      const [member, notes, gone] = [
        await add('Member', 'boolean'),
        await add('notes', 'text'),
        await add('X', 'text'),
      ];
      await addPerson('Ada', { [member]: true, [notes]: 'n' });
      await fields.delete(gone, ws.auth);
      const columns = [customFieldKey(member), 'first_name', customFieldKey(gone), customFieldKey(notes)];
      expect(await exportPeople(columns)).toEqual(['Member,first_name,notes (2)', 'Yes,Ada,n']);
    });

    it('has every custom field when no columns are chosen', async () => {
      const shirts = await add('Shirts', 'number');
      await addPerson('Ada', { [shirts]: 2 });
      const [header, row] = await exportPeople(null);
      expect(header?.endsWith(',Shirts')).toBe(true);
      expect(row?.endsWith(',2')).toBe(true);
    });

    it('holds the rows that a filter on a custom field matches, and sorts by one', async () => {
      const shirts = await add('Shirts', 'number');
      const key = customFieldKey(shirts);
      for (const [name, value] of [
        ['Ada', 10],
        ['Bo', 9],
      ] as const)
        await addPerson(name, { [shirts]: value });
      const filterModel = { [key]: { op: 'gt', value: '9' } };
      expect(await exportPeople(['first_name'], { filterModel })).toEqual(['first_name', 'Ada']);
      const sortModel = [{ colId: key, sort: 'asc' }];
      expect(await exportPeople(['first_name'], { sortModel })).toEqual(['first_name', 'Bo', 'Ada']);
    });

    it('is refused for a filter on a field that does not exist', async () => {
      const filterModel = { [customFieldKey('999999999')]: { op: 'equals', value: 'x' } };
      expect(await exportFilterProblem(db, ws.tenantId, 'persons', { filterModel })).toMatch(/cannot apply/);
    });
  });
});
