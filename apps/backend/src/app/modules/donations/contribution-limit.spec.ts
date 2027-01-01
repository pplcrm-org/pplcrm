import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../../lib/base.repo';
import { DonationsController } from './controller';

/**
 * What the contribution limit counts besides the gift being checked: the payments still to come on the
 * donor's monthly gifts (S2:MONEY-5, D3:money-9, M1:FIN-04), and only money in the workspace's own
 * currency (M1:FIN-05).
 *
 * Owner decision, 2026-12-23: a new gift is refused when it passes the limit together with those payments.
 */
const LIMIT_DOLLARS = 1200;
const NOW = new Date('2026-10-22T16:00:00Z');
/** October's payment is taken; November and December are left this year. */
const NEXT_IN_NOVEMBER = '2026-11-05';
const MARCH = new Date('2026-03-01T16:00:00Z');
const LAST_PAYMENT = new Date('2026-10-05T16:00:00Z');

describe('the contribution limit', () => {
  const db = (BaseRepository as any)._db;
  const controller = new DonationsController();
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 1000000);
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let householdId: string;
  let personId: string;

  const audit = () => ({ createdby_id: userId, updatedby_id: userId });
  const setSetting = (key: string, value: unknown) =>
    db
      .insertInto('settings')
      .values({ tenant_id: tenantId, key, value: JSON.stringify(value), ...audit() })
      .execute();
  const addCampaign = async (name: string): Promise<string> => {
    const id = rand();
    await db
      .insertInto('campaigns')
      .values({ id, tenant_id: tenantId, admin_id: userId, name, kind: 'election', ...audit() })
      .execute();
    return id;
  };
  const addPerson = async (): Promise<string> => {
    const id = rand();
    await db
      .insertInto('persons')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'John',
        last_name: 'Doe',
        ...audit(),
      })
      .execute();
    return id;
  };
  const addGift = (amount: number, overrides: Record<string, unknown> = {}) =>
    db
      .insertInto('donations')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
        amount,
        status: 'succeeded',
        created_at: MARCH,
        ...overrides,
      })
      .execute();
  const addMonthlyGift = async (monthly_amount: number, overrides: Record<string, unknown> = {}): Promise<string> => {
    const row = await db
      .insertInto('donation_pledges')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
        stripe_subscription_id: `sub_${rand()}`,
        monthly_amount,
        status: 'active',
        next_billing_date: NEXT_IN_NOVEMBER,
        ...audit(),
        ...overrides,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };
  const check = (cents: number, options = {}) => controller.checkEligibility(tenantId, personId, cents, {}, options);
  const room = async (): Promise<number> =>
    (await controller.getDonationStats(tenantId, personId, campaignId)).remainingAmount;
  /** The person page shows `dollars`, and the gift check accepts exactly that much. */
  const expectRoom = async (dollars: number): Promise<void> => {
    expect(await room()).toBe(dollars);
    expect((await check(dollars * 100)).eligible).toBe(true);
    expect((await check(dollars * 100 + 1)).eligible).toBe(false);
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Contribution Limit' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `limit-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        ...audit(),
      })
      .execute();
    await db.updateTable('tenants').set({ admin_id: userId }).where('id', '=', tenantId).execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', kind: 'office', ...audit() })
      .execute();
    const household = await db
      .insertInto('households')
      .values({ tenant_id: tenantId, campaign_id: campaignId, ...audit() })
      .returning('id')
      .executeTakeFirstOrThrow();
    householdId = String(household.id);
    await db.updateTable('tenants').set({ placeholder_household_id: householdId }).where('id', '=', tenantId).execute();
    personId = await addPerson();
    await setSetting('donations.limit', LIMIT_DOLLARS);
    // Only the clock: the database driver needs its real timers.
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db
      .updateTable('tenants')
      .set({ admin_id: null, placeholder_household_id: null })
      .where('id', '=', tenantId)
      .execute();
    for (const table of [
      'background_jobs',
      'donations',
      'donation_pledges',
      'donation_periods',
      'settings',
      'persons',
      'households',
      'campaigns',
      'user_activity',
      'authusers',
    ])
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('counts the payments still to come on the monthly gifts of the donor', () => {
    it('control: without a monthly gift, the room is the limit less what was given', async () => {
      await addGift(50_000);
      await expectRoom(700);
    });

    it('takes them off the room for a one-time gift, on the person page and in the check', async () => {
      await addGift(50_000);
      await addMonthlyGift(10_000);
      // $500 given, and $100 in November and in December.
      await expectRoom(500);
      expect(await controller.getDonationStats(tenantId, personId, campaignId)).toMatchObject({
        cumulativeAmount: 500,
        scheduledAmount: 200,
      });
    });

    it('adds up several monthly gifts, each once', async () => {
      await addMonthlyGift(10_000);
      await addMonthlyGift(5_000, { next_billing_date: '2026-12-31' });
      await addMonthlyGift(7_000, { next_billing_date: '2027-01-01' });
      await expectRoom(950);
    });

    it('states them to staff, and not to a visitor of a public page', async () => {
      await addMonthlyGift(10_000);
      const { reason, publicReason } = await check(100_001);
      expect(reason).toContain('Still to come on monthly gifts: CA$200.00.');
      expect(reason).toContain('Maximum additional allowed: CA$1,000.00.');
      expect(publicReason).toContain('contribution limit of CA$1,200.00');
      expect(publicReason).not.toContain('CA$200');
      expect(publicReason).not.toContain('1,000');
    });

    it.each(['cancelled', 'unpaid'])('does not count a gift that is no longer charged: %s', async (status) => {
      await addMonthlyGift(10_000, { status });
      await expectRoom(1200);
    });

    it('counts a failed payment that is being tried again, and the later ones', async () => {
      await addMonthlyGift(10_000, { status: 'past_due' });
      await expectRoom(900);
    });

    it('counts a payment that is late but not yet taken', async () => {
      await addMonthlyGift(10_000, { next_billing_date: '2026-10-20' });
      await expectRoom(900);
    });

    it('does not count gifts of another person or to another campaign', async () => {
      await addMonthlyGift(10_000, { person_id: await addPerson() });
      await addMonthlyGift(10_000, { campaign_id: await addCampaign('Election') });
      await expectRoom(1200);
    });

    // Stripe reports the payment first; the day of the next one is stored after it, or never.
    it.each([['2026-10-05'], [null]])(
      'does not count a payment again that was already received (next payment stored as %s)',
      async (next_billing_date) => {
        const pledge = await addMonthlyGift(10_000, { next_billing_date });
        await addGift(10_000, { pledge_id: pledge, created_at: LAST_PAYMENT });
        // $100 received in October; November and December to come.
        await expectRoom(900);
      },
    );

    it('counts the first payment of a gift that was set up a moment ago', async () => {
      await addMonthlyGift(10_000, { next_billing_date: null });
      await expectRoom(900);
    });

    describe('for another monthly gift', () => {
      it('refuses it when both together pass the limit this year', async () => {
        await addGift(92_000);
        await addMonthlyGift(2_000);
        // $920 + 2 × $20 leaves $240 for October, November and December.
        expect((await check(8_000, { isRecurring: true })).eligible).toBe(true);
        await addGift(1);
        const refused = await check(8_000, { isRecurring: true });
        expect(refused.eligible).toBe(false);
        expect(refused.reason).toContain('this year');
      });

      it('refuses it when both together pass the limit over a full year', async () => {
        await addMonthlyGift(6_000);
        expect((await check(4_000, { isRecurring: true })).eligible).toBe(true);
        const refused = await check(4_001, { isRecurring: true });
        expect(refused.eligible).toBe(false);
        expect(refused.reason).toContain('CA$60.00');
        expect(refused.reason).toContain('over a full year');
        expect(refused.publicReason).toContain('contribution limit of CA$1,200.00');
        expect(refused.publicReason).not.toContain('60.00');
      });
    });

    describe('under a limit period', () => {
      const addPeriod = (end_date: string | null) =>
        controller.createDonationPeriod(tenantId, userId, {
          name: 'Writ period',
          start_date: '2026-10-01',
          end_date,
          limit_amount: 100_000,
        });

      it('counts only the payments inside the period', async () => {
        await addPeriod('2026-11-04');
        await addMonthlyGift(10_000);
        await expectRoom(1000);
      });

      it('includes a payment on the last day of the period', async () => {
        await addPeriod('2026-11-05');
        await addMonthlyGift(10_000);
        await expectRoom(900);
      });

      it('counts twelve payments when the period has no end, as for a new monthly gift', async () => {
        await addPeriod(null);
        await addMonthlyGift(5_000);
        await expectRoom(400);
        expect((await check(3_333, { isRecurring: true })).eligible).toBe(true);
        expect((await check(3_334, { isRecurring: true })).eligible).toBe(false);
      });
    });

    it('still records a payment that Stripe has taken over the limit', async () => {
      const pledge = await addMonthlyGift(10_000);
      await addGift(120_000);
      const invoice = `in_${rand()}`;
      await controller.recordSuccessfulDonation(
        tenantId,
        personId,
        10_000,
        invoice,
        'ON',
        'CA',
        userId,
        pledge,
        undefined,
        undefined,
        undefined,
        undefined,
        NOW, // Without it the database dates the gift by its own clock, which is not the one set here.
      );
      expect((await controller.getDonationStats(tenantId, personId, campaignId)).cumulativeAmount).toBe(1300);
      expect(await room()).toBe(0);
    });
  });

  describe('counts only money in the currency of the workspace', () => {
    it('control: adds gifts of the workspace currency', async () => {
      await addGift(50_000);
      await addGift(20_000);
      await expectRoom(500);
    });

    it('leaves out gifts and monthly gifts in another currency', async () => {
      await addGift(50_000);
      await addGift(60_000, { currency: 'EUR' });
      await addMonthlyGift(10_000, { currency: 'EUR' });
      expect((await controller.getDonationStats(tenantId, personId, campaignId)).cumulativeAmount).toBe(500);
      await expectRoom(700);
      expect(await controller.getPersonCumulativeDonations(tenantId, personId, 2026)).toBe(50_000);
    });

    it('leaves them out under a limit period too', async () => {
      await controller.createDonationPeriod(tenantId, userId, {
        name: 'Writ period',
        start_date: '2026-01-01',
        limit_amount: 100_000,
      });
      await addGift(50_000);
      await addGift(60_000, { currency: 'EUR' });
      await expectRoom(500);
    });

    it.each([
      ['GBP', 'GBP'],
      [' gbp', 'GBP'],
      ['XYZ', 'CAD'],
    ])('reads the stored currency %j as %s, as the payment page does', async (stored, currency) => {
      await setSetting('organization.currency', stored);
      expect(await controller.getWorkspaceCurrency(tenantId)).toBe(currency);
      await addGift(10_000, { currency: 'CAD' });
      await addGift(20_000, { currency: 'GBP' });
      await expectRoom(currency === 'GBP' ? 1000 : 1100);
    });

    it('gives the ledger totals of the workspace currency, and those of others beside them', async () => {
      await addGift(50_000);
      await addGift(60_000, { currency: 'EUR' });
      const summary = await controller.getDonationsLedgerSummary(tenantId, 'all');
      expect(summary.totalCents).toBe(50_000);
      expect(summary.byCurrency.map((row) => [row.currency, row.totalCents])).toEqual([
        ['CAD', 50_000],
        ['EUR', 60_000],
      ]);
    });
  });
});
