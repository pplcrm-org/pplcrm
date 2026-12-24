import type { Readable } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { TransactionalEmailService } from '../../lib/mail/transactional-mail.service';
import { StorageService } from '../../lib/storage.service';
import { HouseholdRepo } from '../../modules/households/repositories/households.repo';
import { handleExportCsv } from './export.handlers';

const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/**
 * Every workspace has one empty household for people without an address (tenants.placeholder_household_id,
 * made at sign-up). The Households page and its count leave it out.
 */
describe('a background export of the Households page', () => {
  let tenantId: string;
  let userId: string;
  let uploaded: string;
  let audit: { tenant_id: string; createdby_id: string; updatedby_id: string };

  async function rowsOfExport(options: Record<string, unknown>): Promise<string[]> {
    const row = await db
      .insertInto('data_exports')
      .values({ tenant_id: tenantId, user_id: userId, entity: 'households', file_name: 'x.csv', status: 'pending' })
      .returning('id')
      .executeTakeFirstOrThrow();
    uploaded = '';
    await handleExportCsv(
      {
        type: 'export_csv',
        export_id: String(row.id),
        tenant_id: tenantId,
        user_id: userId,
        entity: 'households',
        table: 'households',
        options,
        columns: ['id', 'city'],
        file_name: 'x.csv',
      },
      db,
    );
    return uploaded.split('\n').slice(1).filter(Boolean);
  }

  const countOnPage = async (): Promise<number> =>
    (await new HouseholdRepo().getAllWithPeopleCount({ tenant_id: tenantId, options: { startRow: 0, endRow: 100 } }))
      .count;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    const campaignId = rand();
    audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    vi.spyOn(StorageService.prototype, 'uploadStream').mockImplementation(
      async (_key: string, stream: Readable): Promise<void> => {
        for await (const chunk of stream) uploaded += String(chunk);
      },
    );
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);
    vi.spyOn(TransactionalEmailService.prototype, 'sendMail').mockResolvedValue(undefined);
    await db.insertInto('tenants').values({ id: tenantId, name: 'Households export' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        email: `hh-${userId}@example.com`,
        password: 'x',
        first_name: 'Exporter',
        last_name: 'Person',
        verified: true,
        role: 'admin',
        ...audit,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, admin_id: userId, name: 'Office', kind: 'office', ...audit })
      .execute();
    // As sign-up.service.ts makes it.
    const placeholder = await db
      .insertInto('households')
      .values({ campaign_id: campaignId, ...audit })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .updateTable('tenants')
      .set({ placeholder_household_id: placeholder.id })
      .where('id', '=', tenantId)
      .execute();
    await db
      .insertInto('households')
      .values([
        { campaign_id: campaignId, street_num: '1', street1: 'Main St', city: 'Ottawa', ...audit },
        { campaign_id: campaignId, street_num: '2', street1: 'Main St', city: 'Ottawa', ...audit },
      ])
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.updateTable('tenants').set({ placeholder_household_id: null }).where('id', '=', tenantId).execute();
    for (const table of ['households', 'campaigns', 'notifications', 'user_activity', 'data_exports', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('has as many rows as the page when a search is in force (control)', async () => {
    expect(await rowsOfExport({ searchStr: 'Ottawa' })).toHaveLength(2);
  });

  it('has as many rows as the page when nothing is filtered', async () => {
    expect(await countOnPage()).toBe(2);
    expect(await rowsOfExport({})).toHaveLength(2);
  });
});
