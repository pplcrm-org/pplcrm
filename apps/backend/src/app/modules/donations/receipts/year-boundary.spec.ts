import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../../lib/base.repo';
import { dateColumnString } from '../../../lib/pdf/pdf-common';
import { DonationsController } from '../controller';
import { DonationsRepo } from '../repositories/donations.repo';
import { DonationPeriodsRepo } from '../repositories/periods.repo';
import { ReceiptsRepo } from '../repositories/receipts.repo';

// Which year, and which day, a gift belongs to is decided in Toronto time (donation-time.ts), the
// zone the receipt prints its dates in. It must not depend on the process time zone: production
// runs with TZ=UTC, CI runs in UTC, and developers' machines run in Toronto time.
//
// Every test below therefore runs twice, once with the process in UTC and once in Toronto time.
// The UTC pass is the one that failed before the fix (finding PAY-3 / N-10): bounds built with
// `new Date(year, 0, 1)` are UTC midnights there, five hours before Toronto's. The Toronto pass
// proves the result is the same on a developer's machine, including how the `pg` driver reads a
// `date` column (as midnight in the process zone).
const PROCESS_ZONES = [
  { zone: 'UTC', januaryOffsetMinutes: 0 },
  { zone: 'America/Toronto', januaryOffsetMinutes: 300 },
] as const;

const db = (BaseRepository as any)._db;
const originalTz = process.env['TZ'];

const TAX_YEAR = 2026;
const GIFT_CENTS = 5000;

// 20:00 on 31 December 2026 in Toronto (standard time, UTC-5).
const NEW_YEARS_EVE_2026_TORONTO = new Date('2027-01-01T01:00:00.000Z');
// 21:00 on 31 December 2025 in Toronto.
const NEW_YEARS_EVE_2025_TORONTO = new Date('2026-01-01T02:00:00.000Z');
const JUNE_GIFT = new Date('2026-06-15T16:00:00.000Z');

// A contribution-limit period from 1 March to 30 June 2026. 1 March is on standard time (UTC-5)
// and 30 June on daylight time (UTC-4).
const PERIOD_NAME = 'Spring Period';
const PERIOD_FIRST_DAY = '2026-03-01';
const PERIOD_LAST_DAY = '2026-06-30';
const PERIOD_LIMIT_CENTS = 10000;
const BEFORE_PERIOD = new Date('2026-03-01T04:30:00.000Z'); // 23:30 on 28 February in Toronto
const PERIOD_FIRST_HOUR = new Date('2026-03-01T05:30:00.000Z'); // 00:30 on 1 March
const PERIOD_LAST_HOUR = new Date('2026-07-01T03:30:00.000Z'); // 23:30 on 30 June
const AFTER_PERIOD = new Date('2026-07-01T04:30:00.000Z'); // 00:30 on 1 July

const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);

