import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Never the real Stripe: both calls the handler makes are replaced.
const platform = vi.hoisted(() => ({ retrieve: vi.fn(), createRefund: vi.fn() }));
vi.mock('../../lib/stripe-platform-client', () => ({
  isMockMode: false,
  getStripe: () => ({ applicationFees: platform }),
}));
const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/node', () => sentry);

import { BaseRepository } from '../../lib/base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { OUTSIDE_SERVICE_MAX_ATTEMPTS } from '../../lib/jobs/job-errors';
import { BackgroundJobWorker } from '../../lib/jobs/worker';
import { enqueueApplicationFeeRefund } from '../../lib/jobs/application-fee-queue';

/** Returning the platform fee after a full donation refund: retried, never twice, and reported. */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

// Above every production priority, so the real claimer always picks this file's row first.
const SPEC_CLAIM_PRIORITY = 1000;
const rand = (): string => String(Math.floor(Math.random() * 900000000) + 100000000);
const outage = () => new Stripe.errors.StripeConnectionError({ message: 'connection lost', type: 'api_error' } as any);

describe('refund-application-fee job', () => {
  const db = (BaseRepository as any)._db;
  let tenantId: string;
  let feeId: string;

  beforeEach(async () => {
    tenantId = rand();
    feeId = `fee_${rand()}`;
    platform.retrieve.mockReset().mockResolvedValue({ refunded: false });
    platform.createRefund.mockReset().mockResolvedValue({ id: 'fr_1' });
    sentry.captureException.mockReset();
    await db.insertInto('tenants').values({ id: tenantId, name: 'Fee Tenant' }).execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  const job = (): Promise<any> =>
    db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).executeTakeFirstOrThrow();

  /** One attempt by the real worker, as if the job's scheduled time had come. */
  async function runAttempt(): Promise<void> {
    await db
      .updateTable('background_jobs')
      .set({ run_at: new Date(Date.now() - 1000), priority: SPEC_CLAIM_PRIORITY })
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(await (new BackgroundJobWorker() as any).processNextJob()).toBe(true);
  }

  it('retries after an outage, with the same idempotency key every time', async () => {
    platform.createRefund.mockRejectedValueOnce(outage());
    await enqueueApplicationFeeRefund(db, { tenantId, applicationFeeId: feeId });

    await runAttempt();
    expect(await job()).toMatchObject({ status: 'pending', attempts: 1 });
    await runAttempt();

    expect((await job()).status).toBe('completed');
    expect(platform.createRefund.mock.calls).toEqual([
      [feeId, {}, { idempotencyKey: `application-fee-refund-${feeId}` }],
      [feeId, {}, { idempotencyKey: `application-fee-refund-${feeId}` }],
    ]);
  });

  it('does not refund a fee that was already returned', async () => {
    platform.retrieve.mockResolvedValue({ refunded: true });
    await enqueueApplicationFeeRefund(db, { tenantId, applicationFeeId: feeId });
    await runAttempt();
    expect((await job()).status).toBe('completed');
    expect(platform.createRefund).not.toHaveBeenCalled();
  });

  it('ends failed after the last attempt, where the operator digest reports it with the fee id', async () => {
    platform.createRefund.mockRejectedValue(outage());
    await enqueueApplicationFeeRefund(db, { tenantId, applicationFeeId: feeId });
    for (let i = 0; i < OUTSIDE_SERVICE_MAX_ATTEMPTS; i++) await runAttempt();

    const failed = await job();
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain(feeId);
    expect(failed.error).toContain(tenantId);
  });

  it('a refusal by Stripe is an ordinary failure: fewer attempts, and an error report', async () => {
    platform.createRefund.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({ message: 'No such fee', type: 'invalid_request_error' } as any),
    );
    await enqueueApplicationFeeRefund(db, { tenantId, applicationFeeId: feeId });
    for (let i = 0; i < 3; i++) await runAttempt();
    expect((await job()).status).toBe('failed');
    expect(sentry.captureException).toHaveBeenCalled();
  });
});
