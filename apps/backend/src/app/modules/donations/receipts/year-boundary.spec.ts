import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The year queries build their bounds with `new Date(year, 0, 1)`, i.e. in the process time zone.
// Production runs with TZ=UTC, developers' machines run in Toronto time, and CI runs in UTC, so the
// outcome of these tests would depend on the host. Pin the zone to UTC (production's) before anything
// creates a date, and restore it afterwards. vi.hoisted runs before the (hoisted) imports below.
const originalTz = vi.hoisted(() => {
  const previous = process.env['TZ'];
  process.env['TZ'] = 'UTC';
  return previous;
});

import { BaseRepository } from '../../../lib/base.repo';
import { DonationsRepo } from '../repositories/donations.repo';
import { ReceiptsRepo } from '../repositories/receipts.repo';

const db = (BaseRepository as any)._db;

// 2026-12-31 20:00 America/Toronto (EST, UTC-5) is 2027-01-01 01:00 UTC.
const TORONTO_NEW_YEARS_EVE_GIFT = new Date('2027-01-01T01:00:00.000Z');
const JUNE_GIFT = new Date('2026-06-15T16:00:00.000Z');
const TAX_YEAR = 2026;

const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);

describe('donation year queries — tax-year boundary', () => {
  const donationsRepo = new DonationsRepo();
  const receiptsRepo = new ReceiptsRepo();
  let tenantId: string;
  let userId: string;
  let personId: string;
  let campaignId: string;

  afterAll(() => {
    if (originalTz === undefined) delete process.env['TZ'];
    else process.env['TZ'] = originalTz;
  });

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant Year Boundary' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `test-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Year Boundary Campaign',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, createdby_id: userId, updatedby_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const person = await db
      .insertInto('persons')
      .values({
        tenant_id: tenantId,
        household_id: household.id,
        first_name: 'Donor',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    personId = String(person.id);
  });

  afterEach(async () => {
    await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function insertGift(at: Date): Promise<void> {
    await db
      .insertInto('donations')
      .values({
        tenant_id: tenantId,
        person_id: personId,
        campaign_id: campaignId,
        amount: 5000,
        status: 'succeeded',
        created_at: at,
      })
      .execute();
  }

  it('control: the process time zone is pinned to UTC for this file', () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(0);
  });

  it('control: a gift on 2026-06-15 is counted in 2026 by every year query', async () => {
    await insertGift(JUNE_GIFT);

    expect(await donationsRepo.getPersonCumulativeDonations(tenantId, personId, TAX_YEAR)).toBe(5000);
    expect(await receiptsRepo.countStatementDonors(tenantId, TAX_YEAR)).toBe(1);
    expect(await receiptsRepo.getSucceededDonationsForPersonYear(tenantId, personId, TAX_YEAR)).toHaveLength(1);
    expect(await receiptsRepo.getUnreceiptedSucceededDonations(tenantId, personId, TAX_YEAR)).toHaveLength(1);
  });

  // KNOWN DEFECT PAY-3 (REVIEW9.md / REVIEW10.md) — year bounds use the server's zone, so a gift at 2026-12-31 20:00 Toronto time falls in 2027.
  // This test asserts the correct behaviour and is expected to fail until the defect is fixed.
  // When it starts "failing" because the code now passes, change it.fails to it.
  it.fails('PAY-3: a 2026-12-31 20:00 Toronto gift is in the 2026 contribution total', async () => {
    await insertGift(TORONTO_NEW_YEARS_EVE_GIFT);

    expect(await donationsRepo.getPersonCumulativeDonations(tenantId, personId, TAX_YEAR)).toBe(5000);
  });

  // KNOWN DEFECT PAY-3 (REVIEW9.md / REVIEW10.md) — year bounds use the server's zone, so a gift at 2026-12-31 20:00 Toronto time falls in 2027.
  // This test asserts the correct behaviour and is expected to fail until the defect is fixed.
  // When it starts "failing" because the code now passes, change it.fails to it.
  it.fails('PAY-3: a 2026-12-31 20:00 Toronto gift is in the 2026 year-end statement queries', async () => {
    await insertGift(TORONTO_NEW_YEARS_EVE_GIFT);

    expect(await receiptsRepo.countStatementDonors(tenantId, TAX_YEAR)).toBe(1);
    expect(await receiptsRepo.getSucceededDonationsForPersonYear(tenantId, personId, TAX_YEAR)).toHaveLength(1);
    expect(await receiptsRepo.getUnreceiptedSucceededDonations(tenantId, personId, TAX_YEAR)).toHaveLength(1);
  });
});
