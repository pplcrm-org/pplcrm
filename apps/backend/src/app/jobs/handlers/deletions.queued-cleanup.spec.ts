import Stripe from 'stripe';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Never the real Stripe: every call the clean-up makes is replaced.
const stripe = vi.hoisted(() => ({
  cancel: vi.fn(),
  list: vi.fn(),
  sessionsList: vi.fn(),
  sessionsExpire: vi.fn(),
}));
vi.mock('../../lib/stripe-platform-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/stripe-platform-client')>()),
  isMockMode: false,
  getStripe: () => ({
    subscriptions: { cancel: stripe.cancel, list: stripe.list },
    checkout: { sessions: { list: stripe.sessionsList, expire: stripe.sessionsExpire } },
  }),
}));

import { BaseRepository } from '../../lib/base.repo';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS } from '../../lib/jobs/job-errors';
import { BackgroundJobWorker } from '../../lib/jobs/worker';
import { StorageService } from '../../lib/storage.service';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { performScheduledDeletions } from './deletions.handlers';

/**
 * J1:BG-2. The clean-up outside the database (monthly gifts, the workspace's own subscription, files)
 * ran in memory after the wipe had committed. A restart or a Stripe outage in that moment left the
 * donors charged every month, with nothing in the database that still said so. It is now one job for
 * each subscription, stored by the transaction that wipes the workspace.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);
useExclusiveDbLock(DB_TEST_LOCKS.SCHEDULED_DELETIONS);

// Above every production priority, so the real claimer always picks this file's rows first.
const SPEC_CLAIM_PRIORITY = 1000;
/** The test that uses up every attempt goes through the worker about ten times. */
const MANY_ATTEMPTS_TIMEOUT_MS = 30_000;
const ACCOUNT = 'acct_wiped';
const onAccount = { stripeAccount: ACCOUNT };
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const outage = () => new Stripe.errors.StripeConnectionError({ message: 'connection lost', type: 'api_error' } as any);

async function* pages<T>(...items: T[]): AsyncGenerator<T> {
  for (const item of items) yield await Promise.resolve(item);
}

