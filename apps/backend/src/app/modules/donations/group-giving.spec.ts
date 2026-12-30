import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import {
  addPeople,
  type AutomationWorkspace,
  removeWorkspace,
  seedAutomationWorkspace,
} from '../../lib/test-utils/automation-workspace';
import { runWithTenant } from '../../lib/tenant-context';
import { DonationsController } from './controller';

/** What a household gave together, shown on its page. */
describe('getGroupGiving', () => {
  // Untyped on purpose: the insert types require every column that has a database default.
  const db = BaseRepository.dbInstance as any;
  const controller = new DonationsController();
  let w: AutomationWorkspace;

  beforeEach(async () => {
    w = await seedAutomationWorkspace();
  });
  afterEach(async () => {
    await removeWorkspace(w);
  });

  const give = (person_id: string, amount: number, row: Record<string, unknown> = {}) =>
    db
      .insertInto('donations')
      .values({ tenant_id: w.tenantId, campaign_id: w.campaignId, person_id, amount, status: 'succeeded', ...row })
      .execute();
  const giving = () => controller.getGroupGiving(w.tenantId, { household_id: w.householdId });

  it('is nothing for a household without a gift', async () => {
    expect(await giving()).toEqual({
      totals: [],
      giftCount: 0,
      donorCount: 0,
      monthlyDonorCount: 0,
      lastGiftAt: null,
    });
  });

  it('adds up the paid gifts of everyone who lives there, each currency by itself', async () => {
    const [ann, bo] = (await addPeople(w, 'Ann', 2)) as [string, string];
    await give(ann, 1000);
    await give(ann, 500);
    await give(bo, 2000);
    await give(bo, 700, { currency: 'EUR' });
    await give(bo, 9900, { status: 'refunded' });

    const result = await giving();
    expect(result).toMatchObject({ giftCount: 4, donorCount: 2 });
    expect(Object.fromEntries(result.totals.map((t) => [t.currency.toUpperCase(), t.cents]))).toEqual({
      CAD: 3500,
      EUR: 700,
    });
  });

  it('shows a member of another campaign none of them', async () => {
    const [ann] = (await addPeople(w, 'Ann')) as [string];
    await give(ann, 1000);
    expect(await runWithTenant(w.tenantId, giving, '999999')).toMatchObject({ giftCount: 0 });
    expect(await runWithTenant(w.tenantId, giving, w.campaignId)).toMatchObject({ giftCount: 1 });
  });
});
