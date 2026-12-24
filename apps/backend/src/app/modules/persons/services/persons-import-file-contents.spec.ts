import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../jobs/handlers/import-verification', () => ({
  runImportEmailVerification: vi.fn(async () => null),
}));

import { BaseRepository } from '../../../lib/base.repo';
import { handleImportCsvJob } from '../../../jobs/handlers/import.handlers';
import type { JobPayloadOf } from '../../../lib/jobs/job-payloads';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { StorageService } from '../../../lib/storage.service';

/**
 * What the `import_csv` job stores for files that people really have: saved by Excel on Windows, with
 * one email address for two people, with words for a task status that are not ours, or with an
 * extension behind a phone number. Runs against real Postgres.
 */

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

function mockBlob(buffer: Buffer): void {
  vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(async () => ({
    stream: Readable.from([Buffer.from(buffer)]),
    contentLength: buffer.length,
  }));
}

describe('what an import stores', () => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let importId: string;

  function payload(overrides: Partial<JobPayloadOf<'import_csv'>> = {}): JobPayloadOf<'import_csv'> {
    return {
      type: 'import_csv',
      import_id: importId,
      tenant_id: tenantId,
      user_id: userId,
      source: 'persons',
      storage_key: `imports/source/${tenantId}/contents.csv`,
      mapping: { '0': 'first_name', '1': 'last_name', '2': 'email' },
      campaign_id: campaignId,
      tags: [],
      file_name: 'contents.csv',
      duplicate_decision: 'merge',
      list_name: null,
      ...overrides,
    };
  }

  const record = () =>
    db
      .selectFrom('data_imports')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', importId)
      .executeTakeFirstOrThrow();

  const people = () =>
    db
      .selectFrom('persons')
      .select(['first_name', 'last_name', 'email', 'mobile'])
      .where('tenant_id', '=', tenantId)
      .orderBy('id')
      .execute();

  const reasonsOf = (row: { skip_reasons: unknown }): { row: number; reason: string }[] =>
    Array.isArray(row.skip_reasons) ? (row.skip_reasons as { row: number; reason: string }[]) : [];

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await db.insertInto('tenants').values({ id: tenantId, name: 'Import Contents' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `import-contents-${userId}@example.com`,
        first_name: 'Import',
        last_name: 'User',
        verified: true,
        role: 'admin',
        password: 'x',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const campaign = await db
      .insertInto('campaigns')
      .values({
        tenant_id: tenantId,
        name: 'Import Contents',
        admin_id: userId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    campaignId = String(campaign.id);
    const row = await db
      .insertInto('data_imports')
      .values({
        tenant_id: tenantId,
        file_name: 'contents.csv',
        source: 'persons',
        row_count: 0,
        status: 'processing',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    importId = String(row.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const table of [
      'map_peoples_tags',
      'map_lists_persons',
      'lists',
      'persons',
      'tasks',
      'companies',
      'households',
      'tags',
      'user_activity',
      'background_jobs',
      'data_imports',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('letters with accents', () => {
    const csv = 'First,Last,Email\nJosé,Bélanger,jose@example.com\n';

    it('a UTF-8 file keeps them', async () => {
      mockBlob(Buffer.from(csv, 'utf8'));
      await handleImportCsvJob(payload(), db);
      expect((await people()).map((p) => `${p.first_name} ${p.last_name}`)).toEqual(['José Bélanger']);
    });

    it('a file that Excel saved as "CSV (Comma delimited)" keeps them too', async () => {
      mockBlob(Buffer.from(csv, 'latin1'));
      await handleImportCsvJob(payload(), db);
      expect((await people()).map((p) => `${p.first_name} ${p.last_name}`)).toEqual(['José Bélanger']);
    });
  });

  it('keeps the curly apostrophe that Windows programs write', async () => {
    // 0x92 is the curly apostrophe of Windows-1252. Latin-1 has a control character there.
    mockBlob(
      Buffer.concat([Buffer.from('First,Last,Email\nPat,O', 'latin1'), Buffer.from([0x92]), Buffer.from('Neil,\n')]),
    );
    await handleImportCsvJob(payload(), db);
    expect((await people())[0]?.last_name).toBe('O\u2019Neil');
  });

  describe('two rows of one file with the same email address', () => {
    /** Ann on row 1 and Bob on row `gap + 2`, both with one address, other people between them. */
    const file = (gap: number): Buffer => {
      const between = Array.from({ length: gap }, (_, i) => `P${i},Between,p${i}@example.com`);
      return Buffer.from(
        ['First,Last,Email', 'Ann,Lee,home@example.com', ...between, 'Bob,Lee,home@example.com', ''].join('\n'),
        'utf8',
      );
    };
    const bobStored = async () => (await people()).some((p) => p.first_name === 'Bob');

    it('"import as new anyway" adds the second person when 100 rows lie between them', async () => {
      mockBlob(file(100));
      await handleImportCsvJob(payload({ duplicate_decision: 'import_new' }), db);
      expect(await bobStored()).toBe(true);
    });

    it('"import as new anyway" adds the second person when the rows follow each other', async () => {
      mockBlob(file(0));
      await handleImportCsvJob(payload({ duplicate_decision: 'import_new' }), db);
      expect(await bobStored()).toBe(true);
    });

    it.each([0, 100])('"skip" leaves the second person out and names the row, with %i rows between', async (gap) => {
      mockBlob(file(gap));
      await handleImportCsvJob(payload({ duplicate_decision: 'skip' }), db);
      expect(await bobStored()).toBe(false);
      const row = await record();
      expect(Number(row.skipped_count)).toBe(1);
      expect(reasonsOf(row).map((r) => r.row)).toEqual([gap + 2]);
    });

    it.each([0, 100])('"merge" says that the second person was not added, with %i rows between', async (gap) => {
      mockBlob(file(gap));
      await handleImportCsvJob(payload(), db);
      expect(await bobStored()).toBe(false);
      const row = await record();
      expect({ merged: Number(row.merged_count), skipped: Number(row.skipped_count) }).toEqual({
        merged: 1,
        skipped: 0,
      });
      expect(reasonsOf(row)).toEqual([
        {
          row: gap + 2,
          email: 'home@example.com',
          reason:
            'Same email address as an earlier row in this file, so this row was merged into Ann Lee. Bob Lee was not added as a separate person',
        },
      ]);
    });

    it('"merge" gives the one person the tags, the list and the address of both rows', async () => {
      const text =
        'First,Last,Email,Tags,Street,City\nAnn,Lee,ann@example.com,red,,\n,,ANN@example.com,blue,1 Elm St,Ottawa\n';
      mockBlob(Buffer.from(text, 'utf8'));
      const mapping = { '0': 'first_name', '1': 'last_name', '2': 'email', '3': 'tags', '4': 'street1', '5': 'city' };
      await handleImportCsvJob(payload({ mapping, list_name: 'Everyone' }), db);
      const stored = await db
        .selectFrom('persons')
        .innerJoin('households', 'households.id', 'persons.household_id')
        .select(['persons.id', 'persons.first_name', 'households.street1', 'households.city'])
        .where('persons.tenant_id', '=', tenantId)
        .execute();
      expect(stored).toMatchObject([{ first_name: 'Ann', street1: '1 Elm St', city: 'Ottawa' }]);
      const tags = await db
        .selectFrom('map_peoples_tags')
        .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
        .select('tags.name')
        .where('map_peoples_tags.tenant_id', '=', tenantId)
        .orderBy('tags.name')
        .execute();
      expect(tags.map((t) => t.name)).toEqual(['blue', 'red']);
      const members = await db
        .selectFrom('map_lists_persons')
        .select('person_id')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(members).toHaveLength(1);
      expect(reasonsOf(await record())).toEqual([]);
    });

    /** The second row holds the last name that the first row lacks. */
    const halves = (gap: number): Buffer => {
      const between = Array.from({ length: gap }, (_, i) => `P${i},Between,p${i}@example.com`);
      return Buffer.from(
        ['First,Last,Email', 'Ann,,ann@example.com', ...between, 'Ann,Lee,ann@example.com', ''].join('\n'),
        'utf8',
      );
    };
    const annLastName = async () => (await people()).find((p) => p.first_name === 'Ann')?.last_name;

    it('"merge" fills the blank last name when 100 rows lie between them', async () => {
      mockBlob(halves(100));
      await handleImportCsvJob(payload(), db);
      expect(await annLastName()).toBe('Lee');
    });

    it('"merge" fills the blank last name when the rows follow each other', async () => {
      mockBlob(halves(0));
      await handleImportCsvJob(payload(), db);
      expect(await annLastName()).toBe('Lee');
    });
  });

  describe('the skipped count', () => {
    const long = 'x'.repeat(300);

    it('one refused row beside one good row is counted', async () => {
      mockBlob(Buffer.from(`First,Last,Email\n${long},A,a@example.com\nAda,B,b@example.com\n`, 'utf8'));
      await handleImportCsvJob(payload(), db);
      const row = await record();
      expect(reasonsOf(row)).toHaveLength(1);
      expect(Number(row.skipped_count)).toBe(1);
    });

    it('a file in which every row is refused is not recorded as 0 skipped', async () => {
      mockBlob(Buffer.from(`First,Last,Email\n${long},A,a@example.com\n${long},B,b@example.com\n`, 'utf8'));
      await handleImportCsvJob(payload(), db);
      const row = await record();
      expect(reasonsOf(row)).toHaveLength(2);
      expect({ status: row.status, skipped: Number(row.skipped_count) }).toEqual({ status: 'completed', skipped: 2 });
    });
  });

  it.each([
    ['companies', 'name', 'Company'],
    ['tasks', 'name', 'Task'],
    ['households', 'city', 'City'],
  ] as const)('a %s file in which every row is refused is not recorded as 0 skipped', async (source, field, header) => {
    const long = 'x'.repeat(5000);
    mockBlob(Buffer.from(`${header}\n${long}\n${long}\n`, 'utf8'));
    await handleImportCsvJob(payload({ source, mapping: { '0': field } }), db);
    const row = await record();
    expect(reasonsOf(row)).toHaveLength(2);
    expect({ status: row.status, skipped: Number(row.skipped_count) }).toEqual({ status: 'completed', skipped: 2 });
  });

  describe('a task status that is not one of ours', () => {
    const tasks = () =>
      db.selectFrom('tasks').select(['name', 'status', 'priority']).where('tenant_id', '=', tenantId).execute();
    const mapping = { '0': 'name', '1': 'status', '2': 'priority', '3': 'due_at' };

    it('a due date that cannot be read is named in the reasons', async () => {
      mockBlob(Buffer.from('Task,Status,Priority,Due\nCall Ada,Done,High,someday\n', 'utf8'));
      await handleImportCsvJob(payload({ source: 'tasks', mapping }), db);
      expect(await tasks()).toMatchObject([{ status: 'done', priority: 'high' }]);
      expect(reasonsOf(await record())).toHaveLength(1);
    });

    it('reads the usual words of other products', async () => {
      const statuses = {
        Completed: 'done',
        Complete: 'done',
        Closed: 'done',
        Open: 'todo',
        'Not started': 'todo',
        'In Progress': 'in_progress',
      };
      const rows = Object.keys(statuses).map((word) => `${word},${word}`);
      mockBlob(Buffer.from(`Task,Status\n${rows.join('\n')}\n`, 'utf8'));
      await handleImportCsvJob(payload({ source: 'tasks', mapping: { '0': 'name', '1': 'status' } }), db);
      // By name: the database gives the rows in no fixed order.
      expect(Object.fromEntries((await tasks()).map((t) => [t.name, t.status]))).toEqual(statuses);
      expect(reasonsOf(await record())).toEqual([]);
    });

    it('names the row when the status or the priority is not known', async () => {
      mockBlob(Buffer.from('Task,Status,Priority,Due\nCall Ada,Blocked,Critical,\n', 'utf8'));
      await handleImportCsvJob(payload({ source: 'tasks', mapping }), db);
      expect(await tasks()).toMatchObject([{ status: 'todo', priority: null }]);
      expect(reasonsOf(await record()).map((r) => r.reason)).toEqual([
        'Row 1: "Blocked" is not a task status; the task was imported as To do',
        'Row 1: "Critical" is not a task priority; the task was imported without a priority',
      ]);
    });
  });

  describe('phone cells', () => {
    const storedMobile = async (cell: string): Promise<string | null | undefined> => {
      mockBlob(Buffer.from(`First,Mobile\nAda,"${cell}"\n`, 'utf8'));
      await handleImportCsvJob(payload({ mapping: { '0': 'first_name', '1': 'mobile' } }), db);
      return (await people())[0]?.mobile;
    };

    it.each([
      ['an extension', '613-555-0101 ext. 22'],
      ['a short extension', '613-555-0101 x22'],
      ['two numbers', '613-555-0101 / 613-555-0102'],
      ['two numbers with only a space between', '613-555-0101 613-555-0102'],
    ])('keep %s as it is in the file, like the person form does', async (_what, cell) => {
      expect(await storedMobile(cell)).toBe(cell);
    });

    it.each([
      ['(613) 555-0101', '6135550101'],
      ['+1 613.555.0101', '+16135550101'],
    ])('store the ordinary number %s as digits', async (cell, stored) => {
      expect(await storedMobile(cell)).toBe(stored);
    });

    it('store nothing for a cell without a number', async () => {
      expect((await storedMobile('n/a')) || null).toBeNull();
    });
  });
});
