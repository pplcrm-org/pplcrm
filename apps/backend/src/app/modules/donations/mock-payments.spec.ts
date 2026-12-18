import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { MAX_MOCK_PAYMENT_AMOUNT_CENTS } from '../../../../../../libs/common/src/lib/schemas/donations.schema';
import { env } from '../../../env';
import { BadRequestError, ForbiddenError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { isMockMode } from '../../lib/stripe-platform-client';
import { hashToken } from '../../lib/token-hash';
import { DonationsController } from './controller';
import { DonationsRouter } from './trpc.router';

/**
 * Audit finding PAY-12 — the mock-payment confirmations ran for any signed-in editor.
 *
 * `donations.confirmMockDonation` and `donations.confirmMockPledge` write a "card" gift / an
 * active monthly pledge with no Stripe charge behind it. They exist so a local developer without
 * Stripe keys can finish a checkout. Neither checked that Mock Mode was opted into, and both took
 * `z.number()` for the amount, so in production a signed-in editor could record a card donation
 * of any amount (negative and oversized included) under a Stripe session id they made up.
 *
 * What is pinned here:
 *   - with mock payments not opted into, both paths refuse with FORBIDDEN and write nothing — via
 *     tRPC and when the controller is called directly (the public `/api/forms/success` page does
 *     that for `confirmMockDonation`);
 *   - with mock payments opted into, both still work, so local development is unaffected;
 *   - amounts that are zero, negative, fractional or above the maximum are refused.
 *
 * The opt-in rule itself (no Stripe key resolved AND ALLOW_MOCK_PAYMENTS) is
 * `assertMockModeAllowed`, covered by lib/stripe-platform-client.spec.ts. This file toggles only
 * `env.allowMockPayments`; the test environment has no Stripe key, which the "allowed" block
 * asserts instead of assuming.
 *
 * The controller writes through its own connection, so these rows are committed for real and
 * removed in `afterEach` / `afterAll` rather than by a rolled-back test transaction.
 */
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const db = BaseRepository.dbInstance;

const GIFT_CENTS = 5000;
const PLEDGE_CENTS = 2500;
const ONE_HOUR_MS = 60 * 60 * 1000;
const WRITTEN_TABLES = ['donations', 'donation_pledges', 'background_jobs', 'user_activity'] as const;
const NOTHING_WRITTEN = { donations: 0, donation_pledges: 0, background_jobs: 0, user_activity: 0 };

/** Amounts the input schema must refuse, with the reason each is invalid. */
const REFUSED_AMOUNTS = [
  ['zero', 0],
  ['a negative amount', -500],
  ['a fractional amount', 19.99],
  ['one cent above the maximum', MAX_MOCK_PAYMENT_AMOUNT_CENTS + 1],
] as const;

interface Seed {
  tenantId: string;
  userId: string;
  personId: string;
  /** Plaintext session token; the DB stores only its hash. */
  sessionToken: string;
}

async function seedTenant(): Promise<Seed> {
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const sessionToken = `mock-payments-${rand()}`;

  await db
    .insertInto('tenants')
    // A paid plan: the donations router gates mutations behind Grassroots, and a Free tenant would
    // be refused by that gate before the code under test ran.
    .values({ id: tenantId, name: 'Mock Payments Spec', subscription_plan: 'grassroots' })
    .execute();
  await db
    .insertInto('authusers')
    .values({
      id: userId,
      tenant_id: tenantId,
      email: `mock-payments-${userId}@example.com`,
      password: 'password',
      first_name: 'Mock',
      last_name: 'Payments',
      verified: true,
      // The ordinary editor role, not admin or owner: the finding is that any editor could do this.
      role: 'user',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .execute();
  await db.updateTable('tenants').set({ admin_id: userId, createdby_id: userId }).where('id', '=', tenantId).execute();
  await db
    .insertInto('sessions')
    .values({
      id: rand(),
      session_id: hashToken(sessionToken),
      user_id: userId,
      tenant_id: tenantId,
      ip_address: '127.0.0.1',
      status: 'active',
      expires_at: new Date(Date.now() + ONE_HOUR_MS),
    })
    .execute();
  await db
    .insertInto('campaigns')
    .values({
      id: campaignId,
      tenant_id: tenantId,
      admin_id: userId,
      name: 'Mock Payments Office',
      kind: 'office',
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
  const person = await db
    .insertInto('persons')
    .values({
      tenant_id: tenantId,
      campaign_id: campaignId,
      household_id: householdId,
      first_name: 'Donor',
      last_name: 'Person',
      createdby_id: userId,
      updatedby_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  return { tenantId, userId, personId: String(person.id), sessionToken };
}

/** Removes what a successful mock confirmation writes, so every test starts from zero rows. */
async function clearWrites(tenantId: string): Promise<void> {
  await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('user_activity').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donations').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('donation_pledges').where('tenant_id', '=', tenantId).execute();
}

async function purgeTenant(tenantId: string): Promise<void> {
  await clearWrites(tenantId);
  await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).execute();
  await db.updateTable('tenants').set({ admin_id: null, createdby_id: null }).where('id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

/** Row counts, for this tenant, of every table a mock confirmation writes to. */
async function writtenRows(tenantId: string): Promise<Record<(typeof WRITTEN_TABLES)[number], number>> {
  const counts = { ...NOTHING_WRITTEN };
  for (const table of WRITTEN_TABLES) {
    const row = await db
      .selectFrom(table)
      .select(db.fn.countAll().as('n'))
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
    counts[table] = Number(row.n);
  }
  return counts;
}

function setAllowMockPayments(value: boolean): void {
  (env as { allowMockPayments: boolean }).allowMockPayments = value;
}

describe('mock-payment confirmations (PAY-12)', () => {
  const controller = new DonationsController();
  const allowMockPaymentsBefore = env.allowMockPayments;
  let seed: Seed;

  const caller = () =>
    DonationsRouter.createCaller({
      auth: { tenant_id: seed.tenantId, user_id: seed.userId, session_id: seed.sessionToken },
    } as any);

  const donationInput = (amountCents: number) => ({
    personId: seed.personId,
    amountCents,
    sessionId: `cs_mock_${rand()}`,
    province: 'ON',
    country: 'CA',
  });
  const pledgeInput = (monthlyAmountCents: number) => ({
    personId: seed.personId,
    monthlyAmountCents,
    mockSubId: `sub_mock_${rand()}`,
    province: 'ON',
    country: 'CA',
  });

  /** The same call the public `/api/forms/success` page makes: no tRPC, so no input schema. */
  const confirmDonationDirectly = (amountCents: number) =>
    controller.confirmMockDonation(
      seed.tenantId,
      seed.userId,
      seed.personId,
      amountCents,
      `cs_mock_${rand()}`,
      'ON',
      'CA',
    );
  const confirmPledgeDirectly = (monthlyAmountCents: number) =>
    controller.confirmMockPledge(
      seed.tenantId,
      seed.userId,
      seed.personId,
      monthlyAmountCents,
      `sub_mock_${rand()}`,
      'ON',
      'CA',
    );

  beforeAll(async () => {
    seed = await seedTenant();
  });

  afterEach(async () => {
    setAllowMockPayments(allowMockPaymentsBefore);
    await clearWrites(seed.tenantId);
  });

  afterAll(async () => {
    if (seed) await purgeTenant(seed.tenantId);
  });

  describe('when mock payments are not opted into (every production deploy)', () => {
    it('refuses confirmMockDonation over tRPC with FORBIDDEN and writes nothing', async () => {
      setAllowMockPayments(false);

      await expect(caller().confirmMockDonation(donationInput(GIFT_CENTS))).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await writtenRows(seed.tenantId)).toEqual(NOTHING_WRITTEN);
    });

    it('refuses confirmMockPledge over tRPC with FORBIDDEN and writes nothing', async () => {
      setAllowMockPayments(false);

      await expect(caller().confirmMockPledge(pledgeInput(PLEDGE_CENTS))).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await writtenRows(seed.tenantId)).toEqual(NOTHING_WRITTEN);
    });

    it('refuses confirmMockDonation called on the controller directly and writes nothing', async () => {
      setAllowMockPayments(false);

      await expect(confirmDonationDirectly(GIFT_CENTS)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await writtenRows(seed.tenantId)).toEqual(NOTHING_WRITTEN);
    });

    it('refuses confirmMockPledge called on the controller directly and writes nothing', async () => {
      setAllowMockPayments(false);

      await expect(confirmPledgeDirectly(PLEDGE_CENTS)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await writtenRows(seed.tenantId)).toEqual(NOTHING_WRITTEN);
    });

    it('does not answer for a session id that already has a donation', async () => {
      // The refusal comes before the "already recorded?" lookup, so the endpoint cannot be used
      // to probe which session ids exist.
      const sessionId = `cs_mock_${rand()}`;
      setAllowMockPayments(true);
      await controller.confirmMockDonation(
        seed.tenantId,
        seed.userId,
        seed.personId,
        GIFT_CENTS,
        sessionId,
        'ON',
        'CA',
      );

      setAllowMockPayments(false);
      await expect(caller().confirmMockDonation({ ...donationInput(GIFT_CENTS), sessionId })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });
  });

  describe('when local Mock Mode is opted into', () => {
    it('runs with no Stripe key, which is what makes ALLOW_MOCK_PAYMENTS the only switch here', () => {
      expect(isMockMode).toBe(true);
    });

    it('confirmMockDonation records one card gift, and a repeat of the same session adds none', async () => {
      setAllowMockPayments(true);
      const input = donationInput(GIFT_CENTS);

      const first = await caller().confirmMockDonation(input);
      const second = await caller().confirmMockDonation(input);

      expect(first.success).toBe(true);
      expect(first.donation).toMatchObject({
        amount: GIFT_CENTS,
        method: 'card',
        status: 'succeeded',
        stripe_session_id: input.sessionId,
      });
      expect(String(first.donation.person_id)).toBe(seed.personId);
      expect(String(second.donation.id)).toBe(String(first.donation.id));
      expect((await writtenRows(seed.tenantId)).donations).toBe(1);
    });

    it('confirmMockPledge records one active monthly pledge', async () => {
      setAllowMockPayments(true);
      const input = pledgeInput(PLEDGE_CENTS);

      const pledge = await caller().confirmMockPledge(input);

      expect(pledge).toMatchObject({
        monthly_amount: PLEDGE_CENTS,
        status: 'active',
        stripe_subscription_id: input.mockSubId,
      });
      expect(String(pledge.person_id)).toBe(seed.personId);
      expect((await writtenRows(seed.tenantId)).donation_pledges).toBe(1);
    });

    it('accepts an amount of exactly the maximum', async () => {
      setAllowMockPayments(true);

      const result = await caller().confirmMockDonation(donationInput(MAX_MOCK_PAYMENT_AMOUNT_CENTS));

      expect(result.donation.amount).toBe(MAX_MOCK_PAYMENT_AMOUNT_CENTS);
    });

    it.each(REFUSED_AMOUNTS)(
      'confirmMockDonation refuses %s with BAD_REQUEST and writes nothing',
      async (_label, amountCents) => {
        setAllowMockPayments(true);

        await expect(caller().confirmMockDonation(donationInput(amountCents))).rejects.toMatchObject({
          code: 'BAD_REQUEST',
        });
        expect(await writtenRows(seed.tenantId)).toEqual(NOTHING_WRITTEN);
      },
    );

    it.each(REFUSED_AMOUNTS)(
      'confirmMockPledge refuses %s with BAD_REQUEST and writes nothing',
      async (_label, monthlyAmountCents) => {
        setAllowMockPayments(true);

        await expect(caller().confirmMockPledge(pledgeInput(monthlyAmountCents))).rejects.toMatchObject({
          code: 'BAD_REQUEST',
        });
        expect(await writtenRows(seed.tenantId)).toEqual(NOTHING_WRITTEN);
      },
    );

    it.each([...REFUSED_AMOUNTS, ['NaN, which the public page passes when amount_cents is absent', Number.NaN]])(
      'the controller, called directly, refuses %s and writes nothing',
      async (_label, amountCents) => {
        setAllowMockPayments(true);

        await expect(confirmDonationDirectly(Number(amountCents))).rejects.toBeInstanceOf(BadRequestError);
        await expect(confirmPledgeDirectly(Number(amountCents))).rejects.toBeInstanceOf(BadRequestError);
        expect(await writtenRows(seed.tenantId)).toEqual(NOTHING_WRITTEN);
      },
    );
  });

  /**
   * CRM-2: the procedures the person page calls took any number, so `19.99 * 100`
   * (1998.9999999999998) went on to Stripe. The controller methods are replaced, so these check
   * the input rule only and contact nothing.
   */
  describe('the real checkout procedures take whole cents above zero (CRM-2)', () => {
    const address = { country: 'CA', state: 'ON' };
    const PROCEDURES = [
      ['checkEligibility', 'checkEligibility', 'amountCents'],
      ['createCheckout', 'createCheckoutSession', 'amountCents'],
      ['createRecurringCheckout', 'createRecurringCheckoutSession', 'monthlyAmountCents'],
    ] as const;

    const call = (name: (typeof PROCEDURES)[number][0], cents: number): Promise<unknown> => {
      const common = { personId: seed.personId, address };
      if (name === 'createRecurringCheckout') {
        return caller().createRecurringCheckout({ ...common, monthlyAmountCents: cents });
      }
      return caller()[name]({ ...common, amountCents: cents });
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    describe.each(PROCEDURES)('%s', (name, method, field) => {
      it.each([0, -500, 19.99, 19.99 * 100])(`refuses ${field} %s with BAD_REQUEST`, async (cents) => {
        const spy = vi.spyOn(DonationsController.prototype, method).mockResolvedValue({ eligible: true } as any);
        await expect(call(name, cents)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        expect(spy).not.toHaveBeenCalled();
      });

      it.each([1, 1999, MAX_MOCK_PAYMENT_AMOUNT_CENTS + 1])(`accepts ${field} %s`, async (cents) => {
        const spy = vi.spyOn(DonationsController.prototype, method).mockResolvedValue({ eligible: true } as any);
        await call(name, cents);
        expect(spy.mock.calls[0]?.[2]).toBe(cents);
      });
    });
  });
});
