import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Force live (non-mock) mode BEFORE the platform client module is imported.
vi.mock('../../../env', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    env: {
      ...actual.env,
      stripeSecretKey: 'sk_test_live_key_not_mock',
    },
  };
});

const stripeMocks = vi.hoisted(() => ({
  accountsCreate: vi.fn(),
  accountsRetrieve: vi.fn(),
  createLoginLink: vi.fn(),
  accountLinksCreate: vi.fn(),
  sessionsList: vi.fn(),
  sessionsExpire: vi.fn(),
  subscriptionsList: vi.fn(),
}));
vi.mock('stripe', () => ({
  default: class MockStripe {
    accounts = {
      create: stripeMocks.accountsCreate,
      retrieve: stripeMocks.accountsRetrieve,
      createLoginLink: stripeMocks.createLoginLink,
    };
    accountLinks = {
      create: stripeMocks.accountLinksCreate,
    };
    checkout = { sessions: { list: stripeMocks.sessionsList, expire: stripeMocks.sessionsExpire } };
    subscriptions = { list: stripeMocks.subscriptionsList };
  },
}));

import { stripeDisconnectBlockedMessage } from '@common';
import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import {
  assertStripeConnectReady,
  createDashboardLoginLink,
  disconnect,
  getCachedConnectState,
  getConnectStatus,
  resolveStripeAccountTenant,
  startOnboarding,
  STRIPE_ACCOUNT_ID_KEY,
  STRIPE_ACCOUNT_STATUS_KEY,
  STRIPE_PREVIOUS_ACCOUNT_IDS_KEY,
} from './stripe-connect';
import { PreconditionFailedError } from '../../errors/app-errors';

const db = (BaseRepository as any)._db;

async function seedTenant(): Promise<{ tenantId: string; userId: string }> {
  const rand = () => String(Math.floor(Math.random() * 100000000) + 1000000);
  const tenantId = rand();
  const userId = rand();
  await db.insertInto('tenants').values({ id: tenantId, name: 'Test Tenant Stripe Connect' }).execute();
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
  return { tenantId, userId };
}

async function cleanTenant(tenantId: string): Promise<void> {
  for (const table of ['donation_pledges', 'persons', 'households', 'campaigns']) {
    await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
  }
  await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
  await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
}

async function readSetting(tenantId: string, key: string): Promise<unknown> {
  const row = await db
    .selectFrom('settings')
    .select('value')
    .where('tenant_id', '=', tenantId)
    .where('key', '=', key)
    .executeTakeFirst();
  return row?.value;
}

