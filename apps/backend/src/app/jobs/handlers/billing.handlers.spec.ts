import { beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({
  checkTenantUsage: vi.fn(),
  checkAllUsageLimits: vi.fn(),
  scheduleNextRun: vi.fn(),
  syncSubscriptionCollection: vi.fn(),
}));
vi.mock('../../modules/billing/usage-limits', () => ({
  checkTenantUsage: work.checkTenantUsage,
  checkAllUsageLimits: work.checkAllUsageLimits,
}));
vi.mock('../../lib/jobs/reschedule', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scheduleNextRun: work.scheduleNextRun,
}));
vi.mock('../../modules/billing/subscription-sync', () => ({
  syncSubscriptionCollection: work.syncSubscriptionCollection,
}));

import {
  handleCheckAllUsageLimits,
  handleCheckUsageLimits,
  handleSyncSubscriptionCollection,
} from './billing.handlers';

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

  it('the usage check of every workspace tells the worker of a failure, and still plans the next run', async () => {
    work.checkAllUsageLimits.mockRejectedValue(new Error('The usage check failed for 1 workspace(s): 42'));

    await expect(handleCheckAllUsageLimits(db)).rejects.toThrow('The usage check failed for 1 workspace(s): 42');

    expect(work.scheduleNextRun).toHaveBeenCalledTimes(1);
    expect(work.scheduleNextRun.mock.calls[0]?.[1]).toBe('check_all_usage_limits');
  });
});
