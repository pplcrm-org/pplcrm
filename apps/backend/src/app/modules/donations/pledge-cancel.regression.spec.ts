/**
 * Regression for commit 49350f7a: cancelling a monthly pledge used to report success even when
 * Stripe had not been told, leaving the donor billed while the CRM said "cancelled".
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  cancel: vi.fn(),
  accountId: 'acct_test' as string | undefined,
}));
vi.mock('../../lib/stripe-platform-client', () => ({
  isMockMode: false,
  getStripe: () => ({ subscriptions: { cancel: state.cancel } }),
}));
vi.mock('./stripe-connect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./stripe-connect')>();
  return { ...actual, getConnectedAccountId: () => Promise.resolve(state.accountId) };
});

import { BaseRepository } from '../../lib/base.repo';
import { DonationsController } from './controller';

const rand = () => String(Math.floor(Math.random() * 900000000) + 100000000);

describe('DonationsController.cancelPledge (Stripe must be told)', () => {
  const controller = new DonationsController();
  const db = (BaseRepository as any)._db;
  const tenantId = rand();
  const userId = rand();
  const campaignId = rand();
  const householdId = rand();
  const personId = rand();

  beforeAll(async () => {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Pledge Cancel Regression' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `pcr-${userId}@example.com`,
        password: 'password',
        first_name: 'T',
        last_name: 'U',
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
        name: 'C',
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
      .insertInto('persons')
      .values({
        id: personId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        household_id: householdId,
        first_name: 'John',
        last_name: 'Doe',
        email: `pcr-${personId}@example.com`,
        createdby_id: userId,
        updatedby_id: userId,
      } as any)
      .execute();
  });

  afterAll(async () => {
    await db.deleteFrom('donation_pledges').where('tenant_id', '=', tenantId).execute();
    await db
      .updateTable('tenants')
      .set({ admin_id: null, createdby_id: null, placeholder_household_id: null })
      .where('id', '=', tenantId)
      .execute();
    await db.deleteFrom('persons').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  beforeEach(() => {
    state.cancel.mockReset();
    state.accountId = 'acct_test';
  });

  async function seedPledge(): Promise<string> {
    const row = await db
      .insertInto('donation_pledges')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        person_id: personId,
        stripe_subscription_id: `sub_real_${rand()}`,
        monthly_amount: 2500,
        status: 'active',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async function statusOf(id: string): Promise<{ status: string; cancelled_at: Date | null }> {
    return db
      .selectFrom('donation_pledges')
      .select(['status', 'cancelled_at'])
      .where('id', '=', id)
      .where('tenant_id', '=', tenantId)
      .executeTakeFirstOrThrow();
  }

  it('throws and leaves the pledge active when Stripe rejects the cancel', async () => {
    const id = await seedPledge();
    state.cancel.mockRejectedValue(Object.assign(new Error('Stripe is down'), { code: 'api_connection_error' }));

    await expect(controller.cancelPledge(tenantId, id, userId)).rejects.toThrow(/did not cancel/i);

    expect(state.cancel).toHaveBeenCalledTimes(1);
    const after = await statusOf(id);
    expect(after.status).toBe('active');
    expect(after.cancelled_at).toBeNull();
  });

  it('throws and leaves the pledge active when no Stripe account is connected', async () => {
    const id = await seedPledge();
    state.accountId = undefined;

    await expect(controller.cancelPledge(tenantId, id, userId)).rejects.toThrow(/no Stripe account connected/i);

    expect(state.cancel).not.toHaveBeenCalled();
    expect((await statusOf(id)).status).toBe('active');
  });

  it('marks the pledge cancelled when Stripe confirms the cancel', async () => {
    const id = await seedPledge();
    state.cancel.mockResolvedValue({ id: 'sub', status: 'canceled' });

    const result = await controller.cancelPledge(tenantId, id, userId);

    expect(state.cancel).toHaveBeenCalledWith(expect.stringMatching(/^sub_real_/), {}, { stripeAccount: 'acct_test' });
    expect(result.status).toBe('cancelled');
    const after = await statusOf(id);
    expect(after.status).toBe('cancelled');
    expect(after.cancelled_at).not.toBeNull();
  });

  it('still marks the pledge cancelled when Stripe says it was already cancelled', async () => {
    const id = await seedPledge();
    state.cancel.mockRejectedValue(Object.assign(new Error('No such subscription'), { code: 'resource_missing' }));

    await controller.cancelPledge(tenantId, id, userId);

    expect((await statusOf(id)).status).toBe('cancelled');
  });
});