describe('stripe-connect (Connect account management)', () => {
  let tenantId: string;
  let userId: string;

  beforeEach(async () => {
    vi.restoreAllMocks();
    stripeMocks.accountsCreate.mockReset();
    stripeMocks.accountsRetrieve.mockReset();
    stripeMocks.createLoginLink.mockReset();
    stripeMocks.accountLinksCreate.mockReset();
    stripeMocks.sessionsList.mockReset().mockResolvedValue({ data: [] });
    stripeMocks.sessionsExpire.mockReset().mockResolvedValue({});
    stripeMocks.subscriptionsList.mockReset().mockResolvedValue({ data: [] });
    ({ tenantId, userId } = await seedTenant());
  });

  afterEach(async () => {
    await cleanTenant(tenantId);
  });

  it('blocks Stripe Connect changes while the tenant is in demo mode', async () => {
    await db.updateTable('tenants').set({ demo_mode_at: new Date() }).where('id', '=', tenantId).execute();

    await expect(startOnboarding(tenantId, userId, 'US')).rejects.toThrow(/demo/i);
    await expect(createDashboardLoginLink(tenantId)).rejects.toThrow(/demo/i);
    await expect(disconnect(tenantId)).rejects.toThrow(/demo/i);
    expect(stripeMocks.accountsCreate).not.toHaveBeenCalled();
  });

  it('startOnboarding creates the account with the decided controller shape, persists the id, and returns the link', async () => {
    stripeMocks.accountsCreate.mockResolvedValue({ id: 'acct_new_1' });
    stripeMocks.accountLinksCreate.mockResolvedValue({ url: 'https://connect.stripe.example/onboard' });

    const { url } = await startOnboarding(tenantId, userId, 'US');

    expect(url).toBe('https://connect.stripe.example/onboard');
    expect(stripeMocks.accountsCreate).toHaveBeenCalledWith({
      country: 'US',
      controller: {
        fees: { payer: 'account' },
        losses: { payments: 'stripe' },
        requirement_collection: 'stripe',
        stripe_dashboard: { type: 'express' },
      },
      // Stripe refuses card_payments without transfers, also when only direct charges are made.
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { tenantId },
    });
    expect(stripeMocks.accountLinksCreate).toHaveBeenCalledWith({
      account: 'acct_new_1',
      type: 'account_onboarding',
      refresh_url: `${env.appUrl}/workspace/donations?stripe_refresh=true`,
      return_url: `${env.appUrl}/workspace/donations?stripe_connected=true`,
    });
    expect(await readSetting(tenantId, STRIPE_ACCOUNT_ID_KEY)).toBe('acct_new_1');

    // Second call (resume): no new account — just a fresh link for the existing one.
    stripeMocks.accountLinksCreate.mockResolvedValue({ url: 'https://connect.stripe.example/resume' });
    const second = await startOnboarding(tenantId, userId, 'US');
    expect(second.url).toBe('https://connect.stripe.example/resume');
    expect(stripeMocks.accountsCreate).toHaveBeenCalledTimes(1);
  });

  it('getConnectStatus retrieves live status and refreshes the cache; falls back to the cache on failure', async () => {
    stripeMocks.accountsCreate.mockResolvedValue({ id: 'acct_stat_1' });
    stripeMocks.accountLinksCreate.mockResolvedValue({ url: 'https://x' });
    await startOnboarding(tenantId, userId, 'CA');

    stripeMocks.accountsRetrieve.mockResolvedValue({
      id: 'acct_stat_1',
      details_submitted: true,
      charges_enabled: true,
      requirements: { currently_due: ['individual.dob'] },
    });
    const live = await getConnectStatus(tenantId, userId);
    expect(live).toMatchObject({
      connected: true,
      accountId: 'acct_stat_1',
      detailsSubmitted: true,
      chargesEnabled: true,
      requirementsDue: ['individual.dob'],
      isMockMode: false,
    });
    expect(await readSetting(tenantId, STRIPE_ACCOUNT_STATUS_KEY)).toEqual({
      detailsSubmitted: true,
      chargesEnabled: true,
    });

    // Stripe unreachable → the cached status (just refreshed above) is served instead of an error.
    stripeMocks.accountsRetrieve.mockRejectedValue(new Error('stripe down'));
    const cached = await getConnectStatus(tenantId, userId);
    expect(cached).toMatchObject({ connected: true, chargesEnabled: true, detailsSubmitted: true });
  });

  it('reports not-connected before onboarding', async () => {
    const status = await getConnectStatus(tenantId, userId);
    expect(status).toMatchObject({ connected: false, accountId: null, chargesEnabled: false });
  });

  it('assertStripeConnectReady fails closed until charges are enabled, then returns the account id', async () => {
    await expect(assertStripeConnectReady(tenantId)).rejects.toBeInstanceOf(PreconditionFailedError);

    stripeMocks.accountsCreate.mockResolvedValue({ id: 'acct_gate_1' });
    stripeMocks.accountLinksCreate.mockResolvedValue({ url: 'https://x' });
    await startOnboarding(tenantId, userId, 'US');

    // Onboarding started but charges not enabled yet → still gated.
    await expect(assertStripeConnectReady(tenantId)).rejects.toBeInstanceOf(PreconditionFailedError);

    // account.updated (via the worker) flips the cached status → gate opens.
    stripeMocks.accountsRetrieve.mockResolvedValue({
      id: 'acct_gate_1',
      details_submitted: true,
      charges_enabled: true,
    });
    await getConnectStatus(tenantId, userId);
    expect(await assertStripeConnectReady(tenantId)).toBe('acct_gate_1');
    expect(await getCachedConnectState(tenantId)).toEqual({ accountId: 'acct_gate_1', chargesEnabled: true });
  });

  it('createDashboardLoginLink requires a connection; disconnect clears the settings keys', async () => {
    await expect(createDashboardLoginLink(tenantId)).rejects.toBeInstanceOf(PreconditionFailedError);

    stripeMocks.accountsCreate.mockResolvedValue({ id: 'acct_login_1' });
    stripeMocks.accountLinksCreate.mockResolvedValue({ url: 'https://x' });
    await startOnboarding(tenantId, userId, 'US');

    stripeMocks.createLoginLink.mockResolvedValue({ url: 'https://connect.stripe.example/express-login' });
    expect(await createDashboardLoginLink(tenantId)).toEqual({ url: 'https://connect.stripe.example/express-login' });
    expect(stripeMocks.createLoginLink).toHaveBeenCalledWith('acct_login_1');

    await disconnect(tenantId);
    expect(await readSetting(tenantId, STRIPE_ACCOUNT_ID_KEY)).toBeUndefined();
    expect(await readSetting(tenantId, STRIPE_ACCOUNT_STATUS_KEY)).toBeUndefined();
  });

  // Stripe keeps sending refunds and chargebacks for gifts made through an account after the
  // workspace disconnects it; the webhook route must still find the workspace for them.
  it('disconnect remembers every account it disconnected, and they still resolve to the workspace', async () => {
    const unique = Math.random().toString(36).slice(2, 10);
    const first = `acct_prev_a_${unique}`;
    const second = `acct_prev_b_${unique}`;
    stripeMocks.accountLinksCreate.mockResolvedValue({ url: 'https://x' });

    stripeMocks.accountsCreate.mockResolvedValueOnce({ id: first });
    await startOnboarding(tenantId, userId, 'US');
    expect(await resolveStripeAccountTenant(first)).toBe(tenantId);
    await disconnect(tenantId);
    expect(await readSetting(tenantId, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY)).toEqual([first]);

    stripeMocks.accountsCreate.mockResolvedValueOnce({ id: second });
    await startOnboarding(tenantId, userId, 'US');
    await disconnect(tenantId);
    expect(await readSetting(tenantId, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY)).toEqual([first, second]);

    expect(await resolveStripeAccountTenant(first)).toBe(tenantId);
    expect(await resolveStripeAccountTenant(second)).toBe(tenantId);
    expect(await resolveStripeAccountTenant(`acct_never_${unique}`)).toBeUndefined();
  });

  it('an account claimed by two workspaces resolves to neither', async () => {
    const other = await seedTenant();
    try {
      const accountId = `acct_twice_${Math.random().toString(36).slice(2, 10)}`;
      await db
        .insertInto('settings')
        .values([
          { tenant_id: tenantId, key: STRIPE_ACCOUNT_ID_KEY, value: JSON.stringify(accountId) },
          { tenant_id: other.tenantId, key: STRIPE_PREVIOUS_ACCOUNT_IDS_KEY, value: JSON.stringify([accountId]) },
        ])
        .execute();
      expect(await resolveStripeAccountTenant(accountId)).toBeUndefined();
    } finally {
      await cleanTenant(other.tenantId);
    }
  });

  describe('disconnect while donors give monthly', () => {
    const ACCOUNT_ID = 'acct_monthly_1';
    let audit: Record<string, string>;

    beforeEach(async () => {
      audit = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
      stripeMocks.accountsCreate.mockResolvedValue({ id: ACCOUNT_ID });
      stripeMocks.accountLinksCreate.mockResolvedValue({ url: 'https://x' });
      await startOnboarding(tenantId, userId, 'US');
    });

    async function addPledges(rows: Array<[status: string, subscriptionId: string | null]>): Promise<void> {
      const campaign = await db
        .insertInto('campaigns')
        .values({ ...audit, admin_id: userId, name: 'Monthly gifts' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const household = await db.insertInto('households').values(audit).returning('id').executeTakeFirstOrThrow();
      const person = await db
        .insertInto('persons')
        .values({ ...audit, household_id: household.id, first_name: 'Dana' })
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const [status, stripe_subscription_id] of rows) {
        await db
          .insertInto('donation_pledges')
          .values({
            ...audit,
            campaign_id: campaign.id,
            person_id: person.id,
            stripe_subscription_id,
            monthly_amount: 2500,
            status,
          })
          .execute();
      }
    }

    const isConnected = async (): Promise<boolean> => (await readSetting(tenantId, STRIPE_ACCOUNT_ID_KEY)) != null;

    it('is refused, with the number of gifts, for every status Stripe can still charge', async () => {
      await addPledges([
        ['active', `sub_a_${tenantId}`],
        ['past_due', `sub_b_${tenantId}`],
        ['unpaid', `sub_c_${tenantId}`],
        ['cancelled', `sub_d_${tenantId}`],
        ['active', `sub_mock_${tenantId}`],
        ['active', null],
      ]);
      stripeMocks.accountsRetrieve.mockResolvedValue({ id: ACCOUNT_ID });

      expect((await getConnectStatus(tenantId, userId)).chargeableMonthlyGifts).toBe(3);
      await expect(disconnect(tenantId)).rejects.toThrow(stripeDisconnectBlockedMessage(3));
      expect(await isConnected()).toBe(true);
      expect(stripeMocks.sessionsList).not.toHaveBeenCalled();
    });

    it('is allowed once every monthly gift is cancelled', async () => {
      await addPledges([['cancelled', `sub_d_${tenantId}`]]);
      await disconnect(tenantId);
      expect(await isConnected()).toBe(false);
    });

    it('closes open monthly checkout pages first and leaves one-time ones', async () => {
      stripeMocks.sessionsList.mockResolvedValue({
        data: [
          { id: 'cs_monthly', mode: 'subscription' },
          { id: 'cs_once', mode: 'payment' },
        ],
      });
      await disconnect(tenantId);
      expect(stripeMocks.sessionsExpire.mock.calls).toEqual([['cs_monthly', {}, { stripeAccount: ACCOUNT_ID }]]);
      expect(await isConnected()).toBe(false);
    });

    it('is refused when Stripe has a gift that has not reached us yet', async () => {
      stripeMocks.subscriptionsList.mockResolvedValue({
        data: [{ id: 'sub_new', status: 'active', metadata: { tenantId } }],
      });
      await expect(disconnect(tenantId)).rejects.toThrow(/Stripe has a monthly gift that is not in pplCRM yet/);
      expect(await isConnected()).toBe(true);
    });

    it('ignores ended subscriptions and those the organization sells elsewhere', async () => {
      stripeMocks.subscriptionsList.mockResolvedValue({
        data: [
          { id: 'sub_ended', status: 'canceled', metadata: { tenantId } },
          { id: 'sub_other', status: 'active', metadata: {} },
        ],
      });
      await disconnect(tenantId);
      expect(await isConnected()).toBe(false);
    });

    it('is refused when Stripe does not answer, but not when the account no longer exists for us', async () => {
      stripeMocks.subscriptionsList.mockRejectedValue(new Error('timeout'));
      await expect(disconnect(tenantId)).rejects.toThrow(/Stripe did not answer/);
      expect(await isConnected()).toBe(true);

      stripeMocks.subscriptionsList.mockRejectedValue(
        Object.assign(new Error('no access'), { type: 'StripePermissionError' }),
      );
      await disconnect(tenantId);
      expect(await isConnected()).toBe(false);
    });
  });
});
