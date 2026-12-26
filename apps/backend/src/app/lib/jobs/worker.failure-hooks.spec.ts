import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReceiptsRepo } from '../../modules/donations/repositories/receipts.repo';
import { BaseRepository } from '../base.repo';
import { IMPORT_STOPPED_MESSAGE } from '../failure-text';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { runPermanentFailureHooks } from '../../jobs/failure-hooks';
import type { JobFailureHook, PermanentJobFailure } from './job-failure-hook';
import { toJobPayloadRecord } from './job-failure-hook';
import { BackgroundJobWorker } from './worker';

/**
 * What giving a job up does to the record the job belongs to.
 *
 * A job is given up in two places: the catch in `processNextJob` (its handler threw on the last
 * attempt) and `recoverStaleJobs` (the worker process died on the last attempt). Each job type's
 * consequence used to be written out in both, and the second copy had fallen behind: a receipt
 * PDF job or a mailbox sync whose worker died left its record reading "in progress" for good.
 * Both places now run the same hooks, and these specs pin the worker-died side for each type that
 * was missing, plus the rules of the runner itself.
 */

interface WorkerInternals {
  recoverStaleJobs(): Promise<void>;
}
const asInternals = (w: BackgroundJobWorker): WorkerInternals => w as unknown as WorkerInternals;

// recoverStaleJobs sweeps the whole table by age; see worker.reliability.spec.ts for why every
// file that calls it, or that writes a row old enough for it to touch, takes this lock.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = (BaseRepository as any)._db;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const SYNC_FAILED_PREFIX = 'The sync failed. Support code: ';

describe('recoverStaleJobs runs the failure hook of a job whose worker died', () => {
  const worker = new BackgroundJobWorker();
  const queue = `died-${rand()}`;
  const staleLock = new Date(Date.now() - 40 * 60 * 1000); // older than the 30-minute threshold

  let tenantId: string;
  let userId: string;
  let campaignId: string;

  const insertDeadJob = async (payload: Record<string, unknown>, attempts = 3): Promise<void> => {
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue,
        status: 'processing',
        payload: JSON.stringify(payload),
        run_at: staleLock,
        locked_at: staleLock,
        locked_by: 'dead-worker',
        attempts,
        max_attempts: 3,
      })
      .execute();
  };

  const insertImport = async (status: string): Promise<string> => {
    const row = await db
      .insertInto('data_imports')
      .values({
        tenant_id: tenantId,
        file_name: 'people.csv',
        source: 'persons',
        status,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };

  const importRow = async (id: string): Promise<{ error_message: string | null; status: string }> =>
    db
      .selectFrom('data_imports')
      .select(['status', 'error_message'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  const syncErrorOf = async (table: 'google_oauth_tokens' | 'ms_oauth_tokens'): Promise<string | null> => {
    const row = await db
      .selectFrom(table)
      .select('last_sync_error')
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirstOrThrow();
    return row.last_sync_error;
  };

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();

    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Failure Hook Tenant', subscription_plan: 'free' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `hook-${userId}@example.com`,
        password: 'password',
        first_name: 'Failure',
        last_name: 'Hook',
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
        name: 'Office',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('queue', '=', queue).execute();
    await db.deleteFrom('data_imports').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('ms_oauth_tokens').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('google_oauth_tokens').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('marks the receipt of a dead PDF job as failed, so the screen can offer a retry', async () => {
    const markRenderFailed = vi.spyOn(ReceiptsRepo.prototype, 'markRenderFailed').mockResolvedValue();
    const receiptId = rand();
    await insertDeadJob({ type: 'render-receipt-pdf', tenant_id: tenantId, receipt_id: receiptId });

    await asInternals(worker).recoverStaleJobs();

    expect(markRenderFailed).toHaveBeenCalledTimes(1);
    expect(markRenderFailed).toHaveBeenCalledWith(tenantId, receiptId, expect.stringContaining('timed out'));
  });

  it('leaves the receipt alone while its stale PDF job still has a retry left', async () => {
    const markRenderFailed = vi.spyOn(ReceiptsRepo.prototype, 'markRenderFailed').mockResolvedValue();
    await insertDeadJob({ type: 'render-receipt-pdf', tenant_id: tenantId, receipt_id: rand() }, 1);

    await asInternals(worker).recoverStaleJobs();

    expect(markRenderFailed).not.toHaveBeenCalled();
  });

  it('writes the failure on the Outlook connection of a dead sync job', async () => {
    await db
      .insertInto('ms_oauth_tokens')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        ms_email: `mailbox-${tenantId}@example.com`,
      })
      .execute();
    await insertDeadJob({ type: 'ms_sync', tenantId, campaignId });

    await asInternals(worker).recoverStaleJobs();

    expect(await syncErrorOf('ms_oauth_tokens')).toContain(SYNC_FAILED_PREFIX);
  });

  it('writes the failure on the Gmail connection of a dead sync job', async () => {
    await db
      .insertInto('google_oauth_tokens')
      .values({
        tenant_id: tenantId,
        campaign_id: campaignId,
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        google_email: `mailbox-${tenantId}@example.com`,
      })
      .execute();
    await insertDeadJob({ type: 'google_sync', tenantId, campaignId });

    await asInternals(worker).recoverStaleJobs();

    expect(await syncErrorOf('google_oauth_tokens')).toContain(SYNC_FAILED_PREFIX);
  });

  it('fails an import that was still processing, and leaves a finished one alone', async () => {
    const processingId = await insertImport('processing');
    const completedId = await insertImport('completed');
    await insertDeadJob({ type: 'import_csv', tenant_id: tenantId, import_id: processingId });
    await insertDeadJob({ type: 'import_csv', tenant_id: tenantId, import_id: completedId });

    await asInternals(worker).recoverStaleJobs();

    expect(await importRow(processingId)).toEqual({ status: 'failed', error_message: IMPORT_STOPPED_MESSAGE });
    expect((await importRow(completedId)).status).toBe('completed');
  });
});

