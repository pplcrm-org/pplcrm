import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { DonationsRepo } from './donations.repo';

const db: any = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('a sort of the Donations page', () => {
  const [tenantId, userId, campaignId] = [rand(), rand(), rand()];
  const audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
  const ids: string[] = [];

  beforeAll(async () => {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Donation sort' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...audit,
        id: userId,
        email: `donation-sort-${userId}@example.com`,
        password: 'x',
        first_name: 'Sorter',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...audit, id: campaignId, admin_id: userId, name: 'office', kind: 'office' })
      .execute();
    // Entered in an order that is not the order of their dates.
    for (const day of ['2026-07-31', '2026-05-01', '2026-06-01']) {
      const row = await db
        .insertInto('donations')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          amount: 5000,
          status: 'succeeded',
          method: 'cash',
          created_at: new Date(`${day}T16:00:00Z`),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      ids.push(String(row.id));
    }
  });

  afterAll(async () => {
    for (const table of ['donations', 'campaigns', 'authusers'])
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const read = async (options: unknown): Promise<string[]> =>
    (await new DonationsRepo().getAllWithCounts({ tenant_id: tenantId, options: options as never })).rows.map((r) =>
      String(r['id']),
    );

  it('that the list cannot do leaves the gifts in their usual order, newest first', async () => {
    const newestFirst = [ids[0], ids[2], ids[1]];
    expect(await read({}), 'control: no sort').toEqual(newestFirst);
    expect(await read({ sortModel: [{ colId: 'receipt_status', sort: 'asc' }] })).toEqual(newestFirst);
  });

  it('control: a sort by date is applied', async () => {
    expect(await read({ sortModel: [{ colId: 'created_at', sort: 'asc' }] })).toEqual([ids[1], ids[2], ids[0]]);
  });
});
