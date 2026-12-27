import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { StorageService } from '../../lib/storage.service';
import { runWithTenant } from '../../lib/tenant-context';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../lib/test-utils/merge-workspace';
import { ImportsController } from './controller';
import { ImportsRepo } from './repositories/imports.repo';

// Untyped on purpose: the fixtures leave out columns with a database default.
const db = BaseRepository.dbInstance as any;

const SOURCE_FILE = 'imports/source/spec/upload.csv';
const PAYLOAD_FILE = 'imports/spec/rows.ndjson';

describe('who may delete an import, and when', () => {
  const imports = new ImportsController();
  let w: MergeWorkspace;
  let importId: string;
  let donor: string;
  let deletedFiles: string[];

  beforeEach(async () => {
    w = await seedMergeWorkspace();
    deletedFiles = [];
    vi.spyOn(StorageService.prototype, 'delete').mockImplementation((key) => {
      deletedFiles.push(key);
      return Promise.resolve();
    });
    const row = await db
      .insertInto('data_imports')
      .values({
        tenant_id: w.tenantId,
        source: 'persons',
        file_name: 'people.csv',
        status: 'completed',
        source_file_key: SOURCE_FILE,
        metadata: JSON.stringify({ storage_key: PAYLOAD_FILE }),
        createdby_id: w.userId,
        updatedby_id: w.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    importId = String(row.id);
    donor = await addRecord(w, 'persons', { first_name: 'Dana', file_id: importId });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('donation_pledges').where('tenant_id', '=', w.tenantId).execute();
    await removeMergeWorkspace(w);
  });

  /** What is left of the import and of the person it created. */
  async function left(): Promise<{ imports: number; people: number }> {
    const [importRows, personRows] = await Promise.all([
      db.selectFrom('data_imports').select('id').where('tenant_id', '=', w.tenantId).execute(),
      db.selectFrom('persons').select('id').where('tenant_id', '=', w.tenantId).execute(),
    ]);
    return { imports: importRows.length, people: personRows.length };
  }
  const EVERYTHING = { imports: 1, people: 1 };
  const NOTHING = { imports: 0, people: 0 };

  const remove = (auth: IAuthKeyPayload = w.auth, deletePeople = true) =>
    imports.deleteImport({ id: importId, deletePeople }, auth);

  /** Allowed by decision of the owner, as on the People page: the receipt has its own copy of the donor's details. */
  describe('while one of its people holds an issued donation receipt', () => {
    const DONOR_DETAILS = {
      donor_name: 'Dana Donor',
      donor_email: 'dana@example.com',
      donor_address_line1: '12 Elm St',
      donor_address_line2: 'Unit 4',
      donor_city: 'Ottawa',
      donor_province: 'ON',
      donor_postal_code: 'K1A 0B1',
      donor_country: 'CA',
    };
    const RECEIPT = { receipt_number: 'S-2026-00001', status: 'issued', amount_cents: 1000, ...DONOR_DETAILS };

    const receipts = () =>
      db
        .selectFrom('donation_receipts')
        .select(['person_id', ...Object.keys(RECEIPT)])
        .where('tenant_id', '=', w.tenantId)
        .execute();

    beforeEach(async () => {
      await db
        .insertInto('donation_receipts')
        .values({
          ...RECEIPT,
          tenant_id: w.tenantId,
          campaign_id: w.campaignId,
          kind: 'per_gift',
          regime: 'cra_charity',
          year: 2026,
          serial: 1,
          person_id: donor,
          advantage_cents: 0,
          eligible_cents: 1000,
          issuer_snapshot: JSON.stringify({}),
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
    });

    it('the people are deleted, and the receipt stays issued with the name and address of the donor', async () => {
      expect(await remove()).toEqual({ deleted: true, contactsRemoved: true });

      expect(await left()).toEqual(NOTHING);
      expect(await receipts()).toEqual([{ ...RECEIPT, person_id: null }]);
    });

    it('a member limited to one campaign may delete them too', async () => {
      await runWithTenant(w.tenantId, () => remove(), w.campaignId);

      expect(await left()).toEqual(NOTHING);
      expect(await receipts()).toEqual([{ ...RECEIPT, person_id: null }]);
    });

    it('the import alone can be deleted, and the donor stays', async () => {
      await remove(w.auth, false);
      expect(await left()).toEqual({ imports: 0, people: 1 });
      expect(await receipts()).toEqual([{ ...RECEIPT, person_id: donor }]);
    });

    it('nothing is deleted while the donor also has a monthly gift that is still running', async () => {
      await db
        .insertInto('donation_pledges')
        .values({
          tenant_id: w.tenantId,
          campaign_id: w.campaignId,
          person_id: donor,
          monthly_amount: 2500,
          status: 'active',
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();

      await expect(remove()).rejects.toThrow(/monthly gift that is still running/);

      expect(await left()).toEqual(EVERYTHING);
      expect(await receipts()).toEqual([{ ...RECEIPT, person_id: donor }]);
      expect(deletedFiles).toEqual([]);
    });
  });

  it('refuses a colleague, and allows an admin', async () => {
    const colleague: IAuthKeyPayload = { ...w.auth, user_id: '1', role: 'user' };
    await expect(remove(colleague)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await left()).toEqual(EVERYTHING);

    await remove({ ...colleague, role: 'admin' });
    expect(await left()).toEqual(NOTHING);
  });

  it('allows the member who ran it', async () => {
    await remove({ ...w.auth, role: 'user' });
    expect(await left()).toEqual(NOTHING);
  });

  it.each(['pending', 'processing'])(
    'refuses an import that is %s, and allows it once it has failed',
    async (status) => {
      const setStatus = (value: string) =>
        db.updateTable('data_imports').set({ status: value }).where('id', '=', importId).execute();
      await setStatus(status);
      await expect(remove()).rejects.toThrow(/still running/);
      expect(await left()).toEqual(EVERYTHING);

      await setStatus('failed');
      await remove();
      expect(await left()).toEqual(NOTHING);
    },
  );

  it('deletes the uploaded file and the stored rows of the import', async () => {
    await remove();
    expect(deletedFiles.sort()).toEqual([PAYLOAD_FILE, SOURCE_FILE].sort());
  });

  it('keeps the people and the files when the delete fails halfway', async () => {
    vi.spyOn(ImportsRepo.prototype, 'delete').mockRejectedValueOnce(new Error('connection lost'));
    await expect(remove()).rejects.toThrow('connection lost');
    expect(await left()).toEqual(EVERYTHING);
    expect(deletedFiles).toEqual([]);
  });
});
