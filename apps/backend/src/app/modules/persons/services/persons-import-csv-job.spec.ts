import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Fail-open DNS verification is unit-tested in import-verification.spec.ts; stubbed here so
// these job-level tests never resolve DNS.
vi.mock('../../../jobs/handlers/import-verification', () => ({
  runImportEmailVerification: vi.fn(async () => null),
}));

import { BaseRepository } from '../../../lib/base.repo';
import { IMPORT_ROWS_FAILED_MESSAGE } from '../../../lib/failure-text';
import { handleImportCsvJob } from '../../../jobs/handlers/import.handlers';
import type { JobPayloadOf } from '../../../lib/jobs/job-payloads';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { StorageService } from '../../../lib/storage.service';
import { signUploadHandle } from '../../../lib/signed-download';
import { ListsRepo } from '../../lists/repositories/lists.repo';
import { CurrentCampaignService } from '../../settings/services/current-campaign.service';
import { PersonsService } from './persons.service';

/**
 * End-to-end `import_csv` job runs against real Postgres, pinning the defect classes the import
 * redesign fixed:
 *
 *  - The "add everyone to a NEW list" option used to fail silently for months: the lists insert
 *    violated NOT NULL campaign_id and a broad catch swallowed it, so the import reported clean
 *    success with no list. The first test proves the list now really EXISTS (campaign-scoped)
 *    with exactly the imported persons as members; the second proves that when the list write
 *    fails, the failure is LOUD — the chunk's rows are recorded as errors with per-row reasons
 *    and an error message, never a clean success.
 *  - Skipped rows used to be counted without an explanation. The mixed-causes test asserts the
 *    invariant that `data_imports.skipped_count` equals the number of recorded skip_reasons
 *    entries (under the 500-reason cap), with each reason naming its row.
 *  - A phone-only row used to make the whole 100-row chunk roll back (its household_id came out
 *    empty — NOT NULL violation); the first test includes such a row and asserts zero errors.
 */

// This file commits `pending` background_jobs rows (batched trigger jobs and, potentially, the
// usage-limit check). No queue lock is needed for them: the three spec files that read the queue
// globally insert their own rows in a high priority band, so `claimNextPendingJob` never prefers
// a row this file left behind. Everything this file reads back is scoped to its own tenant_id.

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

type StoredSkipReason = { row: number; email?: string; reason: string };

function reasonsOf(record: Record<string, unknown>): StoredSkipReason[] {
  const raw = record['skip_reasons'];
  return Array.isArray(raw) ? (raw as StoredSkipReason[]) : [];
}

/**
 * The counted-but-unexplained invariant: every counted skip and every counted error row has a
 * recorded reason naming it, so skipped_count + error_count === skip_reasons.length whenever the
 * totals are under the 500-reason cap.
 */
function expectCountsMatchReasons(record: Record<string, unknown>): void {
  const counted = Number(record['skipped_count']) + Number(record['error_count']);
  if (counted < 500) {
    expect(reasonsOf(record)).toHaveLength(counted);
  }
}

/** downloadStream mock: a fresh in-memory stream per call (the handler downloads twice). */
function mockCsvBlob(text: string): void {
  const buffer = Buffer.from(text, 'utf8');
  vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(async () => ({
    stream: Readable.from([Buffer.from(buffer)]),
    contentLength: buffer.length,
  }));
}