describe.each(PROCESS_ZONES)('donation year and period boundaries — process TZ=$zone', (processZone) => {
  const donationsRepo = new DonationsRepo();
  const receiptsRepo = new ReceiptsRepo();
  const periodsRepo = new DonationPeriodsRepo();
  const controller = new DonationsController();
  let tenantId: string;
  let userId: string;
  let personId: string;
  let campaignId: string;

  beforeAll(() => {
    process.env['TZ'] = processZone.zone;
  });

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
    vi.useRealTimers();
    await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('donation_periods').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.updateTable('tenants').set({ admin_id: null }).where('id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function insertGift(at: Date, amount: number = GIFT_CENTS): Promise<void> {
    await db
      .insertInto('donations')
      .values({
        tenant_id: tenantId,
        person_id: personId,
        campaign_id: campaignId,
        amount,
        status: 'succeeded',
        created_at: at,
      })
      .execute();
  }

  async function insertPeriod(): Promise<void> {
    await db
      .insertInto('donation_periods')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: PERIOD_NAME,
        start_date: PERIOD_FIRST_DAY,
        end_date: PERIOD_LAST_DAY,
        limit_amount: PERIOD_LIMIT_CENTS,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  }

  /** What each of the five year queries finds for the test donor in `year`. */
  async function yearQueries(year: number): Promise<{
    totalCents: number;
    donorCount: number;
    statementDonors: string[];
    giftsForYear: number;
    unreceiptedGifts: number;
  }> {
    const donors = await receiptsRepo.listStatementDonors(tenantId, year, null, 10);
    return {
      totalCents: await donationsRepo.getPersonCumulativeDonations(tenantId, personId, year),
      donorCount: await receiptsRepo.countStatementDonors(tenantId, year),
      statementDonors: donors.map((d) => String(d.person_id)),
      giftsForYear: (await receiptsRepo.getSucceededDonationsForPersonYear(tenantId, personId, year)).length,
      unreceiptedGifts: (await receiptsRepo.getUnreceiptedSucceededDonations(tenantId, personId, year)).length,
    };
  }

  const oneGift = (): object => ({
    totalCents: GIFT_CENTS,
    donorCount: 1,
    statementDonors: [personId],
    giftsForYear: 1,
    unreceiptedGifts: 1,
  });
  const NO_GIFTS = { totalCents: 0, donorCount: 0, statementDonors: [], giftsForYear: 0, unreceiptedGifts: 0 };

  it('control: the process time zone is the one this pass names', () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(processZone.januaryOffsetMinutes);
  });

  it('control: a gift on 2026-06-15 is counted in 2026 by every year query', async () => {
    await insertGift(JUNE_GIFT);

    expect(await yearQueries(TAX_YEAR)).toEqual(oneGift());
  });

  // PAY-3 (REVIEW10.md): the receipt prints this gift as 31 December 2026, so every year query has
  // to find it in 2026 and none may find it in 2027.
  it('a gift at 20:00 Toronto time on 31 December 2026 is in 2026 and not in 2027', async () => {
    await insertGift(NEW_YEARS_EVE_2026_TORONTO);

    expect(await yearQueries(TAX_YEAR)).toEqual(oneGift());
    expect(await yearQueries(TAX_YEAR + 1)).toEqual(NO_GIFTS);
  });

  it('a gift at 21:00 Toronto time on 31 December 2025 is in 2025 and not in 2026', async () => {
    await insertGift(NEW_YEARS_EVE_2025_TORONTO);

    expect(await yearQueries(TAX_YEAR)).toEqual(NO_GIFTS);
    expect(await yearQueries(TAX_YEAR - 1)).toEqual(oneGift());
  });

  it('the year starts at midnight Toronto time on 1 January and stops just before the next one', async () => {
    await insertGift(new Date('2026-01-01T05:00:00.000Z'), 1); // 00:00:00.000 on 1 January 2026
    await insertGift(new Date('2027-01-01T04:59:59.999Z'), 20); // 23:59:59.999 on 31 December 2026
    await insertGift(new Date('2027-01-01T05:00:00.000Z'), 300); // 00:00:00.000 on 1 January 2027
    await insertGift(new Date('2026-01-01T04:59:59.999Z'), 4000); // 23:59:59.999 on 31 December 2025

    expect(await donationsRepo.getPersonCumulativeDonations(tenantId, personId, TAX_YEAR)).toBe(21);
    expect(await donationsRepo.getPersonCumulativeDonations(tenantId, personId, TAX_YEAR + 1)).toBe(300);
    expect(await donationsRepo.getPersonCumulativeDonations(tenantId, personId, TAX_YEAR - 1)).toBe(4000);
    expect(await receiptsRepo.getSucceededDonationsForPersonYear(tenantId, personId, TAX_YEAR)).toHaveLength(2);
    expect(await receiptsRepo.getUnreceiptedSucceededDonations(tenantId, personId, TAX_YEAR)).toHaveLength(2);
  });

  // N-10 (REVIEW10.md): the period total has to count the whole of the period's last day in Toronto.
  it('the period total counts a gift at 23:30 Toronto time on the last day, and nothing outside the period', async () => {
    await insertGift(BEFORE_PERIOD, 1);
    await insertGift(PERIOD_FIRST_HOUR, 20);
    await insertGift(PERIOD_LAST_HOUR, 300);
    await insertGift(AFTER_PERIOD, 4000);

    expect(
      await donationsRepo.getPersonCumulativeDonationsForPeriod(
        tenantId,
        personId,
        campaignId,
        PERIOD_FIRST_DAY,
        PERIOD_LAST_DAY,
      ),
    ).toBe(320);
    // An open-ended period has a start and no end.
    expect(
      await donationsRepo.getPersonCumulativeDonationsForPeriod(tenantId, personId, campaignId, PERIOD_FIRST_DAY, null),
    ).toBe(4320);
  });

  it('a period is active from midnight Toronto time on its first day to the end of its last day', async () => {
    await insertPeriod();

    expect(await periodsRepo.getActivePeriodForToday(tenantId, campaignId, BEFORE_PERIOD)).toBeNull();
    expect((await periodsRepo.getActivePeriodForToday(tenantId, campaignId, PERIOD_FIRST_HOUR))?.name).toBe(
      PERIOD_NAME,
    );
    expect((await periodsRepo.getActivePeriodForToday(tenantId, campaignId, PERIOD_LAST_HOUR))?.name).toBe(PERIOD_NAME);
    expect(await periodsRepo.getActivePeriodForToday(tenantId, campaignId, AFTER_PERIOD)).toBeNull();
  });

  it('the period dates read back from the database are the calendar dates that were stored', async () => {
    await insertPeriod();

    const period = await periodsRepo.getActivePeriodForToday(tenantId, campaignId, PERIOD_LAST_HOUR);
    // This is the conversion the controller applies before asking for the period total.
    expect(period?.start_date && dateColumnString(period.start_date)).toBe(PERIOD_FIRST_DAY);
    expect(period?.end_date && dateColumnString(period.end_date)).toBe(PERIOD_LAST_DAY);
  });

  it('at 23:45 Toronto time on the last day, the period limit still applies and counts that evening’s gift', async () => {
    await insertPeriod();
    await insertGift(PERIOD_LAST_HOUR, GIFT_CENTS);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-01T03:45:00.000Z'));

    // $50 already given tonight + $60 would pass the $100 period limit.
    const over = await controller.checkEligibility(tenantId, personId, 6000, {});
    expect(over.eligible).toBe(false);
    expect(over.reason).toContain(`during the "${PERIOD_NAME}" period`);
    expect(over.reason).toContain('Already donated: CA$50.00.');

    // $50 + $50 reaches the limit without passing it.
    const atLimit = await controller.checkEligibility(tenantId, personId, 5000, {});
    expect(atLimit.eligible).toBe(true);
  });

  it('with no period, "this year" is the year in Toronto: 2026 until midnight Toronto time on 1 January 2027', async () => {
    await db
      .insertInto('settings')
      .values({
        tenant_id: tenantId,
        key: 'donations.limit',
        value: JSON.stringify(100) as any, // $100 a year
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await insertGift(new Date('2026-12-30T17:00:00.000Z'), GIFT_CENTS);
    vi.useFakeTimers({ toFake: ['Date'] });

    // 22:00 on 31 December 2026 in Toronto; already 2027 in UTC. The 2026 gift still counts.
    vi.setSystemTime(new Date('2027-01-01T03:00:00.000Z'));
    const sameYear = await controller.checkEligibility(tenantId, personId, 6000, {});
    expect(sameYear.eligible).toBe(false);
    expect(sameYear.reason).toContain('this year');
    expect(sameYear.reason).toContain('Already donated: CA$50.00.');

    // 00:30 on 1 January 2027 in Toronto: a new year, so the 2026 gift no longer counts.
    vi.setSystemTime(new Date('2027-01-01T05:30:00.000Z'));
    const nextYear = await controller.checkEligibility(tenantId, personId, 6000, {});
    expect(nextYear.eligible).toBe(true);
  });
});
