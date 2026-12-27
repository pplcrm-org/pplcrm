import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../../lib/base.repo';
import { isMockMode } from '../../lib/stripe-platform-client';
import { BillingController } from './controller';

/**
 * Plans chosen without Stripe, for local development. A deployment whose Stripe key is missing looks
 * the same to the code, so these paths need ALLOW_MOCK_PAYMENTS as well. Without that check an owner
 * could give the workspace a paid plan that nobody pays for.
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const NOW = new Date('2026-06-10T12:00:00Z');

function allowMockPayments(value: boolean): void {
  (env as { allowMockPayments: boolean }).allowMockPayments = value;
}

describe('plans without Stripe', () => {
  const controller = new BillingController();
  const allowedBefore = env.allowMockPayments;
  let tenantId: string;
  const auth = () => ({ tenant_id: tenantId, user_id: tenantId });

  const plan = () =>
    db
      .selectFrom('tenants')
      .select([
        'subscription_plan',
        'subscription_status',
        'subscription_quantity',
        'subscription_interval',
        'subscription_ends_at',
        'stripe_subscription_id',
      ])
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
  const seed = async (row: Record<string, unknown>): Promise<void> => {
    tenantId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Mock plan', ...row })
      .execute();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(async () => {
    vi.useRealTimers();
    allowMockPayments(allowedBefore);
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('settings').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('are the only ones here, because the tests have no Stripe key', () => {
    tenantId = '0';
    expect(isMockMode).toBe(true);
  });

  it('are refused without the explicit opt-in, and the workspace keeps its plan', async () => {
    allowMockPayments(false);
    await seed({
      subscription_plan: 'grassroots',
      subscription_status: 'active',
      subscription_quantity: 2,
      stripe_subscription_id: 'sub_kept',
    });
    const before = await plan();

    const refusal = 'only available in local Mock Mode';
    await expect(controller.activateMockPlan(auth(), 'movement', 1)).rejects.toThrow(refusal);
    await expect(controller.switchPlan(auth(), 'movement')).rejects.toThrow(refusal);
    await expect(controller.cancelMockPlan(auth())).rejects.toThrow(refusal);
    await expect(controller.cancelSubscription(auth())).rejects.toThrow(refusal);

    expect(await plan()).toEqual(before);
  });

  it.each([
    ['month', '2026-07-10T12:00:00.000Z'],
    ['year', '2027-06-10T12:00:00.000Z'],
  ] as const)('last one %s, at the size asked for', async (interval, endsAt) => {
    allowMockPayments(true);
    await seed({ subscription_plan: 'free' });
    await controller.activateMockPlan(auth(), 'movement', 3, interval);
    expect(await plan()).toMatchObject({
      subscription_plan: 'movement',
      subscription_status: 'active',
      subscription_quantity: 3,
      subscription_interval: interval,
      stripe_subscription_id: expect.stringMatching(/^sub_mock_/),
    });
    expect(new Date(String((await plan()).subscription_ends_at)).toISOString()).toBe(endsAt);
  });

  it('never exceed the largest size the plan sells', async () => {
    allowMockPayments(true);
    await seed({ subscription_plan: 'free' });
    await controller.activateMockPlan(auth(), 'grassroots', 11);
    expect((await plan()).subscription_quantity).toBe(10);
  });

  it('end at once when cancelled, because no paid period is left to use', async () => {
    allowMockPayments(true);
    await seed({ subscription_plan: 'free' });
    await controller.activateMockPlan(auth(), 'movement', 3, 'year');

    expect(await controller.cancelSubscription(auth())).toEqual({ endsAt: null, immediate: true });
    expect(await plan()).toMatchObject({
      subscription_plan: 'free',
      subscription_quantity: 1,
      subscription_interval: 'month',
      subscription_ends_at: null,
      stripe_subscription_id: null,
    });
  });
});