describe('import_csv job: list creation and skip accounting against real Postgres', () => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let importId: string;

  function csvPayload(overrides: Partial<JobPayloadOf<'import_csv'>> = {}): JobPayloadOf<'import_csv'> {
    return {
      type: 'import_csv',
      import_id: importId,
      tenant_id: tenantId,
      user_id: userId,
      source: 'persons',
      storage_key: `imports/source/${tenantId}/job-test.csv`,
      mapping: { '0': 'first_name', '1': 'email' },
      campaign_id: campaignId,
      tags: [],
      file_name: 'job-test.csv',
      duplicate_decision: 'skip',
      list_name: null,
      ...overrides,
    };
  }

  async function importRecord(): Promise<Record<string, unknown>> {
    return await db
      .selectFrom('data_imports')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', importId)
      .executeTakeFirstOrThrow();
  }

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();

    // The completed-import summary email must never leave the test process.
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);

    await db.insertInto('tenants').values({ id: tenantId, name: 'Import Job Test Tenant' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `organizer-${userId}@example.com`,
        first_name: 'Organizer',
        last_name: 'Person',
        verified: true,
        role: 'admin',
        password: 'argon2id$not-a-real-hash',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const campaign = await db
      .insertInto('campaigns')
      .values({
        tenant_id: tenantId,
        name: 'Import Job Campaign',
        admin_id: userId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    campaignId = String(campaign.id);
    const dataImport = await db
      .insertInto('data_imports')
      .values({
        tenant_id: tenantId,
        file_name: 'job-test.csv',
        source: 'persons',
        row_count: 0,
        status: 'processing',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    importId = String(dataImport.id);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('map_lists_persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('lists').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tasks').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('companies').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('household_districts').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('boundary_sets').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tags').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('data_imports').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('creates the named list scoped to the campaign, with exactly the imported persons as members', async () => {
    // Three rows, one of them phone-only (no email, no address): before fa72342e a phone-only
    // row voided its household_id and the NOT NULL violation rolled back the whole chunk.
    mockCsvBlob('First,Email,HomePhone\nAda,ada@example.com,\nBob,bob@example.com,\nPhoneOnly,,555-0100\n');

    await handleImportCsvJob(
      csvPayload({
        mapping: { '0': 'first_name', '1': 'email', '2': 'home_phone' },
        list_name: 'Knock Weekend',
      }),
      db,
    );

    // The import reports full success — including the phone-only row's chunk.
    const record = await importRecord();
    expect(record['status']).toBe('completed');
    expect(Number(record['inserted_count'])).toBe(3);
    expect(Number(record['error_count'])).toBe(0);
    expect(Number(record['skipped_count'])).toBe(0);
    expectCountsMatchReasons(record);

    // The list EXISTS, campaign-scoped — this insert is the one that silently violated
    // NOT NULL campaign_id for months.
    const list = await db
      .selectFrom('lists')
      .select(['id', 'name', 'campaign_id', 'object', 'is_dynamic'])
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    expect(list.name).toBe('Knock Weekend');
    expect(String(list.campaign_id)).toBe(campaignId);
    expect(list.object).toBe('people');
    expect(list.is_dynamic).toBe(false);

    // Membership equals the inserted persons — everyone, including the phone-only person.
    const persons = await db
      .selectFrom('persons')
      .select(['id', 'first_name', 'household_id', 'home_phone'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(persons).toHaveLength(3);
    const phoneOnly = persons.find((p) => p.first_name === 'PhoneOnly');
    expect(phoneOnly).toBeDefined();
    expect(String(phoneOnly?.household_id ?? '')).not.toBe('');
    expect(phoneOnly?.home_phone).toBe('5550100');

    const members = await db
      .selectFrom('map_lists_persons')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .where('list_id', '=', String(list.id))
      .execute();
    expect(new Set(members.map((m) => String(m.person_id)))).toEqual(new Set(persons.map((p) => String(p.id))));
  });

  it('a failed list write is loud: the chunk rows become named errors, never a clean success', async () => {
    mockCsvBlob('First,Email\nAda,ada@example.com\nBob,bob@example.com\nCyd,cyd@example.com\n');
    vi.spyOn(ListsRepo.prototype, 'add').mockImplementation(() => {
      throw new Error('simulated list write failure');
    });

    await handleImportCsvJob(csvPayload({ list_name: 'Broken List' }), db);

    // The chunk rolled back as one: no persons, no list, no memberships.
    expect(await db.selectFrom('persons').select('id').where('tenant_id', '=', tenantId).execute()).toHaveLength(0);
    expect(await db.selectFrom('lists').select('id').where('tenant_id', '=', tenantId).execute()).toHaveLength(0);
    expect(
      await db.selectFrom('map_lists_persons').select('person_id').where('tenant_id', '=', tenantId).execute(),
    ).toHaveLength(0);

    // And the import record says so, loudly — this is what used to read as a clean success.
    const record = await importRecord();
    expect(Number(record['inserted_count'])).toBe(0);
    expect(Number(record['error_count'])).toBe(3);
    expect(String(record['error_message'])).toBe(IMPORT_ROWS_FAILED_MESSAGE);
    const reasons = reasonsOf(record);
    expect(reasons).toHaveLength(3);
    expect(new Set(reasons.map((r) => r.row))).toEqual(new Set([1, 2, 3]));
    for (const reason of reasons) {
      expect(reason.reason).toMatch(/not imported.*rolled back/);
      expect(reason.reason).not.toContain('simulated');
    }
    expectCountsMatchReasons(record);
  });

  it('skipped_count equals the recorded skip reasons across mixed causes, each naming its row', async () => {
    // An existing contact for the existing-duplicate cause.
    const household = await db
      .insertInto('households')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: String(household.id),
        first_name: 'Eve',
        email: 'eve@example.com',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    // File rows: 1 validation failure (first_name over the 100-char row-schema cap), 2 Ada
    // (imported), 3 within-file duplicate of Ada, 4 duplicate of the existing Eve. The invalid row
    // comes FIRST: every later reason must still name the file's row, not the position among the
    // valid rows (records-12).
    const longName = 'x'.repeat(150);
    mockCsvBlob(
      'First,Email\n' +
        `${longName},early@example.com\n` +
        'Ada,ada@example.com\n' +
        'Bob,ada@example.com\n' +
        'Eve Again,eve@example.com\n',
    );

    await handleImportCsvJob(csvPayload(), db);

    const record = await importRecord();
    expect(record['status']).toBe('completed');
    expect(Number(record['row_count'])).toBe(4);
    expect(Number(record['inserted_count'])).toBe(1);
    expect(Number(record['error_count'])).toBe(0);

    // The invariant: every counted skip has a recorded reason.
    expect(Number(record['skipped_count'])).toBe(3);
    const reasons = reasonsOf(record);
    expect(reasons).toHaveLength(Number(record['skipped_count']));
    expectCountsMatchReasons(record);

    // And each reason names its row and its cause.
    const byRow = new Map(reasons.map((r) => [r.row, r]));
    expect([...byRow.keys()].sort((a, b) => a - b)).toEqual([1, 3, 4]);
    expect(byRow.get(1)?.reason).toContain('first_name');
    expect(byRow.get(3)?.reason).toContain('Duplicate of an earlier row in this file');
    expect(byRow.get(3)?.email).toBe('ada@example.com');
    expect(byRow.get(4)?.reason).toContain('Matches a person you already have');
    expect(byRow.get(4)?.email).toBe('eve@example.com');
  });

  /** A household; no values means the shared one for people with no address. */
  async function addHousehold(values: Record<string, unknown> = {}): Promise<string> {
    const row = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: campaignId, createdby_id: userId, updatedby_id: userId, ...values })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function addPerson(household_id: string, values: Record<string, unknown>): Promise<string> {
    const row = await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id,
        createdby_id: userId,
        updatedby_id: userId,
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function personByEmail(email: string) {
    return await db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
  }

  async function countOf(table: 'households' | 'companies' | 'persons'): Promise<number> {
    const rows = await db.selectFrom(table).select('id').where('tenant_id', '=', tenantId).execute();
    return rows.length;
  }

  async function queuedJobTypes(): Promise<string[]> {
    const rows = await db.selectFrom('background_jobs').select('payload').where('tenant_id', '=', tenantId).execute();
    return rows.map((row) => {
      const payload: any = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
      return String(payload?.type);
    });
  }

  describe('row numbers after an invalid row (records-12)', () => {
    const tooLong = 'x'.repeat(600);

    it('names the file row of a duplicate address in a households import', async () => {
      mockCsvBlob(`Street,City\n${tooLong},Springfield\n1 Main St,Springfield\n1 Main St,Springfield\n`);

      await handleImportCsvJob(csvPayload({ source: 'households', mapping: { '0': 'street1', '1': 'city' } }), db);

      const reasons = reasonsOf(await importRecord());
      expect(reasons.map((r) => r.row)).toEqual([1, 3]);
      expect(reasons[1]?.reason).toContain('Row 3 was skipped');
    });

    it('names the file row of an unreadable due date in a tasks import', async () => {
      mockCsvBlob('Name,Due\n,2026-01-01\nCall Ada,someday\n');

      await handleImportCsvJob(csvPayload({ source: 'tasks', mapping: { '0': 'name', '1': 'due_at' } }), db);

      const reasons = reasonsOf(await importRecord());
      expect(reasons.map((r) => r.row)).toEqual([1, 2]);
      expect(reasons[1]?.reason).toContain('Row 2: the due date');
    });

    it('names the file rows of a companies batch that failed', async () => {
      mockCsvBlob('Name,Notes\n,orphan\nAcme,ok\n');
      const { CompaniesRepo } = await import('../../companies/repositories/companies.repo');
      vi.spyOn(CompaniesRepo.prototype, 'insertImportedCompanies').mockRejectedValue(new Error('simulated'));

      await handleImportCsvJob(csvPayload({ source: 'companies', mapping: { '0': 'name', '1': 'notes' } }), db);

      const reasons = reasonsOf(await importRecord());
      expect(reasons.map((r) => r.row)).toEqual([1, 2]);
      expect(reasons[1]?.reason).toContain('Row 2 was not imported');
    });

    it('keeps the file row numbers on a resumed run and imports no row twice', async () => {
      const longName = 'x'.repeat(150);
      mockCsvBlob(
        `First,Email\n${longName},bad@example.com\nAda,ada@example.com\nBob,bob@example.com\nBobby,bob@example.com\n`,
      );
      // The interrupted run saved Ada: one VALID row, which is row 2 of the file.
      await addPerson(await addHousehold(), { first_name: 'Ada', email: 'ada@example.com' });
      await db
        .updateTable('data_imports')
        .set({
          processed_row_offset: 1,
          inserted_count: 1,
          skipped_count: 1,
          row_count: 4,
          skip_reasons: JSON.stringify([{ row: 1, reason: 'first_name: too long' }]),
        })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', importId)
        .execute();

      await handleImportCsvJob(csvPayload(), db);

      const record = await importRecord();
      expect(reasonsOf(record).map((r) => r.row)).toEqual([1, 4]);
      expect(Number(record['processed_row_offset'])).toBe(3);
      expect(await countOf('persons')).toBe(2);
    });
  });

  describe('home phone (records-7)', () => {
    const mapping = { '0': 'first_name', '1': 'email', '2': 'home_phone', '3': 'street1', '4': 'city' };

    it('is saved on each person, at a new address and at one already on file', async () => {
      mockCsvBlob('First,Email,Phone,Street,City\nOld,old@example.com,,1 Oak St,Springfield\n');
      await handleImportCsvJob(csvPayload({ mapping }), db);
      await db
        .updateTable('data_imports')
        .set({ status: 'processing', processed_row_offset: 0 })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', importId)
        .execute();

      mockCsvBlob(
        'First,Email,Phone,Street,City\n' +
          'Ada,ada@example.com,555-0101,1 Oak St,Springfield\n' +
          'Bob,bob@example.com,555-0102,2 Elm St,Springfield\n' +
          'Cyd,cyd@example.com,555-0103,2 Elm St,Springfield\n' +
          'Dee,dee@example.com,n/a,2 Elm St,Springfield\n',
      );
      await handleImportCsvJob(csvPayload({ mapping }), db);

      expect((await personByEmail('ada@example.com')).home_phone).toBe('5550101');
      expect((await personByEmail('bob@example.com')).home_phone).toBe('5550102');
      expect((await personByEmail('cyd@example.com')).home_phone).toBe('5550103');
      expect((await personByEmail('dee@example.com')).home_phone).toBeNull();
    });

    it('fills a blank home phone on Merge and keeps one that is there', async () => {
      const household = await addHousehold();
      await addPerson(household, { first_name: 'Ada', email: 'ada@example.com' });
      await addPerson(household, { first_name: 'Bob', email: 'bob@example.com', home_phone: '111' });
      mockCsvBlob('First,Email,Phone,Street,City\nAda,ada@example.com,555-0101,,\nBob,bob@example.com,555-0102,,\n');

      await handleImportCsvJob(csvPayload({ mapping, duplicate_decision: 'merge' }), db);

      expect((await personByEmail('ada@example.com')).home_phone).toBe('5550101');
      expect((await personByEmail('bob@example.com')).home_phone).toBe('111');
    });
  });

  describe('Merge and fields saved as empty text (records-9)', () => {
    const mapping = { '0': 'first_name', '1': 'email', '2': 'last_name', '3': 'mobile', '4': 'notes' };

    it('fills fields holding empty text or spaces and leaves the others exactly as they are', async () => {
      await addPerson(await addHousehold(), {
        first_name: ' Ada',
        last_name: '',
        email: 'ada@example.com',
        mobile: '',
        notes: '  ',
      });
      mockCsvBlob('First,Email,Last,Mobile,Notes\nAugusta,ada@example.com,Lovelace,555-0100,Met at fair\n');

      await handleImportCsvJob(csvPayload({ mapping, duplicate_decision: 'merge' }), db);

      expect(await personByEmail('ada@example.com')).toMatchObject({
        first_name: ' Ada',
        last_name: 'Lovelace',
        mobile: '5550100',
        notes: 'Met at fair',
      });
    });

    it('leaves the stored value alone when the cell in the file is empty', async () => {
      await addPerson(await addHousehold(), { last_name: '', email: 'ada@example.com', mobile: '42', notes: null });
      mockCsvBlob('First,Email,Last,Mobile,Notes\nAda,ada@example.com,,,\n');

      await handleImportCsvJob(csvPayload({ mapping, duplicate_decision: 'merge' }), db);

      expect(await personByEmail('ada@example.com')).toMatchObject({ last_name: '', mobile: '42', notes: null });
    });
  });

  describe('households and companies of rows that are not imported (records-8)', () => {
    const mapping = {
      '0': 'first_name',
      '1': 'email',
      '2': 'street1',
      '3': 'city',
      '4': 'company',
      '5': 'ward',
      '6': 'tags',
    };
    const HEADER = 'First,Email,Street,City,Company,Ward,Tags\n';

    it('Skip creates no household, company, tag or address lookup', async () => {
      await addPerson(await addHousehold(), { first_name: 'Ada', email: 'ada@example.com' });
      mockCsvBlob(`${HEADER}Ada,ada@example.com,9 New St,Springfield,NewCo,,NewTag\n`);

      await handleImportCsvJob(csvPayload({ mapping }), db);

      const record = await importRecord();
      expect(Number(record['skipped_count'])).toBe(1);
      expect(Number(record['households_created'])).toBe(0);
      expect(await countOf('households')).toBe(1);
      expect(await countOf('companies')).toBe(0);
      expect(await db.selectFrom('tags').select('id').where('tenant_id', '=', tenantId).execute()).toHaveLength(0);
      expect(await queuedJobTypes()).not.toContain('geocode_household');
    });

    it('Merge moves a person who has no address into the household of their row', async () => {
      const blank = await addHousehold();
      await addPerson(blank, { first_name: 'Ada', email: 'ada@example.com' });
      mockCsvBlob(
        `${HEADER}Ada,ada@example.com,9 New St,Springfield,NewCo,,\nAda,ada@example.com,10 Other St,Springfield,,,\n`,
      );

      await handleImportCsvJob(csvPayload({ mapping, duplicate_decision: 'merge' }), db);

      const ada = await personByEmail('ada@example.com');
      const home = await db
        .selectFrom('households')
        .select(['street1'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', String(ada.household_id))
        .executeTakeFirstOrThrow();
      expect(home.street1).toBe('9 New St');
      expect(ada.company_id).not.toBeNull();
      // The second row names the same person at another address: no empty household for it.
      expect(await countOf('households')).toBe(2);
      expect(Number((await importRecord())['households_created'])).toBe(1);
    });

    it.each([
      ['whose address boxes were saved empty', { street1: '', city: ' ', zip: '' }],
      ['that holds only a phone number', { home_phone: '5550100' }],
    ])('Merge moves a person out of a household %s', async (_which, values) => {
      const before = await addHousehold(values);
      await addPerson(before, { first_name: 'Ada', email: 'ada@example.com' });
      mockCsvBlob(`${HEADER}Ada,ada@example.com,9 New St,Springfield,,,\n`);

      await handleImportCsvJob(csvPayload({ mapping, duplicate_decision: 'merge' }), db);

      expect(String((await personByEmail('ada@example.com')).household_id)).not.toBe(before);
      expect(Number((await importRecord())['households_created'])).toBe(1);
    });

    it("Merge moves a person out of the workspace's placeholder household and nobody else", async () => {
      const placeholder = await addHousehold();
      await db
        .updateTable('tenants')
        .set({ placeholder_household_id: placeholder })
        .where('id', '=', tenantId)
        .execute();
      await addPerson(placeholder, { first_name: 'Ada', email: 'ada@example.com' });
      await addPerson(placeholder, { first_name: 'Bob', email: 'bob@example.com' });
      mockCsvBlob(`${HEADER}Ada,ada@example.com,9 New St,Springfield,,,\n`);

      await handleImportCsvJob(csvPayload({ mapping, duplicate_decision: 'merge' }), db);

      expect(String((await personByEmail('ada@example.com')).household_id)).not.toBe(placeholder);
      expect(String((await personByEmail('bob@example.com')).household_id)).toBe(placeholder);
    });

    it('Merge leaves a person who has an address where they are', async () => {
      const home = await addHousehold({ street1: '1 Real St', city: 'Springfield' });
      await addPerson(home, { first_name: 'Ada', email: 'ada@example.com' });
      mockCsvBlob(`${HEADER}Ada,ada@example.com,9 New St,Springfield,,,\n`);

      await handleImportCsvJob(csvPayload({ mapping, duplicate_decision: 'merge' }), db);

      expect(String((await personByEmail('ada@example.com')).household_id)).toBe(home);
      expect(await countOf('households')).toBe(1);
      expect(Number((await importRecord())['households_created'])).toBe(0);
    });

    // D4:3, S8:OPS-2: a town is not a home, so it must not put strangers in one household.
    it('gives people whose rows name only a town a household each, and keeps the town and the area', async () => {
      mockCsvBlob(
        `${HEADER}Ada,ada@example.com,,Springfield,,Ward 4,\nBob,bob@example.com,,Springfield,,Ward 5,\nCy,cy@example.com,.,,,,\n`,
      );

      await handleImportCsvJob(csvPayload({ mapping }), db);

      const homes = await db
        .selectFrom('persons')
        .innerJoin('households', 'households.id', 'persons.household_id')
        .leftJoin('household_districts', 'household_districts.household_id', 'households.id')
        .select(['persons.first_name', 'households.id', 'city', 'address_fp_full', 'household_districts.name as ward'])
        .where('persons.tenant_id', '=', tenantId)
        .orderBy('persons.first_name')
        .execute();
      expect(homes.map((home) => [home.first_name, home.city, home.address_fp_full])).toEqual([
        ['Ada', 'Springfield', null],
        ['Bob', 'Springfield', null],
        // Nothing in this address can be read, so Cy joins the people without one.
        ['Cy', null, null],
      ]);
      expect(new Set(homes.map((home) => home.id)).size).toBe(3);
      expect(new Set(homes.slice(0, 2).map((home) => home.ward)).size).toBe(2);
      expect(homes[2]?.ward).toBeNull();
    });

    it('a repeated email in the file creates no household for the dropped row', async () => {
      mockCsvBlob(
        `${HEADER}Ada,ada@example.com,9 New St,Springfield,,,\nAda Two,ada@example.com,10 Other St,Springfield,,,\n`,
      );

      await handleImportCsvJob(csvPayload({ mapping }), db);

      expect(await countOf('households')).toBe(1);
    });

    it('a skipped row still records its electoral area on an address already on file', async () => {
      mockCsvBlob(`${HEADER}Ada,ada@example.com,9 New St,Springfield,,,\n`);
      await handleImportCsvJob(csvPayload({ mapping }), db);
      await db
        .updateTable('data_imports')
        .set({ status: 'processing', processed_row_offset: 0 })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', importId)
        .execute();

      mockCsvBlob(`${HEADER}Ada,ada@example.com,9 New St,Springfield,,Ward 5,\n`);
      await handleImportCsvJob(csvPayload({ mapping }), db);

      const areas = await db
        .selectFrom('household_districts')
        .select('name')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(areas.map((a) => a.name)).toEqual(['Ward 5']);
    });
  });

  describe('a file of households', () => {
    it('counts and names the rows of a batch that failed, and imports the rows after it', async () => {
      const { HouseholdRepo } = await import('../../households/repositories/households.repo');
      vi.spyOn(HouseholdRepo.prototype, 'addMany').mockRejectedValueOnce(new Error('simulated'));
      // A batch is 100 rows, so the first 100 are lost and the last two are not.
      const rows = Array.from({ length: 102 }, (_, i) => `${i + 1} Main St,Springfield`);
      mockCsvBlob(`Street,City\n${rows.join('\n')}\n`);

      await handleImportCsvJob(csvPayload({ source: 'households', mapping: { '0': 'street1', '1': 'city' } }), db);

      const record = await importRecord();
      expect({
        inserted: Number(record['inserted_count']),
        errors: Number(record['error_count']),
        consumed: Number(record['processed_row_offset']),
        text: record['error_message'],
      }).toEqual({
        inserted: 2,
        errors: 100,
        consumed: 102,
        text: expect.stringContaining(IMPORT_ROWS_FAILED_MESSAGE),
      });
      expect(reasonsOf(record).map((r) => r.row)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
      expect(reasonsOf(record)[0]?.reason).toContain('Row 1 was not imported');
      expect(await countOf('households')).toBe(2);
    });

    it('records the electoral area of each new household from its own row', async () => {
      mockCsvBlob(
        'Street,City,Ward\n1 Main St,Springfield,Ward 5\n2 Oak St,Springfield,\n3 Elm St,Springfield,Ward 7\n',
      );

      await handleImportCsvJob(
        csvPayload({ source: 'households', mapping: { '0': 'street1', '1': 'city', '2': 'ward' } }),
        db,
      );

      const areas = await db
        .selectFrom('household_districts as d')
        .innerJoin('households as h', 'h.id', 'd.household_id')
        .select(['h.street1', 'd.name'])
        .where('d.tenant_id', '=', tenantId)
        .orderBy('h.street1')
        .execute();
      expect(areas).toEqual([
        { street1: '1 Main St', name: 'Ward 5' },
        { street1: '3 Elm St', name: 'Ward 7' },
      ]);
    });
  });

  describe('"Add everyone to a list" by name (records-11)', () => {
    async function addList(name: string, values: Record<string, unknown> = {}): Promise<string> {
      const row = await db
        .insertInto('lists')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          name,
          object: 'people',
          is_dynamic: false,
          createdby_id: userId,
          updatedby_id: userId,
          ...values,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    async function otherCampaign(): Promise<string> {
      const row = await db
        .insertInto('campaigns')
        .values({
          tenant_id: tenantId,
          name: 'Other Campaign',
          admin_id: userId,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    async function listsWithMembers(): Promise<string[]> {
      const rows = await db
        .selectFrom('map_lists_persons')
        .select('list_id')
        .where('tenant_id', '=', tenantId)
        .execute();
      return rows.map((r) => String(r.list_id));
    }

    beforeEach(() => mockCsvBlob('First,Email\nAda,ada@example.com\n'));

    it("prefers the list of the import's own campaign", async () => {
      await addList('Knock Weekend');
      const importCampaign = await otherCampaign();
      const own = await addList('Knock Weekend', { campaign_id: importCampaign });

      await handleImportCsvJob(csvPayload({ campaign_id: importCampaign, list_name: 'knock weekend' }), db);

      expect(await listsWithMembers()).toEqual([own]);
    });

    it("uses another campaign's static list when its own campaign has none", async () => {
      const other = await addList('Knock Weekend', { campaign_id: await otherCampaign() });

      await handleImportCsvJob(csvPayload({ list_name: 'Knock Weekend' }), db);

      expect(await listsWithMembers()).toEqual([other]);
    });

    it.each([
      ['a smart list', { is_dynamic: true }],
      ['a household list', { object: 'households' }],
    ])('imports the people into a list under a free name when %s took the name', async (_kind, values) => {
      const taken = await addList('Knock Weekend', values);
      await addList('Knock Weekend (import)', values);

      await handleImportCsvJob(csvPayload({ list_name: 'Knock Weekend' }), db);

      expect(Number((await importRecord())['inserted_count'])).toBe(1);
      const [used] = await listsWithMembers();
      expect(used).not.toBe(taken);
      const list = await db
        .selectFrom('lists')
        .select(['name', 'object', 'is_dynamic'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', String(used))
        .executeTakeFirstOrThrow();
      expect(list).toEqual({ name: 'Knock Weekend (import 2)', object: 'people', is_dynamic: false });
    });

    describe('when the import is requested', () => {
      const request = () =>
        new PersonsService().importRows(
          {
            upload_handle: signUploadHandle(`imports/source/${tenantId}/request.csv`, tenantId),
            mapping: { '0': 'first_name' },
            list_name: ' knock weekend ',
          },
          { tenant_id: tenantId, user_id: userId, session_id: 's1' } as any,
        );

      beforeEach(() => {
        vi.spyOn(StorageService.prototype, 'getSizeBytes').mockResolvedValue(100);
        vi.spyOn(CurrentCampaignService.prototype, 'getCurrentCampaignId').mockResolvedValue(campaignId);
      });

      it.each([
        ['smart list', { is_dynamic: true }],
        ['household list', { object: 'households' }],
      ])('refuses the name of a %s', async (kind, values) => {
        await addList('Knock Weekend', values);

        await expect(request()).rejects.toMatchObject({
          code: 'BAD_REQUEST',
          message: expect.stringContaining(kind),
        });
        expect(await queuedJobTypes()).toEqual([]);
      });

      it('accepts the name of a static people list', async () => {
        await addList('Knock Weekend');

        await expect(request()).resolves.toMatchObject({ status: 'pending' });
        expect(await queuedJobTypes()).toEqual(['import_csv']);
      });
    });
  });
});
