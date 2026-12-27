import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../jobs/handlers/import-verification', () => ({
  runImportEmailVerification: vi.fn(async () => null),
}));

import { UpdateHouseholdsObj, UpdatePersonsObj, csvFromCells, extractPublicIdFromSlug } from '@common';

import { handleImportCsvJob } from '../../../jobs/handlers/import.handlers';
import { BaseRepository } from '../../../lib/base.repo';
import type { JobPayloadOf } from '../../../lib/jobs/job-payloads';
import { TransactionalEmailService } from '../../../lib/mail/transactional-mail.service';
import { StorageService } from '../../../lib/storage.service';
import { CompaniesRepo } from '../../companies/repositories/companies.repo';
import { PersonsService } from './persons.service';

/**
 * What an import stores, compared with what the edit form accepts and with what was exported, and
 * what happens to the rest of a file when staff delete a record that the import made in an earlier
 * batch. An import saves 100 rows at a time.
 */
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const BATCH = 100;
const ROWS = 105;

describe('CSV import', () => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let by: { createdby_id: string; updatedby_id: string };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    by = { createdby_id: userId, updatedby_id: userId };
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await db.insertInto('tenants').values({ id: tenantId, name: 'Import values' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `importer-${userId}@example.com`,
        first_name: 'Organizer',
        last_name: 'Person',
        verified: true,
        role: 'admin',
        password: 'x',
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, name: 'Office', admin_id: userId, ...by })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', tenantId).execute();
    for (const table of [
      'background_jobs',
      'user_activity',
      'map_peoples_tags',
      'map_lists_persons',
      'lists',
      'persons',
      'companies',
      'households',
      'data_imports',
      'tags',
      'campaigns',
      'authusers',
    ] as const)
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function addImport(source: string): Promise<string> {
    const record = await db
      .insertInto('data_imports')
      .values({ tenant_id: tenantId, file_name: 'f.csv', source, row_count: 0, status: 'processing', ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(record.id);
  }

  /** Imports a file written by `csvFromCells`, the function that every export uses. */
  async function importFile(
    source: 'persons' | 'households' | 'companies',
    fields: string[],
    rows: unknown[][],
    duplicate_decision: 'merge' | 'skip' = 'skip',
  ): Promise<void> {
    const bytes = Buffer.from(csvFromCells([fields, ...rows]), 'utf8');
    vi.spyOn(StorageService.prototype, 'downloadStream').mockImplementation(() =>
      Promise.resolve({ stream: Readable.from([Buffer.from(bytes)]), contentLength: bytes.length }),
    );
    const payload = {
      type: 'import_csv',
      import_id: await addImport(source),
      tenant_id: tenantId,
      user_id: userId,
      source,
      storage_key: `imports/source/${tenantId}/f.csv`,
      mapping: Object.fromEntries(fields.map((field, i) => [String(i), field])),
      campaign_id: campaignId,
      tags: [],
      file_name: 'f.csv',
      duplicate_decision,
      list_name: null,
    } as JobPayloadOf<'import_csv'>;
    await handleImportCsvJob(payload, db);
  }

  const people = (): Promise<Array<Record<string, unknown>>> =>
    db.selectFrom('persons').selectAll().where('tenant_id', '=', tenantId).orderBy('first_name').execute();
  const companies = (): Promise<Array<{ id: string; name: string; phone: string | null }>> =>
    db.selectFrom('companies').select(['id', 'name', 'phone']).where('tenant_id', '=', tenantId).execute();
  const addPerson = async (values: Record<string, unknown>): Promise<string> => {
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: campaignId, ...by })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await db
      .insertInto('persons')
      .values({ tenant_id: tenantId, campaign_id: campaignId, household_id: household.id, ...by, ...values })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(person.id);
  };

  // C2:ADMIN-2: the import had a looser email check of its own.
  it('leaves blank every email that the edit form would refuse', async () => {
    await importFile(
      'persons',
      ['first_name', 'email', 'email2'],
      [
        ['Ada', 'Ada@Example.com', 'ada.work@example.com'],
        ['Bob', 'bob@example.com; bob.work@example.com', 'bob smith@example.com'],
        ['Cy', 'none', ''],
      ],
    );
    const stored = await people();
    expect(stored.map((p) => [p['email'], p['email2']])).toEqual([
      ['ada@example.com', 'ada.work@example.com'],
      [null, null],
      [null, null],
    ]);
    for (const { first_name, email, email2 } of stored)
      expect(UpdatePersonsObj.safeParse({ first_name, email: email ?? '', email2: email2 ?? '' }).success).toBe(true);
  });

  it('skips a row that holds only an email that is not valid, and says why', async () => {
    await importFile('persons', ['first_name', 'email'], [['', 'bob@example.com; bob.work@example.com']]);
    expect(await people()).toEqual([]);
    const { skip_reasons } = await db
      .selectFrom('data_imports')
      .select('skip_reasons')
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    expect(skip_reasons).toEqual([
      { row: 1, reason: 'The email address is not valid, and the row has no name, mobile number or notes' },
    ]);
  });

  // C2:ADMIN-5
  it('stores a household that the edit form can save again', async () => {
    const apt = 'Basement unit, side entrance at rear';
    await importFile('households', ['street_num', 'street1', 'apt', 'city'], [['12', 'Main St', apt, 'Ottawa']]);
    const household = await db
      .selectFrom('households')
      .select(['street_num', 'street1', 'apt', 'city'])
      .where('tenant_id', '=', tenantId)
      .where('street1', '=', 'Main St')
      .executeTakeFirstOrThrow();
    expect(household.apt).toBe(apt);
    expect(UpdateHouseholdsObj.safeParse(household).success).toBe(true);
  });

  // C2:ADMIN-3
  it('stores a phone number that starts with + as it was before the export', async () => {
    await importFile('companies', ['name', 'phone'], [['Acme', '+1 416 555 0100']]);
    expect((await companies()).map((c) => c.phone)).toEqual(['+1 416 555 0100']);
  });

  // C6:CORE-2: the import fills a blank name, which is a rename.
  it('puts a name that it fills in into the web address of the person', async () => {
    await addPerson({ email: 'dee@example.com', public_id: '4T9K2XPM', slug: 'person-4t9k-2xpm' });
    await importFile('persons', ['first_name', 'email'], [['Dee', 'dee@example.com']], 'merge');
    const [dee] = await people();
    expect(dee).toMatchObject({ first_name: 'Dee', public_id: '4T9K2XPM', slug: 'dee-4t9k-2xpm' });
    expect(extractPublicIdFromSlug(String(dee?.['slug']))).toBe('4T9K2XPM');
  });

  it('puts people into the company that is on file, whatever its capitals, and makes no second one', async () => {
    const otherTenant = rand();
    await db.insertInto('tenants').values({ id: otherTenant, name: 'Another workspace' }).execute();
    try {
      const add = async (tenant_id: string, name: string): Promise<string> => {
        const row = { tenant_id, name, ...by };
        const added = await db.insertInto('companies').values(row).returning('id').executeTakeFirstOrThrow();
        return String(added.id);
      };
      const acme = await add(tenantId, 'ACME Ltd');
      // The same name as a company of the file, in a workspace the import must not look at.
      const foreign = await add(otherTenant, 'Bolt');

      await importFile(
        'persons',
        ['first_name', 'company'],
        [
          ['Ann', 'Acme Ltd'],
          ['Ben', 'acme ltd'],
          ['Cat', 'Bolt'],
        ],
      );

      const stored = await companies();
      expect(stored.map((c) => c.name).sort()).toEqual(['ACME Ltd', 'Bolt']);
      const bolt = String(stored.find((c) => c.name === 'Bolt')?.id);
      expect(bolt).not.toBe(foreign);
      expect((await people()).map((p) => [p['first_name'], String(p['company_id'])])).toEqual([
        ['Ann', acme],
        ['Ben', acme],
        ['Cat', bolt],
      ]);
    } finally {
      await db.deleteFrom('companies').where('tenant_id', '=', otherTenant).execute();
      await db.deleteFrom('tenants').where('id', '=', otherTenant).execute();
    }
  });

  describe('companies of people who are on file already', () => {
    // S5:SUSPECTED-4
    it('makes no company for a person who has one', async () => {
      const kept = await db
        .insertInto('companies')
        .values({ tenant_id: tenantId, name: 'Kept Inc', ...by })
        .returning('id')
        .executeTakeFirstOrThrow();
      await addPerson({ first_name: 'Eve', email: 'eve@example.com', company_id: kept.id });
      await importFile('persons', ['email', 'company'], [['eve@example.com', 'Other Ltd']], 'merge');

      expect((await companies()).map((c) => c.name)).toEqual(['Kept Inc']);
      expect((await people()).map((p) => String(p['company_id']))).toEqual([String(kept.id)]);
    });

    it('makes the first company that the file names for a person who has none', async () => {
      await addPerson({ first_name: 'Eve', email: 'eve@example.com' });
      const rows = [
        ['eve@example.com', ''],
        ['eve@example.com', 'First Ltd'],
        ['eve@example.com', 'Second Ltd'],
        ['new@example.com', 'New Ltd'],
      ];
      await importFile('persons', ['email', 'company'], rows, 'merge');

      const stored = await companies();
      expect(stored.map((c) => c.name).sort()).toEqual(['First Ltd', 'New Ltd']);
      const eve = (await people()).find((p) => p['email'] === 'eve@example.com');
      expect(String(eve?.['company_id'])).toBe(String(stored.find((c) => c.name === 'First Ltd')?.id));
    });
  });

  // S5:RECORDS-6: ids remembered from an earlier batch were trusted, and the batch lost all its rows.
  describe('when staff remove a record between two batches of the file', () => {
    async function importPeople(betweenBatches: () => Promise<unknown>): Promise<Record<string, unknown>> {
      async function* rows(): AsyncGenerator<Record<string, string>> {
        for (let i = 0; i < ROWS; i++) {
          if (i === BATCH) await betweenBatches();
          yield { first_name: `Person${i}`, email: `p${i}@example.com`, company: 'Acme' };
        }
      }
      const importId = await addImport('persons');
      const options = { listName: 'Canvass day' };
      await new PersonsService().processImportRows(
        importId,
        tenantId,
        userId,
        campaignId,
        ['fair'],
        0,
        rows(),
        options,
      );
      const { inserted_count, error_count, tag_id } = await db
        .selectFrom('data_imports')
        .select(['inserted_count', 'error_count', 'tag_id'])
        .where('tenant_id', '=', tenantId)
        .where('id', '=', importId)
        .executeTakeFirstOrThrow();
      return { inserted: Number(inserted_count), errors: Number(error_count), tag_id: String(tag_id) };
    }
    const idOf = async (table: 'companies' | 'lists' | 'tags', name: string): Promise<string> => {
      const query = db.selectFrom(table).select('id').where('tenant_id', '=', tenantId).where('name', '=', name);
      return String((await query.executeTakeFirstOrThrow()).id);
    };
    const membersOf = async (list_id: string): Promise<number> =>
      (await db.selectFrom('map_lists_persons').select('person_id').where('list_id', '=', list_id).execute()).length;
    const all = { inserted: ROWS, errors: 0 };

    it('control: imports the whole file when nothing is removed', async () => {
      expect(await importPeople(() => Promise.resolve())).toMatchObject(all);
      expect(await membersOf(await idOf('lists', 'Canvass day'))).toBe(ROWS);
    });

    it('imports the rest after the company was merged into another one', async () => {
      const mergeAway = async (): Promise<void> => {
        const kept = rand();
        await db
          .insertInto('companies')
          .values({ id: kept, tenant_id: tenantId, name: 'Acme Inc', ...by })
          .execute();
        await new CompaniesRepo().mergeCompanies({
          tenant_id: tenantId,
          target_id: kept,
          source_id: await idOf('companies', 'Acme'),
          user_id: userId,
        });
      };
      expect(await importPeople(mergeAway)).toMatchObject(all);
      const later = (await people()).filter((p) => Number(String(p['first_name']).slice('Person'.length)) >= BATCH);
      const acme = await idOf('companies', 'Acme');
      expect(later.map((p) => String(p['company_id']))).toEqual(later.map(() => acme));
    });

    it('imports the rest after the list was deleted', async () => {
      const deleteList = async (): Promise<void> => {
        const id = await idOf('lists', 'Canvass day');
        await db.deleteFrom('map_lists_persons').where('tenant_id', '=', tenantId).where('list_id', '=', id).execute();
        await db.deleteFrom('lists').where('tenant_id', '=', tenantId).where('id', '=', id).execute();
      };
      expect(await importPeople(deleteList)).toMatchObject(all);
      expect(await membersOf(await idOf('lists', 'Canvass day'))).toBe(ROWS - BATCH);
    });

    it("imports the rest after the import's own tag was deleted", async () => {
      const deleteTag = async (): Promise<void> => {
        const id = await idOf('tags', 'fair');
        await db.updateTable('data_imports').set({ tag_id: null }).where('tenant_id', '=', tenantId).execute();
        await db.deleteFrom('map_peoples_tags').where('tenant_id', '=', tenantId).where('tag_id', '=', id).execute();
        await db.deleteFrom('tags').where('tenant_id', '=', tenantId).where('id', '=', id).execute();
      };
      expect(await importPeople(deleteTag)).toMatchObject({ ...all, tag_id: await idOf('tags', 'fair') });
    });

    it('imports the rest after the household without an address was deleted', async () => {
      const deleteBlankHousehold = async (): Promise<void> => {
        const [person] = await people();
        const id = String(person?.['household_id']);
        const real = await db
          .insertInto('households')
          .values({ tenant_id: tenantId, campaign_id: campaignId, street1: '1 Elm St', ...by })
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .updateTable('persons')
          .set({ household_id: real.id })
          .where('tenant_id', '=', tenantId)
          .where('household_id', '=', id)
          .execute();
        await db.deleteFrom('households').where('tenant_id', '=', tenantId).where('id', '=', id).execute();
      };
      expect(await importPeople(deleteBlankHousehold)).toMatchObject(all);
    });
  });
});
