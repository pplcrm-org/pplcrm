import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createSession = vi.hoisted(() => vi.fn());
vi.mock('../../lib/stripe-platform-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/stripe-platform-client')>()),
  isMockMode: false,
  getStripe: () => ({ checkout: { sessions: { create: createSession } } }),
}));

import { BadRequestError, PreconditionFailedError } from '../../errors/app-errors';
import { BaseRepository } from '../../lib/base.repo';
import { DONATIONS_NOT_CONFIGURED_MESSAGE } from './donation-guards';
import { DonationsService } from './services/donations.service';
import { STRIPE_ACCOUNT_ID_KEY, STRIPE_ACCOUNT_STATUS_KEY } from './stripe-connect';

/**
 * The rules a gift has to meet before Stripe is asked for a payment page: the workspace confirmed its
 * residency settings, and the donor is within the contribution limit and lives where gifts are accepted
 * from. Only Stripe is replaced; the workspace, the donor and the settings are rows in the database.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows set only the columns under test
const db = BaseRepository.dbInstance as any;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const FORM_ID = '6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b';
const PAYMENT_PAGE = 'https://stripe.example/session';
const LIMIT_DOLLARS = 1200;

describe.each([
  { gift: 'one-time', method: 'createCheckoutSession', atLimitCents: 120_000 },
  // Twelve payments of $100 are exactly the limit of $1,200 for a year.
  { gift: 'monthly', method: 'createRecurringCheckoutSession', atLimitCents: 10_000 },
] as const)('the checkout of a $gift gift', ({ method, atLimitCents }) => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let personId: string;

  beforeEach(async () => {
    [tenantId, userId, campaignId, personId] = [rand(), rand(), rand(), rand()];
    const householdId = rand();
    const by = { createdby_id: userId, updatedby_id: userId };
    createSession.mockReset().mockResolvedValue({ url: PAYMENT_PAGE });
    await db.insertInto('tenants').values({ id: tenantId, name: 'Checkout rules' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `checkout-${userId}@example.com`,
        password: 'x',
        first_name: 'Sam',
        last_name: 'Staff',
        verified: true,
        ...by,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ id: campaignId, tenant_id: tenantId, admin_id: userId, name: 'Office', kind: 'office', ...by })
      .execute();
    await db
      .insertInto('households')
      .values({ id: householdId, tenant_id: tenantId, campaign_id: campaignId, ...by })
      .execute();
    await db
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'Dana',
        ...by,
      })
      .execute();
    // Everything a checkout needs, so that each test takes away the one thing it is about.
    await setSettings({
      'donations.residency_acknowledged': true,
      'donations.limit': LIMIT_DOLLARS,
      [STRIPE_ACCOUNT_ID_KEY]: 'acct_spec',
      [STRIPE_ACCOUNT_STATUS_KEY]: { detailsSubmitted: true, chargesEnabled: true },
    });
  });

  afterEach(async () => {
    for (const table of ['settings', 'persons', 'households', 'campaigns', 'authusers']) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  async function setSettings(values: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(values)) {
      await db.deleteFrom('settings').where('tenant_id', '=', tenantId).where('key', '=', key).execute();
      await db
        .insertInto('settings')
        .values({
          tenant_id: tenantId,
          key,
          value: JSON.stringify(value),
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    }
  }

  const byStaff = (amountCents: number, address: { country?: string; state?: string } = {}) =>
    new DonationsService()[method](
      { tenant_id: tenantId, user_id: userId },
      personId,
      amountCents,
      address,
      undefined,
      undefined,
      campaignId,
    );
  const onTheDonationPage = (amountCents: number, address: { country?: string; state?: string } = {}) =>
    new DonationsService()[method](
      { tenant_id: tenantId, user_id: userId },
      personId,
      amountCents,
      address,
      undefined,
      { campaignId, formId: FORM_ID },
    );

  describe.each([
    ['started by staff', byStaff],
    ['started on a donation page', onTheDonationPage],
  ] as const)('%s', (_who, start) => {
    it('is refused until the workspace has confirmed its residency settings', async () => {
      for (const unconfirmed of [false, null]) {
        await setSettings({ 'donations.residency_acknowledged': unconfirmed });
        const refusal = await start(2_000).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(PreconditionFailedError);
        expect(refusal).toHaveProperty('message', DONATIONS_NOT_CONFIGURED_MESSAGE);
      }
      expect(createSession).not.toHaveBeenCalled();

      await setSettings({ 'donations.residency_acknowledged': true });
      expect((await start(2_000)).url).toBe(PAYMENT_PAGE);
    });

    it('is accepted at the contribution limit and refused one cent above it', async () => {
      const refusal = await start(atLimitCents + 1).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(BadRequestError);
      expect((refusal as Error).message).toMatch(/limit of CA\$1,200\.00/);
      expect(createSession).not.toHaveBeenCalled();

      expect((await start(atLimitCents)).url).toBe(PAYMENT_PAGE);
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(createSession.mock.calls[0]?.[0].line_items[0].price_data.unit_amount).toBe(atLimitCents);
    });

    it('is refused for a donor who lives where no gifts are accepted from', async () => {
      await setSettings({ 'donations.restrict_residency': true, 'donations.allowed_countries': 'CA' });
      const refusal = await start(2_000, { country: 'US', state: 'NY' }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(BadRequestError);
      expect(refusal).toHaveProperty('message', 'Donor must reside in one of the allowed countries: CA.');
      expect(createSession).not.toHaveBeenCalled();

      expect((await start(2_000, { country: 'CA', state: 'ON' })).url).toBe(PAYMENT_PAGE);
      expect(createSession).toHaveBeenCalledTimes(1);
    });
  });
});
