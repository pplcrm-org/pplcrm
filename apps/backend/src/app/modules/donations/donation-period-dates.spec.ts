import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { DonationsController } from './controller';

/**
 * `donation_periods.start_date` and `end_date` are Postgres `date` columns, which the database driver
 * turns into Date objects. The donation periods card splits the date as text, so the card failed to
 * draw as soon as one period existed. (C3:MONEY-1, S7:UI-2)
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

describe('donation period dates sent to the settings page', () => {
  const controller = new DonationsController();
  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    [tenantId, userId] = [rand(), rand()];
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db.insertInto('tenants').values({ id: tenantId, name: 'Period dates' }).execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `period-dates-${userId}@example.com`,
        password: 'x',
        first_name: 'Avery',
        last_name: 'Admin',
        role: 'admin',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, admin_id: userId, name: 'Office', kind: 'office' })
      .execute();
  });

  afterEach(async () => {
    for (const table of ['user_activity', 'donation_periods', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const datesOf = (row: { start_date: unknown; end_date: unknown } | undefined) => ({
    start_date: row?.start_date,
    end_date: row?.end_date,
  });

  it('answers a create, a change and the list with the days that were entered', async () => {
    const entered = { start_date: '2026-01-01', end_date: '2026-12-31' };
    const created = await controller.createDonationPeriod(tenantId, userId, {
      name: 'Annual 2026',
      limit_amount: 170_000,
      ...entered,
    });
    const [listed] = await controller.getDonationPeriods(tenantId);
    expect(datesOf(listed)).toEqual(entered);
    expect(datesOf(created)).toEqual(entered);

    const changed = await controller.updateDonationPeriod(tenantId, userId, String(created.id), {
      end_date: '2027-03-31',
    });
    expect(datesOf(changed)).toEqual({ ...entered, end_date: '2027-03-31' });
  });

  it('keeps a period without an end date open', async () => {
    await controller.createDonationPeriod(tenantId, userId, {
      name: 'Open',
      start_date: '2026-02-28',
      limit_amount: 5_000,
    });
    const [listed] = await controller.getDonationPeriods(tenantId);
    expect(datesOf(listed)).toEqual({ start_date: '2026-02-28', end_date: null });
  });
});
