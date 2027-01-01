import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import { torontoDateString } from '../../lib/pdf/pdf-common';
import { runWithTenant } from '../../lib/tenant-context';
import { DonationsController, parseGiftDate } from './controller';
import { torontoYear } from '../../lib/donation-time';

/** "YYYY-MM-DD" shifted by whole calendar days, without dragging in a timezone library. */
function shiftDays(isoDate: string, days: number): string {
  const shifted = new Date(`${isoDate}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

async function cleanTenant(db: any, tenantId: string, _personId: string) {
  await db
    .updateTable('tenants')
    .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
    .where('id', '=', tenantId)
    .execute();
  await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donation_pledges').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donation_periods').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

async function createTestSeed(db: any) {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const personId = rand();

  await db
    .insertInto('tenants')
    .values({
      id: tenantId,
      name: 'Test Tenant Donations',
    })
    .execute();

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

  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Test Campaign',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db
    .insertInto('households')
    .values({
      id: householdId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();

  await db
    .updateTable('tenants')
    .set({ admin_id: userId, createdby_id: userId, placeholder_household_id: householdId })
    .where('id', '=', tenantId)
    .execute();

  // Create a person
  await db
    .insertInto('persons' as any)
    .values({
      id: personId,
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: householdId,
      first_name: 'John',
      last_name: 'Doe',
      email: 'john.doe@example.com',
      createdby_id: userId,
      updatedby_id: userId,
    } as any)
    .execute();

  return { tenantId, userId, campaignId, householdId, personId };
}

describe('DonationsController Unit & Integration', () => {
  const controller = new DonationsController();
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let userId: string;
  let personId: string;
  let campaignId: string;

  beforeEach(async () => {
    const seed = await createTestSeed(db);
    tenantId = seed.tenantId;
    userId = seed.userId;
    campaignId = seed.campaignId;
    personId = seed.personId;
  });

  afterEach(async () => {
    await cleanTenant(db, tenantId, personId);
  });

  describe('Tax Credit Calculation', () => {
    it('should return 0 when no tiers are provided', () => {
      const credit = controller.calculateTaxCredit(10000, 0, []);
      expect(credit).toBe(0);
    });

    it('should calculate correct credit with progressive tiers', () => {
      const tiers = [
        { limit: 500, rate: 0.75 },
        { limit: 1000, rate: 0.5 },
        { limit: 2000, rate: 0.4 },
      ];

      // Test 1: $500 donation under $500 tier
      const credit1 = controller.calculateTaxCredit(50000, 0, tiers);
      expect(credit1).toBe(37500); // 500 * 0.75 = 375

      // Test 2: $100 donation when cumulative is already $500
      const credit2 = controller.calculateTaxCredit(10000, 50000, tiers);
      expect(credit2).toBe(5000); // 100 * 0.50 = 50

      // Test 3: $1000 donation starting at $250 cumulative
      // - Next $250 goes to Tier 1 ($250-$500) -> 250 * 0.75 = 187.5
      // - Next $500 goes to Tier 2 ($500-$1000) -> 500 * 0.50 = 250.0
      // - Remaining $250 goes to Tier 3 ($1000-$2000) -> 250 * 0.40 = 100.0
      // - Total: 187.5 + 250 + 100 = 537.5 -> rounded to 538
      const credit3 = controller.calculateTaxCredit(100000, 25000, tiers);
      expect(credit3).toBe(53750); // in cents, so 537.5 * 100 = 53750
    });
  });

  describe('Eligibility Check', () => {
    it('should block donation if it exceeds the annual limit', async () => {
      // Set limit in settings
      await db
        .insertInto('settings')
        .values({
          tenant_id: tenantId,
          key: 'donations.limit',
          value: JSON.stringify(1500) as any, // $1500 limit
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();

      // Record a prior successful donation of $1000
      await db
        .insertInto('donations')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          amount: 100000,
          status: 'succeeded',
        })
        .execute();

      // Attempt $600 donation -> cumulative would be 1600 > 1500 limit
      const check = await controller.checkEligibility(tenantId, personId, 60000, {});
      expect(check.eligible).toBe(false);
      expect(check.reason).toContain('exceeds the maximum limit of');
      // Staff read what this person already gave; the public page must not say it.
      expect(check.reason).toContain('Already donated: CA$1,000.00');
      expect(check.publicReason).toContain('contribution limit of CA$1,500.00');
      expect(check.publicReason).not.toContain('1,000');
      expect(check.publicReason).not.toContain('additional allowed');
    });

    // C3:MONEY-5, M1:FIN-12. 1025.1 * 100 is 102509.99999999999 and 0.29 * 100 is 28.999999999999996.
    it.each([
      [1025, 102_500],
      [1025.1, 102_510],
      [1050.35, 105_035],
      [0.29, 29],
    ])('accepts a gift of exactly a yearly limit of %d and refuses one cent more', async (dollars, limitCents) => {
      await db
        .insertInto('settings')
        .values({ tenant_id: tenantId, key: 'donations.limit', value: JSON.stringify(dollars) })
        .execute();
      expect((await controller.checkEligibility(tenantId, personId, limitCents, {})).eligible).toBe(true);
      expect((await controller.checkEligibility(tenantId, personId, limitCents + 1, {})).eligible).toBe(false);
    });

    // money2-6
    it('states the limit in the workspace currency', async () => {
      await db
        .insertInto('settings')
        .values({
          tenant_id: tenantId,
          key: 'organization.currency',
          value: JSON.stringify('GBP') as any,
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
      const once = await controller.checkEligibility(tenantId, personId, 240_001, {});
      const monthly = await controller.checkEligibility(tenantId, personId, 20_001, {}, { isRecurring: true });
      for (const text of [once.reason, once.publicReason, monthly.reason, monthly.publicReason]) {
        expect(text).toContain('£2,400.00');
        expect(text).not.toContain('$');
      }
    });

    describe('each campaign has its own limit', () => {
      const otherCampaign = async (): Promise<string> => {
        const row = await db
          .insertInto('campaigns')
          .values({
            tenant_id: tenantId,
            admin_id: userId,
            name: 'Election',
            kind: 'election',
            createdby_id: userId,
            updatedby_id: userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return String(row.id);
      };
      const give = (toCampaign: string, amount: number) =>
        db
          .insertInto('donations')
          .values({ tenant_id: tenantId, campaign_id: toCampaign, person_id: personId, amount, status: 'succeeded' })
          .execute();
      const mayGive = async (toCampaign: string, cents: number) =>
        (await controller.checkEligibility(tenantId, personId, cents, {}, { campaignId: toCampaign })).eligible;

      it('allows $2,400 a year when the workspace set no limit, and ignores gifts to other campaigns', async () => {
        const election = await otherCampaign();
        await give(campaignId, 240_000);
        expect(await mayGive(campaignId, 500)).toBe(false);
        expect(await mayGive(election, 240_000)).toBe(true);
        expect(await mayGive(election, 240_001)).toBe(false);
      });

      it('uses a limit period only for the campaign it belongs to', async () => {
        const election = await otherCampaign();
        await controller.createDonationPeriod(tenantId, userId, {
          name: 'Writ period',
          start_date: '2020-01-01',
          limit_amount: 10_000,
          campaign_id: election,
        });
        expect(await mayGive(election, 10_001)).toBe(false);
        expect(await mayGive(campaignId, 10_001)).toBe(true);
      });

      // S1:SCOPE-5: the person page always showed the room left for the office.
      describe('the room shown on the person page', () => {
        const room = async (campaign?: string) =>
          (await controller.getDonationStats(tenantId, personId, campaign)).remainingAmount;

        it('is that of the campaign asked for, the same one the gift is checked against', async () => {
          const election = await otherCampaign();
          await give(campaignId, 240_000);
          await give(election, 40_000);
          expect(await room(election)).toBe(2000);
          expect(await mayGive(election, 200_000)).toBe(true);
          expect(await mayGive(election, 200_001)).toBe(false);
          expect(await room(campaignId)).toBe(0);
          expect(await mayGive(campaignId, 500)).toBe(false);
        });

        it('can still be read for an archived campaign', async () => {
          const election = await otherCampaign();
          await give(election, 40_000);
          await db.updateTable('campaigns').set({ status: 'archived' }).where('id', '=', election).execute();
          expect(await room(election)).toBe(2000);
        });

        it('is refused for a campaign of another workspace', async () => {
          const other = await createTestSeed(db);
          await expect(room(other.campaignId)).rejects.toThrow('We couldn’t find that campaign.');
          await cleanTenant(db, other.tenantId, other.personId);
        });
      });
    });

    describe('monthly gifts under the yearly limit', () => {
      const LIMIT_DOLLARS = 1200;

      beforeEach(async () => {
        await db
          .insertInto('settings')
          .values({
            tenant_id: tenantId,
            key: 'donations.limit',
            value: JSON.stringify(LIMIT_DOLLARS) as any,
            createdby_id: userId,
            updatedby_id: userId,
          })
          .execute();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      const giveInOctober = async (alreadyGivenCents: number) => {
        // Only the clock: the database driver needs its real timers.
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-22T16:00:00Z') });
        await db
          .insertInto('donations')
          .values({
            tenant_id: tenantId,
            campaign_id: campaignId,
            person_id: personId,
            amount: alreadyGivenCents,
            status: 'succeeded',
            created_at: new Date('2026-03-01T16:00:00Z'),
          })
          .execute();
      };

      it('counts only the payments left this year', async () => {
        await giveInOctober(90_000);
        // October, November and December: $900 + 3 × $100 is exactly the limit.
        expect(
          (await controller.checkEligibility(tenantId, personId, 10_000, {}, { isRecurring: true })).eligible,
        ).toBe(true);
      });

      it('refuses when the payments left this year pass the limit', async () => {
        await giveInOctober(90_001);
        const check = await controller.checkEligibility(tenantId, personId, 10_000, {}, { isRecurring: true });
        expect(check.eligible).toBe(false);
        expect(check.publicReason).not.toContain('900');
      });

      it('refuses an amount that passes the limit over a full year', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T17:00:00Z') });
        const check = await controller.checkEligibility(tenantId, personId, 10_001, {}, { isRecurring: true });
        expect(check.eligible).toBe(false);
        expect(check.reason).toContain('over a full year');
      });
    });

    it('should block donation if residency restrictions are violated', async () => {
      // Restrict residency to CA and province ON
      await db
        .insertInto('settings')
        .values([
          {
            tenant_id: tenantId,
            key: 'donations.restrict_residency',
            value: JSON.stringify(true) as any,
            createdby_id: userId,
            updatedby_id: userId,
          },
          {
            tenant_id: tenantId,
            key: 'donations.allowed_countries',
            value: JSON.stringify('CA') as any,
            createdby_id: userId,
            updatedby_id: userId,
          },
          {
            tenant_id: tenantId,
            key: 'donations.allowed_regions',
            value: JSON.stringify('ON') as any,
            createdby_id: userId,
            updatedby_id: userId,
          },
        ])
        .execute();

      // Non-matching state: QC
      const check1 = await controller.checkEligibility(tenantId, personId, 10000, { country: 'CA', state: 'QC' });
      expect(check1.eligible).toBe(false);
      expect(check1.reason).toContain('allowed provinces/states: ON');

      // Matching state: ON
      const check2 = await controller.checkEligibility(tenantId, personId, 10000, { country: 'CA', state: 'ON' });
      expect(check2.eligible).toBe(true);
    });

    /** Turn on the residency restriction with the given country and region lists. */
    async function setResidency(countries: string, regions: string): Promise<void> {
      await db
        .insertInto('settings')
        .values([
          {
            tenant_id: tenantId,
            key: 'donations.restrict_residency',
            value: JSON.stringify(true) as any,
            createdby_id: userId,
            updatedby_id: userId,
          },
          {
            tenant_id: tenantId,
            key: 'donations.allowed_countries',
            value: JSON.stringify(countries) as any,
            createdby_id: userId,
            updatedby_id: userId,
          },
          {
            tenant_id: tenantId,
            key: 'donations.allowed_regions',
            value: JSON.stringify(regions) as any,
            createdby_id: userId,
            updatedby_id: userId,
          },
        ])
        .execute();
    }

    // A configured region list is a closed list. Two countries are allowed but only Ontario is
    // listed as a region, so a New York donor is refused: their country contributes no region to
    // the list, and this gate fails closed rather than waving them through.
    it('refuses a donor from an allowed country that has no region on the allowed list', async () => {
      await setResidency('CA,US', 'ON');

      const check = await controller.checkEligibility(tenantId, personId, 10000, { country: 'US', state: 'NY' });
      expect(check.eligible).toBe(false);
      expect(check.reason).toContain('allowed provinces/states: ON');
    });

    it('accepts a donor who lives in the one allowed region', async () => {
      await setResidency('CA,US', 'ON');

      const check = await controller.checkEligibility(tenantId, personId, 10000, { country: 'CA', state: 'ON' });
      expect(check.eligible).toBe(true);
    });

    it('refuses a donor with no province or state once regions are configured', async () => {
      await setResidency('CA,US', 'ON');

      const check = await controller.checkEligibility(tenantId, personId, 10000, { country: 'CA', state: '' });
      expect(check.eligible).toBe(false);
      expect(check.reason).toContain('allowed provinces/states: ON');
    });

    // No region list here: the country rule alone has to refuse.
    it.each([
      ['another country', { country: 'US', state: 'NY' }],
      ['another country written as a name', { country: 'United States' }],
      ['an empty country', { country: '', state: 'ON' }],
      ['no country', {}],
    ])('refuses a donor with %s when only the country is restricted', async (_donor, address) => {
      await setResidency('CA', '');

      const check = await controller.checkEligibility(tenantId, personId, 10000, address);
      expect(check).toMatchObject({
        eligible: false,
        reason: 'Donor must reside in one of the allowed countries: CA.',
      });
      expect((await controller.checkEligibility(tenantId, personId, 10000, { country: 'CA' })).eligible).toBe(true);
    });

    // The Record-donation dialog and older household records spell the country out; the settings
    // page writes ISO codes. The check folds the name to its code before comparing.
    it('accepts a country written as a name against a country list written in codes', async () => {
      await setResidency('CA', '');

      const check = await controller.checkEligibility(tenantId, personId, 10000, {
        country: 'Canada',
        state: 'ON',
      });
      expect(check.eligible).toBe(true);
    });
  });

  describe('Donations ledger (getAll + summary)', () => {
    /** One pledge + three gifts: a plain one-time gift, a monthly installment, and a refund. */
    async function seedLedger(): Promise<void> {
      const pledge = await db
        .insertInto('donation_pledges')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          stripe_subscription_id: `sub_${tenantId}`,
          monthly_amount: 2500,
          status: 'active',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      await db
        .insertInto('donations')
        .values([
          {
            tenant_id: tenantId,
            campaign_id: campaignId,
            person_id: personId,
            amount: 50000,
            status: 'succeeded',
            method: 'card',
          },
          {
            tenant_id: tenantId,
            campaign_id: campaignId,
            person_id: personId,
            pledge_id: pledge.id,
            amount: 2500,
            status: 'succeeded',
            method: 'card',
          },
          {
            tenant_id: tenantId,
            campaign_id: campaignId,
            person_id: personId,
            amount: 99900,
            status: 'refunded',
            method: 'card',
          },
        ])
        .execute();
    }

    it('pages succeeded gifts with a total count and joined donor details', async () => {
      await seedLedger();

      const page = await controller.getAllWithCounts(tenantId, { startRow: 0, endRow: 1 });
      expect(page.count).toBe(2); // the refunded gift is not in the ledger
      expect(page.rows).toHaveLength(1); // one page of one row, not everything
      expect(String(page.rows[0]['person_first_name'])).toBe('John');
      expect(page.rows[0]['receipt_status']).toBe('none');
    });

    it('excludes pledge installments when the one-time scope filter is set', async () => {
      await seedLedger();

      const oneTime = await controller.getAllWithCounts(tenantId, {
        startRow: 0,
        endRow: 50,
        filterModel: { donation_scope: { value: 'one-time' } },
      });
      expect(oneTime.count).toBe(1);
      expect(oneTime.rows[0]['pledge_id']).toBeNull();
    });

    it('searches by donor name server-side', async () => {
      await seedLedger();

      const hit = await controller.getAllWithCounts(tenantId, { startRow: 0, endRow: 50, searchStr: 'john' });
      expect(hit.count).toBe(2);

      const miss = await controller.getAllWithCounts(tenantId, { startRow: 0, endRow: 50, searchStr: 'nobody' });
      expect(miss.count).toBe(0);
    });

    it('computes the header tiles in SQL, scoped like the tabs', async () => {
      await seedLedger();

      const all = await controller.getDonationsLedgerSummary(tenantId, 'all');
      expect(all.totalCents).toBe(52500);
      expect(all.totalCount).toBe(2);
      expect(all.thisMonthCents).toBe(52500); // both gifts were just created
      expect(all.activePledgeCount).toBe(1);
      expect(all.acknowledgedThisMonth).toBe(0); // no receipts issued in this seed

      const oneTime = await controller.getDonationsLedgerSummary(tenantId, 'one-time');
      expect(oneTime.totalCents).toBe(50000);
      expect(oneTime.totalCount).toBe(1);
    });

    // money2-6: a gift keeps the currency it was charged in, so amounts are added per currency.
    it('gives the currency of every gift and pledge, and the totals of each currency', async () => {
      await seedLedger();
      await db
        .insertInto('donations')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          amount: 700,
          currency: 'USD',
          status: 'succeeded',
          method: 'card',
        })
        .execute();
      await db.updateTable('donation_pledges').set({ currency: 'USD' }).where('tenant_id', '=', tenantId).execute();

      const page = await controller.getAllWithCounts(tenantId, { startRow: 0, endRow: 50 });
      expect(page.rows.map((row) => [row['amount'], row['currency']]).sort()).toEqual([
        [2500, 'CAD'],
        [50000, 'CAD'],
        [700, 'USD'],
      ]);
      expect((await controller.getTenantPledgesList(tenantId)).map((pledge) => pledge.currency)).toEqual(['USD']);

      const all = await controller.getDonationsLedgerSummary(tenantId, 'all');
      expect(all.byCurrency).toEqual([
        {
          currency: 'CAD',
          totalCents: 52500,
          totalCount: 2,
          thisMonthCents: 52500,
          thisMonthCount: 2,
          lastMonthCents: 0,
        },
        { currency: 'USD', totalCents: 700, totalCount: 1, thisMonthCents: 700, thisMonthCount: 1, lastMonthCents: 0 },
      ]);
      expect(all.totalCount).toBe(3);

      const oneTime = await controller.getDonationsLedgerSummary(tenantId, 'one-time');
      expect(oneTime.byCurrency.map((row) => [row.currency, row.totalCents])).toEqual([
        ['CAD', 50000],
        ['USD', 700],
      ]);
    });
  });

  it('lists the next payment of a monthly gift as a plain calendar day', async () => {
    const pledge = {
      tenant_id: tenantId,
      campaign_id: campaignId,
      person_id: personId,
      monthly_amount: 2500,
      createdby_id: userId,
      updatedby_id: userId,
    };
    await db
      .insertInto('donation_pledges')
      .values([
        { ...pledge, next_billing_date: '2027-01-15' },
        { ...pledge, next_billing_date: null },
      ])
      .execute();
    const days = (await controller.getTenantPledgesList(tenantId)).map((p) => p.next_billing_date);
    expect(days).toHaveLength(2);
    expect(days).toEqual(expect.arrayContaining(['2027-01-15', null]));
  });

  describe('Refunds & chargebacks', () => {
    const year = torontoYear(new Date());

    async function seedSucceededDonation(paymentIntentId: string, amount = 50000): Promise<string> {
      const row = await db
        .insertInto('donations')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          amount,
          status: 'succeeded',
          stripe_payment_intent_id: paymentIntentId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    }

    async function statusOf(id: string): Promise<{ status: string; refunded_at: Date | null }> {
      const row = await db
        .selectFrom('donations')
        .select(['status', 'refunded_at'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      return { status: String(row.status), refunded_at: row.refunded_at };
    }

    it('reverses a refunded donation and drops it from cumulative totals', async () => {
      const id = await seedSucceededDonation('pi_refund_1');
      expect(await controller.getPersonCumulativeDonations(tenantId, personId, year)).toBe(50000);

      const reversed = await controller.reverseDonation(tenantId, userId, {
        paymentIntentId: 'pi_refund_1',
        invoiceId: null,
        status: 'refunded',
      });
      expect(reversed).toBe(true);

      const after = await statusOf(id);
      expect(after.status).toBe('refunded');
      expect(after.refunded_at).not.toBeNull();
      // Cumulative totals count only 'succeeded', so the reversed gift no longer counts.
      expect(await controller.getPersonCumulativeDonations(tenantId, personId, year)).toBe(0);
    });

    it('counts only the amount kept after a partial refund, in totals, limits and the ledger', async () => {
      const id = await seedSucceededDonation('pi_partial_totals', 50000);
      await controller.recordPartialRefund(tenantId, userId, {
        paymentIntentId: 'pi_partial_totals',
        invoiceId: null,
        refundedCents: 20000,
      });

      expect((await statusOf(id)).status).toBe('succeeded');
      expect(await controller.getPersonCumulativeDonations(tenantId, personId, year)).toBe(30000);
      const summary = await controller.getDonationsLedgerSummary(tenantId, 'all');
      expect([summary.totalCents, summary.thisMonthCents]).toEqual([30000, 30000]);
      const ledger = await controller.getAllWithCounts(tenantId, {
        startRow: 0,
        endRow: 50,
        filterModel: { amount: { op: 'equals', value: '300' } },
      });
      expect(ledger.rows.map((row) => [row['amount'], row['refunded_amount']])).toEqual([[30000, 20000]]);

      const activity = await db
        .selectFrom('user_activity')
        .select('activity')
        .where('tenant_id', '=', tenantId)
        .execute();
      expect(activity.map((row: { activity: string }) => row.activity)).toContain(
        'CA$200.00 of a CA$500.00 donation refunded, CA$300.00 kept',
      );
    });

    async function historyOf(entity: string, id: string): Promise<string[]> {
      const page = await new UserActivityRepo().getForEntity(tenantId, entity, id);
      return page.rows.map((row) => row.activity);
    }

    it('writes what happens to a gift in the history of that gift, and only there', async () => {
      const record = (sessionId: string, cents: number, donor: string | null) =>
        controller.recordSuccessfulDonation(
          tenantId,
          donor,
          cents,
          sessionId,
          'ON',
          'CA',
          userId,
          undefined,
          'card',
          campaignId,
          `pi_${sessionId}`,
        );
      const first = await record('cs_first', 5000, personId);
      const second = await record('cs_second', 700, personId);
      await controller.recordPartialRefund(tenantId, userId, {
        paymentIntentId: 'pi_cs_first',
        invoiceId: null,
        refundedCents: 1000,
      });

      expect(await historyOf('donations', String(first.id))).toEqual([
        'CA$10.00 of a CA$50.00 donation refunded, CA$40.00 kept',
        'Collected a donation of CA$50.00',
      ]);
      expect(await historyOf('donations', String(second.id))).toEqual(['Collected a donation of CA$7.00']);
      expect(await historyOf('persons', personId)).toHaveLength(3);
    });

    it('writes the history of a gift without a donor on file', async () => {
      const gift = await controller.recordSuccessfulDonation(
        tenantId,
        null,
        900,
        'cs_nobody',
        'ON',
        'CA',
        userId,
        undefined,
        'card',
        campaignId,
      );
      expect(await historyOf('donations', String(gift.id))).toEqual(['Collected a donation of CA$9.00']);
    });

    it('shows each event once in the activity list of the workspace', async () => {
      await controller.recordSuccessfulDonation(
        tenantId,
        personId,
        900,
        'cs_once',
        'ON',
        'CA',
        userId,
        undefined,
        'card',
        campaignId,
      );
      const feed = await new UserActivityRepo().getAllWithUser(tenantId, {});
      expect(feed.rows.map((row) => [row.activity, row.entity])).toEqual([
        ['Collected a donation of CA$9.00', 'persons'],
      ]);
      expect(feed.count).toBe(1);
    });

    // money2-6
    it('writes activity entries in the currency that was charged', async () => {
      await controller.recordNewPledge(
        tenantId,
        personId,
        2500,
        'sub_gbp',
        null,
        'ON',
        'CA',
        userId,
        campaignId,
        'gbp',
      );
      const id = await seedSucceededDonation('pi_gbp', 5050);
      await db
        .updateTable('donations')
        .set({ currency: 'GBP' })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', id)
        .execute();
      const change = { paymentIntentId: 'pi_gbp', invoiceId: null };
      await controller.reverseDonation(tenantId, userId, { ...change, status: 'disputed' });
      await controller.restoreDisputedDonation(tenantId, userId, change);
      await controller.recordSuccessfulDonation(
        tenantId,
        personId,
        700,
        'cs_eur',
        'ON',
        'CA',
        userId,
        null,
        'card',
        campaignId,
        null,
        null,
        undefined,
        'eur',
      );

      const rows = await db.selectFrom('user_activity').select('activity').where('tenant_id', '=', tenantId).execute();
      expect(rows.map((row: { activity: string }) => row.activity)).toEqual(
        expect.arrayContaining([
          'Started a monthly pledge of £25.00/month',
          'Donation of £50.50 disputed (chargeback)',
          'Donation of £50.50 chargeback resolved in your favour',
          'Collected a donation of €7.00',
        ]),
      );
    });

    it('does not record a partial refund on a gift of another workspace', async () => {
      await seedSucceededDonation('pi_partial_scope', 50000);
      const matched = await controller.recordPartialRefund('1', userId, {
        paymentIntentId: 'pi_partial_scope',
        invoiceId: null,
        refundedCents: 20000,
      });
      expect(matched).toBe(false);
      expect(await controller.getPersonCumulativeDonations(tenantId, personId, year)).toBe(50000);
    });

    it('is idempotent on a repeated refund webhook', async () => {
      const id = await seedSucceededDonation('pi_refund_2');
      await controller.reverseDonation(tenantId, userId, {
        paymentIntentId: 'pi_refund_2',
        invoiceId: null,
        status: 'refunded',
      });
      const first = await statusOf(id);
      const again = await controller.reverseDonation(tenantId, userId, {
        paymentIntentId: 'pi_refund_2',
        invoiceId: null,
        status: 'refunded',
      });
      expect(again).toBe(true);
      const second = await statusOf(id);
      expect(second.status).toBe('refunded');
      expect(second.refunded_at?.getTime()).toBe(first.refunded_at?.getTime());
    });

    it('returns false when no donation matches the reversal', async () => {
      const matched = await controller.reverseDonation(tenantId, userId, {
        paymentIntentId: 'pi_does_not_exist',
        invoiceId: null,
        status: 'refunded',
      });
      expect(matched).toBe(false);
    });

    it('correlates a subscription refund by invoice id', async () => {
      // Recurring installments are keyed by invoice id in stripe_session_id, not payment intent.
      await db
        .insertInto('donations')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          person_id: personId,
          amount: 2500,
          status: 'succeeded',
          stripe_session_id: 'in_invoice_1',
        })
        .execute();

      const reversed = await controller.reverseDonation(tenantId, userId, {
        paymentIntentId: null,
        invoiceId: 'in_invoice_1',
        status: 'refunded',
      });
      expect(reversed).toBe(true);
    });

    it('excludes a disputed donation from totals, then restores it when the dispute is won', async () => {
      const id = await seedSucceededDonation('pi_dispute_1');
      await controller.reverseDonation(tenantId, userId, {
        paymentIntentId: 'pi_dispute_1',
        invoiceId: null,
        status: 'disputed',
      });
      expect((await statusOf(id)).status).toBe('disputed');
      expect(await controller.getPersonCumulativeDonations(tenantId, personId, year)).toBe(0);

      const restored = await controller.restoreDisputedDonation(tenantId, userId, {
        paymentIntentId: 'pi_dispute_1',
        invoiceId: null,
      });
      expect(restored).toBe(true);
      const after = await statusOf(id);
      expect(after.status).toBe('succeeded');
      expect(after.refunded_at).toBeNull();
      expect(await controller.getPersonCumulativeDonations(tenantId, personId, year)).toBe(50000);
    });

    it('does not restore a genuine refund (only disputed rows)', async () => {
      const id = await seedSucceededDonation('pi_refund_3');
      await controller.reverseDonation(tenantId, userId, {
        paymentIntentId: 'pi_refund_3',
        invoiceId: null,
        status: 'refunded',
      });
      const restored = await controller.restoreDisputedDonation(tenantId, userId, {
        paymentIntentId: 'pi_refund_3',
        invoiceId: null,
      });
      expect(restored).toBe(true); // idempotent no-op
      expect((await statusOf(id)).status).toBe('refunded');
    });
  });

  describe('a gift recorded by hand', () => {
    const address = { street: '12 Maple Ave', city: 'Ottawa', state: 'ON', zip: 'K1A 0A1', country: 'Canada' };
    const auth = () => ({ tenant_id: tenantId, user_id: userId });
    const gifts = () => db.selectFrom('donations').selectAll().where('tenant_id', '=', tenantId).execute();

    it('keeps the amount, how it was paid, the day it was given and the mailing address', async () => {
      await controller.recordManualDonation(auth(), personId, 1999, 'check', campaignId, address, '2024-12-31');

      const rows = await gifts();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        person_id: personId,
        campaign_id: campaignId,
        amount: 1999,
        method: 'check',
        status: 'succeeded',
        stripe_session_id: null,
        ...address,
      });
      // The day a receipt prints, in the time zone every gift is read in.
      expect(torontoDateString(rows[0].created_at)).toBe('2024-12-31');
    });

    it('is refused for a person of another workspace', async () => {
      const other = await createTestSeed(db);
      try {
        await expect(
          controller.recordManualDonation(auth(), other.personId, 1999, 'cash', campaignId, address),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(await gifts()).toEqual([]);
      } finally {
        await cleanTenant(db, other.tenantId, other.personId);
      }
    });

    it.each(['street', 'city', 'state', 'zip', 'country'] as const)(
      'is refused without the %s, which a receipt must print',
      async (field) => {
        await expect(
          controller.recordManualDonation(auth(), personId, 1999, 'cash', campaignId, { ...address, [field]: '' }),
        ).rejects.toThrow(/mailing address/);
        expect(await gifts()).toEqual([]);
      },
    );
  });

  describe('changing and deleting a donation period', () => {
    let other: Awaited<ReturnType<typeof createTestSeed>>;
    const add = async (seed: { tenantId: string; userId: string }, name: string): Promise<string> =>
      String(
        (
          await controller.createDonationPeriod(seed.tenantId, seed.userId, {
            name,
            start_date: '2020-01-01',
            limit_amount: 10_000,
          })
        ).id,
      );
    const periods = async (tenant: string) =>
      (await controller.getDonationPeriods(tenant)).map((row) => [row.name, row.limit_amount]).sort();

    beforeEach(async () => {
      other = await createTestSeed(db);
    });
    afterEach(async () => {
      await cleanTenant(db, other.tenantId, other.personId);
    });

    it('changes the chosen period only', async () => {
      const primary = await add({ tenantId, userId }, 'Primary');
      await add({ tenantId, userId }, 'General');
      const theirs = await add(other, 'Theirs');

      await controller.updateDonationPeriod(tenantId, userId, primary, { limit_amount: 20_000 });
      await expect(
        controller.updateDonationPeriod(tenantId, userId, theirs, { limit_amount: 20_000 }),
      ).rejects.toThrow();

      expect(await periods(tenantId)).toEqual([
        ['General', 10_000],
        ['Primary', 20_000],
      ]);
      expect(await periods(other.tenantId)).toEqual([['Theirs', 10_000]]);
    });

    it('deletes the chosen period only', async () => {
      const primary = await add({ tenantId, userId }, 'Primary');
      await add({ tenantId, userId }, 'General');
      const theirs = await add(other, 'Theirs');

      await controller.deleteDonationPeriod(tenantId, primary);
      await controller.deleteDonationPeriod(tenantId, theirs);

      expect(await periods(tenantId)).toEqual([['General', 10_000]]);
      expect(await periods(other.tenantId)).toEqual([['Theirs', 10_000]]);
    });
  });

  // The people of a workspace are shared between its campaigns. Its money is not.
  it('shows someone who works in one campaign only the gifts, pledges and limits of that campaign', async () => {
    const election = String(
      (
        await db
          .insertInto('campaigns')
          .values({
            tenant_id: tenantId,
            admin_id: userId,
            name: 'Election',
            kind: 'election',
            createdby_id: userId,
            updatedby_id: userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
    for (const [campaign, amount] of [
      [campaignId, 1111],
      [election, 2222],
    ] as const) {
      const by = { tenant_id: tenantId, campaign_id: campaign };
      const audit = { createdby_id: userId, updatedby_id: userId };
      await db
        .insertInto('donations')
        .values({ ...by, person_id: personId, amount, status: 'succeeded' })
        .execute();
      await db
        .insertInto('donation_pledges')
        .values({ ...by, ...audit, person_id: personId, monthly_amount: amount })
        .execute();
      await db
        .insertInto('donation_periods')
        .values({ ...by, ...audit, name: campaign, start_date: '2020-01-01', limit_amount: amount, is_active: true })
        .execute();
    }
    const seen = async () => ({
      gifts: (await controller.getPersonDonationsList(tenantId, personId)).map((row) => row.amount).sort(),
      pledges: (await controller.getTenantPledgesList(tenantId)).map((row) => row.monthly_amount).sort(),
      personPledges: (await controller.getPersonPledges(tenantId, personId)).map((row) => row.monthly_amount).sort(),
      limits: (await controller.getDonationPeriods(tenantId)).map((row) => row.limit_amount).sort(),
    });

    expect(await runWithTenant(tenantId, seen, election)).toEqual({
      gifts: [2222],
      pledges: [2222],
      personPledges: [2222],
      limits: [2222],
    });
    // The same records are all there for someone who works across campaigns.
    const both = [1111, 2222];
    expect(await runWithTenant(tenantId, seen)).toEqual({
      gifts: both,
      pledges: both,
      personPledges: both,
      limits: both,
    });
  });
});

/**
 * The gift date a recorded gift is stored under. No database is involved, so this suite stands
 * outside the seeded one above.
 */
describe('Gift date ceiling', () => {
  const torontoToday = torontoDateString(new Date());

  it('accepts today in Toronto', () => {
    expect(parseGiftDate(torontoToday)).toBeInstanceOf(Date);
  });

  it('accepts a date one day past Toronto, which is what the dialog prefills for a recorder east of it', () => {
    // A recorder in London between midnight and about 5am, or in Sydney all morning, is already on
    // tomorrow's calendar day by Toronto's reckoning. Their own dialog prefilled that date.
    expect(parseGiftDate(shiftDays(torontoToday, 1))).toBeInstanceOf(Date);
  });

  it('refuses a date two days past Toronto, which no timezone can produce', () => {
    expect(() => parseGiftDate(shiftDays(torontoToday, 2))).toThrow(/future/);
  });

  it('refuses a date that is not a real date', () => {
    expect(() => parseGiftDate('not-a-date')).toThrow(/not a real date/);
  });
});