describe('clean-up after a workspace is wiped', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let own: string;
  let gifts: string[];
  let fileKey: string;

  const ofThisTenant = () => sql`payload->>'wiped_tenant_id' = ${tenantId}`;
  const jobs = (): Promise<any[]> =>
    db.selectFrom('background_jobs').selectAll().where(ofThisTenant()).orderBy('id').execute();
  const cancelJob = async (subscriptionId: string): Promise<any> =>
    (await jobs()).find((job) => job.payload.subscription_id === subscriptionId);
  const tenantExists = async (): Promise<boolean> =>
    (await db.selectFrom('tenants').select('id').where('id', '=', tenantId).executeTakeFirst()) !== undefined;

  /** One attempt of every job that is not finished, by the real worker, as if its time had come. */
  async function runAttempts(): Promise<void> {
    const due = (await jobs()).filter((job) => job.status === 'pending');
    for (const job of due) {
      await db
        .updateTable('background_jobs')
        .set({ run_at: new Date(Date.now() - 1000), priority: SPEC_CLAIM_PRIORITY })
        .where('id', '=', job.id)
        .execute();
      expect(await (new BackgroundJobWorker() as any).processNextJob()).toBe(true);
    }
  }

  beforeEach(async () => {
    tenantId = rand();
    own = `sub_own_${tenantId}`;
    gifts = [`sub_gift_a_${tenantId}`, `sub_gift_b_${tenantId}`];
    fileKey = `uploads/${tenantId}/${rand()}_doc.pdf`;
    stripe.cancel.mockReset().mockResolvedValue({});
    stripe.list.mockReset().mockImplementation(() => pages());
    stripe.sessionsList.mockReset().mockImplementation(() => pages());
    stripe.sessionsExpire.mockReset().mockResolvedValue({});
    vi.spyOn(StorageService.prototype, 'delete').mockResolvedValue(undefined);

    const userId = rand();
    const campaignId = rand();
    const by = { tenant_id: tenantId, createdby_id: userId, updatedby_id: userId };
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Queued Clean-up',
        stripe_subscription_id: own,
        deletion_scheduled_at: new Date(Date.now() - 1000),
      })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        ...by,
        id: userId,
        email: `queued-${userId}@example.com`,
        password: 'x',
        first_name: 'Queue',
        last_name: 'Tester',
        role: 'user',
        verified: true,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({ ...by, id: campaignId, admin_id: userId, name: 'Office' })
      .execute();
    await db
      .insertInto('settings')
      .values({ ...by, key: 'donations.stripe_account_id', value: JSON.stringify(ACCOUNT) })
      .execute();
    await db
      .insertInto('donation_pledges')
      .values(
        gifts.map((stripe_subscription_id) => ({
          ...by,
          status: 'active',
          stripe_subscription_id,
          campaign_id: campaignId,
          monthly_amount: 1000,
        })),
      )
      .execute();
    await db
      .insertInto('files')
      .values({
        tenant_id: tenantId,
        filename: 'f',
        mime_type: 'application/octet-stream',
        size_bytes: 1,
        storage_key: fileKey,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where(ofThisTenant()).execute();
    for (const table of ['donation_pledges', 'settings', 'files', 'campaigns', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('stores one job for each subscription, which outlives the workspace', async () => {
    await performScheduledDeletions(db);

    expect(await tenantExists()).toBe(false);
    const stored = await jobs();
    const subscriptions = stored.map((job) => job.payload.subscription_id).filter((id) => id != null);
    expect(subscriptions.sort()).toEqual([...gifts, own].sort());
    // A job row that names the workspace in tenant_id is deleted together with the workspace.
    expect(stored.every((job) => job.tenant_id === null)).toBe(true);
  });

  it('does the clean-up from the stored jobs alone, so a restart after the wipe loses nothing', async () => {
    await performScheduledDeletions(db);
    expect(stripe.cancel).not.toHaveBeenCalled();
    expect(StorageService.prototype.delete).not.toHaveBeenCalled();

    await runAttempts();

    for (const gift of gifts) expect(stripe.cancel).toHaveBeenCalledWith(gift, {}, onAccount);
    expect(stripe.cancel.mock.calls.find(([id]) => id === own)?.[2]).toBeUndefined();
    expect(StorageService.prototype.delete).toHaveBeenCalledWith(fileKey);
    expect((await jobs()).map((job) => job.status)).toEqual((await jobs()).map(() => 'completed'));
  });

  it('tries a gift again after a Stripe outage, without holding up the others', async () => {
    let down = true;
    stripe.cancel.mockImplementation((id: string) =>
      down && id === gifts[0] ? Promise.reject(outage()) : Promise.resolve({}),
    );
    await performScheduledDeletions(db);
    await runAttempts();

    expect(await cancelJob(gifts[0])).toMatchObject({ status: 'pending', attempts: 1 });
    expect((await cancelJob(gifts[1])).status).toBe('completed');

    down = false;
    await runAttempts();
    expect((await cancelJob(gifts[0])).status).toBe('completed');
  });

  it(
    'ends failed after the last attempt, with every id the operator needs',
    async () => {
      stripe.cancel.mockImplementation((id: string) =>
        id === gifts[0] ? Promise.reject(outage()) : Promise.resolve({}),
      );
      await performScheduledDeletions(db);
      for (let i = 0; i < OUTSIDE_SERVICE_MAX_ATTEMPTS; i++) await runAttempts();

      const failed = await cancelJob(gifts[0]);
      expect(failed.status).toBe('failed');
      for (const id of [gifts[0], ACCOUNT, tenantId]) expect(failed.error).toContain(id);
    },
    MANY_ATTEMPTS_TIMEOUT_MS,
  );

  it('cancels a gift that only Stripe knows about, and tries again when Stripe cannot list', async () => {
    const started = `sub_started_${tenantId}`;
    stripe.list
      .mockImplementationOnce(() => {
        throw outage();
      })
      .mockImplementation(() => pages({ id: started, status: 'active', metadata: { tenantId } }));
    await performScheduledDeletions(db);

    await runAttempts();
    expect(stripe.cancel).not.toHaveBeenCalledWith(started, {}, onAccount);
    await runAttempts();
    expect(stripe.cancel).toHaveBeenCalledWith(started, {}, onAccount);
  });

  it('an ended subscription is a finished job', async () => {
    stripe.cancel.mockRejectedValue(new Error(`No such subscription`));
    await performScheduledDeletions(db);
    await runAttempts();
    for (const id of [...gifts, own]) expect((await cancelJob(id)).status).toBe('completed');
  });

  it('tries files again when the storage account does not answer', async () => {
    vi.mocked(StorageService.prototype.delete).mockRejectedValueOnce(new Error('ECONNRESET'));
    await performScheduledDeletions(db);
    await runAttempts();
    const fileJob = async () => (await jobs()).find((job) => job.payload.keys != null);
    expect(await fileJob()).toMatchObject({ status: 'pending', attempts: 1 });
    await runAttempts();
    expect((await fileJob()).status).toBe('completed');
  });
});
