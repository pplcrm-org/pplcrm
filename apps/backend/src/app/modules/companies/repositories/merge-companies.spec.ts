import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import {
  addRecord,
  type MergeWorkspace,
  removeMergeWorkspace,
  seedMergeWorkspace,
} from '../../../lib/test-utils/merge-workspace';
import { ImportsController } from '../../imports/controller';
import { CompaniesController } from '../controller';

const db = BaseRepository.dbInstance as any;

describe('merging two companies', () => {
  let w: MergeWorkspace;

  beforeEach(async () => {
    w = await seedMergeWorkspace();
  });

  afterEach(async () => {
    await removeMergeWorkspace(w);
  });

  const companyIds = async (): Promise<string[]> => {
    const rows = await db.selectFrom('companies').select('id').where('tenant_id', '=', w.tenantId).execute();
    return rows.map((row: { id: unknown }) => String(row.id));
  };

  // D5:3, S5:RECORDS-1
  describe('and then undoing an import, with its companies', () => {
    async function addImport(): Promise<string> {
      const row = await db
        .insertInto('data_imports')
        .values({
          tenant_id: w.tenantId,
          source: 'companies',
          file_name: 'companies.csv',
          status: 'completed',
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    it.each([
      ['keeps a company entered by hand that an imported one was merged into', 'source'],
      ['keeps an imported company that one entered by hand was merged into', 'target'],
    ])('%s', async (_name, imported) => {
      const file_id = await addImport();
      const target = await addRecord(w, 'companies', imported === 'target' ? { file_id } : {});
      const source = await addRecord(w, 'companies', imported === 'source' ? { file_id } : {});
      await new CompaniesController().mergeCompanies(target, source, w.auth);
      await new ImportsController().deleteImport({ id: file_id, deleteCompanies: true }, w.auth);
      expect(await companyIds()).toEqual([target]);
    });

    it('control: deletes the company when both came from that import', async () => {
      const file_id = await addImport();
      const target = await addRecord(w, 'companies', { file_id });
      const source = await addRecord(w, 'companies', { file_id });
      await new CompaniesController().mergeCompanies(target, source, w.auth);
      await new ImportsController().deleteImport({ id: file_id, deleteCompanies: true }, w.auth);
      expect(await companyIds()).toEqual([]);
    });
  });

  it('moves the people of the removed company, and leaves everybody else at their own company', async () => {
    const target = await addRecord(w, 'companies');
    const source = await addRecord(w, 'companies');
    const other = await addRecord(w, 'companies');
    const moved = await addRecord(w, 'persons', { company_id: source });
    const stays = await addRecord(w, 'persons', { company_id: other });
    const without = await addRecord(w, 'persons');

    await new CompaniesController().mergeCompanies(target, source, w.auth);

    const people = await db
      .selectFrom('persons')
      .select(['id', 'company_id'])
      .where('tenant_id', '=', w.tenantId)
      .execute();
    expect(Object.fromEntries(people.map((p: { id: unknown; company_id: unknown }) => [p.id, p.company_id]))).toEqual({
      [moved]: target,
      [stays]: other,
      [without]: null,
    });
  });

  // D5:7, S5:RECORDS-2
  it('moves the removed company’s activity history to the kept company, and nothing else', async () => {
    const target = await addRecord(w, 'companies');
    const source = await addRecord(w, 'companies');
    const log = (entity: string, entity_id: string, activity: string) =>
      db
        .insertInto('user_activity')
        .values({
          tenant_id: w.tenantId,
          user_id: w.userId,
          activity,
          entity,
          entity_id,
          quantity: 1,
          createdby_id: w.userId,
          updatedby_id: w.userId,
        })
        .execute();
    await log('companies', source, 'note');
    // Older entries carry the singular name, and the company page shows both.
    await log('company', source, 'call');
    await log('persons', source, 'email');

    await new CompaniesController().mergeCompanies(target, source, w.auth);

    const rows = await db
      .selectFrom('user_activity')
      .select(['activity', 'entity_id'])
      .where('tenant_id', '=', w.tenantId)
      .where('activity', 'in', ['note', 'call', 'email'])
      .orderBy('activity')
      .execute();
    expect(rows).toEqual([
      { activity: 'call', entity_id: target },
      { activity: 'email', entity_id: source },
      { activity: 'note', entity_id: target },
    ]);
  });
});
