import { beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({
  checkTenantUsage: vi.fn(),
  syncSubscriptionCollection: vi.fn(),
}));
vi.mock('../../modules/billing/usage-limits', () => ({
  checkTenantUsage: work.checkTenantUsage,
  checkAllUsageLimits: vi.fn(),
}));
vi.mock('../../modules/billing/subscription-sync', () => ({
  syncSubscriptionCollection: work.syncSubscriptionCollection,
}));

import { handleCheckUsageLimits, handleSyncSubscriptionCollection } from './billing.handlers';

/**
 * The billing jobs only hand over to the billing module, whose own specs cover the work. What can go
 * wrong here is the hand-over: the wrong workspace, or a failure that the worker never hears of. The
 * worker marks such a job done and does not try it again.
 */
const db = {} as Parameters<typeof handleCheckUsageLimits>[1];

describe('the billing jobs', () => {
  beforeEach(() => {
    for (const call of Object.values(work)) call.mockReset().mockResolvedValue(undefined);
  });

  it.each([
    [
      'the usage check of one workspace',
      work.checkTenantUsage,
      () => handleCheckUsageLimits({ type: 'check_usage_limits', tenant_id: '42' }, db),
    ],
    [
      'the change of how a subscription is collected',
      work.syncSubscriptionCollection,
      () => handleSyncSubscriptionCollection({ type: 'sync_subscription_collection', tenant_id: '42' }),
    ],
  ])('%s is done for the workspace of the job, and its failure reaches the worker', async (_name, done, run) => {
    await run();
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0]?.[0]).toBe('42');

    done.mockRejectedValue(new Error('stripe down'));
    await expect(run()).rejects.toThrow('stripe down');
  });
});