describe('runPermanentFailureHooks', () => {
  const failure = (overrides: Partial<PermanentJobFailure> = {}): PermanentJobFailure => ({
    cause: 'attempts-exhausted',
    db,
    errorMsg: 'boom',
    jobId: '1',
    payload: { type: 'thing' },
    rowMarkedFailed: true,
    ...overrides,
  });

  const hook = (overrides: Partial<JobFailureHook> = {}): JobFailureHook => ({
    name: 'spec-hook',
    matches: () => true,
    onPermanentFailure: vi.fn(() => Promise.resolve()),
    ...overrides,
  });

  it('runs only the hooks whose job type matches', async () => {
    const matching = hook({ matches: (payload) => payload.type === 'thing' });
    const other = hook({ matches: (payload) => payload.type === 'other' });

    await runPermanentFailureHooks(failure(), [matching, other]);

    expect(matching.onPermanentFailure).toHaveBeenCalledTimes(1);
    expect(other.onPermanentFailure).not.toHaveBeenCalled();
  });

  it('still runs the remaining hooks after one of them throws, and does not throw itself', async () => {
    const throwing = hook({ onPermanentFailure: vi.fn(() => Promise.reject(new Error('hook failed'))) });
    const next = hook();

    await expect(runPermanentFailureHooks(failure(), [throwing, next])).resolves.toBeUndefined();

    expect(next.onPermanentFailure).toHaveBeenCalledTimes(1);
  });

  it('skips a hook that would stop the work when another worker now holds the job row', async () => {
    const stopsTheWork = hook({ requiresRowMarkedFailed: true });
    const recordsOnly = hook();

    await runPermanentFailureHooks(failure({ rowMarkedFailed: false }), [stopsTheWork, recordsOnly]);

    expect(stopsTheWork.onPermanentFailure).not.toHaveBeenCalled();
    expect(recordsOnly.onPermanentFailure).toHaveBeenCalledTimes(1);
  });
});

describe('toJobPayloadRecord', () => {
  it('reads a payload stored as text or as an object, and gives an empty object for anything else', () => {
    expect(toJobPayloadRecord('{"type":"a"}')).toEqual({ type: 'a' });
    expect(toJobPayloadRecord({ type: 'b' })).toEqual({ type: 'b' });
    expect(toJobPayloadRecord('not json')).toEqual({});
    expect(toJobPayloadRecord(['a'])).toEqual({});
    expect(toJobPayloadRecord(null)).toEqual({});
  });
});
