import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseRepository } from '../../lib/base.repo';
import { cancelSubscriptionImmediately, syncSubscriptionCollection } from './subscription-sync';

// `vi.mock` factories are hoisted above module-level consts, so the mock fns and the mutable
// mock-mode flag must go through `vi.hoisted` — mirrors the pattern in controller.spec.ts.
const { subscriptionsUpdate, subscriptionsCancel, getStripeMock, mockState } = vi.hoisted(() => ({
  subscriptionsUpdate: vi.fn(),
  subscriptionsCancel: vi.fn(),
  getStripeMock: vi.fn(),
  mockState: { isMockMode: false },
}));

vi.mock('../../lib/stripe-platform-client', () => ({
  getStripe: getStripeMock,
  get isMockMode() {
    return mockState.isMockMode;
  },
}));

describe('subscription-sync', () => {
  const db = BaseRepository.dbInstance;
  const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

  let tenantWithSubId: string;
  let tenantWithoutSubId: string;
  const stripeSubscriptionId = 'sub_test_123';

  beforeEach(async () => {
    mockState.isMockMode = false;
    subscriptionsUpdate.mockReset().mockResolvedValue({});
    subscriptionsCancel.mockReset().mockResolvedValue({});
    getStripeMock.mockReset().mockReturnValue({
      subscriptions: { update: subscriptionsUpdate, cancel: subscriptionsCancel },
    });

    tenantWithSubId = rand();
    tenantWithoutSubId = rand();
    await db
      .insertInto('tenants')
      .values([
        {
          id: tenantWithSubId,
          name: 'Sub Sync Tenant (has subscription)',
          stripe_subscription_id: stripeSubscriptionId,
        },
        { id: tenantWithoutSubId, name: 'Sub Sync Tenant (no subscription)', stripe_subscription_id: null },
      ])
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('tenants').where('id', 'in', [tenantWithSubId, tenantWithoutSubId]).execute();
  });

  describe('syncSubscriptionCollection', () => {
    const STOPPED = { pause_collection: { behavior: 'void' } };
    const RUNNING = { pause_collection: '' };
    const later = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const setState = (row: { paused_at?: Date | null; deletion_scheduled_at?: Date | null }) =>
      db.updateTable('tenants').set(row).where('id', '=', tenantWithSubId).execute();

    it.each([
      ['neither paused nor being deleted', null, null, RUNNING],
      ['paused', new Date(), null, STOPPED],
      ['scheduled for deletion', null, later, STOPPED],
      ['paused and scheduled for deletion', new Date(), later, STOPPED],
    ])('sets invoices for a workspace that is %s', async (_state, paused_at, deletion_scheduled_at, expected) => {
      await setState({ paused_at, deletion_scheduled_at });
      await syncSubscriptionCollection(tenantWithSubId);
      expect(subscriptionsUpdate).toHaveBeenCalledExactlyOnceWith(stripeSubscriptionId, expected);
    });

    it('restarts invoices when the deletion is cancelled while Stripe is answering', async () => {
      await setState({ deletion_scheduled_at: later });
      subscriptionsUpdate.mockImplementationOnce(async () => {
        await setState({ deletion_scheduled_at: null });
        return {};
      });
      await syncSubscriptionCollection(tenantWithSubId);
      expect(subscriptionsUpdate.mock.calls.map((call) => call[1])).toEqual([STOPPED, RUNNING]);
    });

    it('does not call Stripe without a stored subscription id', async () => {
      await syncSubscriptionCollection(tenantWithoutSubId);
      expect(getStripeMock).not.toHaveBeenCalled();
    });

    it('does not call Stripe in mock mode', async () => {
      mockState.isMockMode = true;
      await syncSubscriptionCollection(tenantWithSubId);
      expect(getStripeMock).not.toHaveBeenCalled();
    });

    it('throws when Stripe fails, so the job is tried again', async () => {
      subscriptionsUpdate.mockRejectedValueOnce(new Error('Stripe is down'));
      await expect(syncSubscriptionCollection(tenantWithSubId)).rejects.toThrow('Stripe is down');
    });
  });

  describe('cancelSubscriptionImmediately', () => {
    it('cancels the stored Stripe subscription id', async () => {
      await cancelSubscriptionImmediately(tenantWithSubId);

      expect(getStripeMock).toHaveBeenCalledTimes(1);
      expect(subscriptionsCancel).toHaveBeenCalledExactlyOnceWith(stripeSubscriptionId);
    });

    it('no-ops for a tenant with no stored subscription id — no Stripe call, no throw', async () => {
      await expect(cancelSubscriptionImmediately(tenantWithoutSubId)).resolves.toBeUndefined();
      expect(getStripeMock).not.toHaveBeenCalled();
      expect(subscriptionsCancel).not.toHaveBeenCalled();
    });

    it('no-ops in mock mode even for a tenant with a stored subscription id', async () => {
      mockState.isMockMode = true;

      await expect(cancelSubscriptionImmediately(tenantWithSubId)).resolves.toBeUndefined();
      expect(getStripeMock).not.toHaveBeenCalled();
      expect(subscriptionsCancel).not.toHaveBeenCalled();
    });

    it('propagates a Stripe error to the caller (the deletion handler logs-and-continues on this)', async () => {
      subscriptionsCancel.mockRejectedValueOnce(new Error('Stripe is down'));

      await expect(cancelSubscriptionImmediately(tenantWithSubId)).rejects.toThrow('Stripe is down');
    });
  });
});
