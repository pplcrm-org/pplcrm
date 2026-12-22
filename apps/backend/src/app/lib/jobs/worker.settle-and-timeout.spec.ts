import { sql, type Updateable } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BackgroundJobs } from '../../../../../../libs/common/src/lib/kysely.models';
import { executeJob } from '../../jobs/job-handlers';
import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import type * as CronRegistryModule from './cron-registry';
import { CRON_JOBS } from './cron-registry';
import { BackgroundJobWorker } from './worker';

/**
 * Two paths in `processNextJob` where the handler's work may already have happened:
 *  - the handler finished, but the write that marks the row 'completed' failed. That must not be
 *    treated as a handler failure: requeuing it would run the handler (send the email) again.
 *  - the handler timed out on its last attempt. Its promise cannot be cancelled and may still be
 *    running, so a cron job's next run must wait at least the stale-recovery window (30 minutes)
 *    instead of its normal interval.
 */

const mocks = vi.hoisted(() => ({
  // Wall-clock cap the worker applies to every job in this file. Long by default; the timeout
  // tests shorten it.
  timeoutMs: 60_000,
}));

vi.mock('../../jobs/job-handlers', () => ({
  executeJob: vi.fn(() => Promise.resolve()),
}));

vi.mock('./cron-registry', async (importOriginal) => {
  const actual = await importOriginal<typeof CronRegistryModule>();
  return { ...actual, jobTimeoutMs: (): number => mocks.timeoutMs };
});

interface WorkerInternals {
  completionRetryDelaysMs: readonly number[];
  processNextJob(): Promise<boolean>;
  settleClaimedJob(jobId: string, workerId: string, changes: Updateable<BackgroundJobs>): Promise<boolean>;
}
const asInternals = (w: BackgroundJobWorker): WorkerInternals => w as unknown as WorkerInternals;

// This file lets the real claimer pick "the next runnable job in the whole table", like
// worker.retry-backoff.spec.ts, so it takes the same lock and the same priority band.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;

// Above any priority production code enqueues, so the claimer takes this file's row first.
const SPEC_CLAIM_PRIORITY = 1000;
const STALE_JOB_THRESHOLD_MS = 30 * 60 * 1000;
// A cron type whose normal interval (10 minutes) is shorter than the stale-recovery window.
const SHORT_CRON_TYPE = 'process_drip_workflows';

interface JobRow {
  attempts: number;
  status: string;
}

const readJob = async (id: string): Promise<JobRow> => {
  const row = await db
    .selectFrom('background_jobs')
    .select(['attempts', 'status'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return { attempts: Number(row.attempts), status: String(row.status) };
};

const insertPendingJob = async (queue: string, payloadType: string, maxAttempts: number): Promise<string> => {
  const row = await db
    .insertInto('background_jobs')
    .values({
      tenant_id: null,
      queue,
      status: 'pending',
      payload: JSON.stringify({ type: payloadType }),
      run_at: new Date(),
      priority: SPEC_CLAIM_PRIORITY,
      attempts: 0,
      max_attempts: maxAttempts,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return String(row.id);
};

describe('worker: a finished job whose completion write fails', () => {
  const queuePrefix = `settle-fail-${Math.floor(Math.random() * 1_000_000)}`;
  const worker = new BackgroundJobWorker();

  beforeEach(() => {
    asInternals(worker).completionRetryDelaysMs = [0, 0];
    vi.mocked(executeJob).mockClear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('background_jobs').where('queue', 'like', `${queuePrefix}%`).execute();
  });

  it('retries the completion write and marks the job completed, without running the handler again', async () => {
    const internals = asInternals(worker);
    const realSettle = internals.settleClaimedJob.bind(worker);
    const settle = vi
      .spyOn(internals, 'settleClaimedJob')
      .mockRejectedValueOnce(new Error('connection terminated'))
      .mockImplementation(realSettle);
    const id = await insertPendingJob(`${queuePrefix}-recovers`, 'test-settle-fail', 3);

    expect(await internals.processNextJob()).toBe(true);

    expect(settle).toHaveBeenCalledTimes(2);
    expect(executeJob).toHaveBeenCalledTimes(1);
    const row = await readJob(id);
    expect(row.status).toBe('completed');
    expect(row.attempts).toBe(1);
  });

  it('never requeues the job when every completion write fails', async () => {
    const internals = asInternals(worker);
    const settle = vi.spyOn(internals, 'settleClaimedJob').mockRejectedValue(new Error('database is down'));
    const id = await insertPendingJob(`${queuePrefix}-gives-up`, 'test-settle-fail', 3);

    expect(await internals.processNextJob()).toBe(true);

    // One try plus one per retry delay, and not a single write that would requeue the row.
    expect(settle).toHaveBeenCalledTimes(3);
    for (const call of settle.mock.calls) {
      expect(call[2].status).toBe('completed');
    }
    expect(executeJob).toHaveBeenCalledTimes(1);
    // Left as claimed, for stale recovery, not handed back to 'pending' for an immediate re-run.
    const row = await readJob(id);
    expect(row.status).toBe('processing');
    expect(row.attempts).toBe(1);
  });
});

describe('worker: a cron job that fails on its last attempt', () => {
  const queuePrefix = `cron-final-${Math.floor(Math.random() * 1_000_000)}`;
  const worker = new BackgroundJobWorker();

  const deleteChainRows = async (): Promise<void> => {
    await db
      .deleteFrom('background_jobs')
      .where(sql`payload->>'type'`, '=', SHORT_CRON_TYPE)
      .where('status', '=', 'pending')
      .where('tenant_id', 'is', null)
      .execute();
  };

  /** Seconds from `from` until the queued next run of the chain becomes runnable. */
  const nextRunDelaySeconds = async (from: number): Promise<number> => {
    const rows = await db
      .selectFrom('background_jobs')
      .select('run_at')
      .where(sql`payload->>'type'`, '=', SHORT_CRON_TYPE)
      .where('status', '=', 'pending')
      .where('tenant_id', 'is', null)
      .execute();
    expect(rows).toHaveLength(1);
    const [next] = rows;
    if (!next) throw new Error('no next run of the chain is queued');
    return (new Date(next.run_at).getTime() - from) / 1000;
  };

  beforeEach(async () => {
    // scheduleNextRun skips the insert when a next run is already queued, so start without one.
    await deleteChainRows();
    vi.mocked(executeJob).mockReset();
  });

  afterEach(async () => {
    mocks.timeoutMs = 60_000;
    await db.deleteFrom('background_jobs').where('queue', 'like', `${queuePrefix}%`).execute();
    await deleteChainRows();
  });

  it('waits at least the stale-recovery window before the next run when the last attempt timed out', async () => {
    mocks.timeoutMs = 50;
    // Outlives the cap: the worker gives up on it while it is still running.
    vi.mocked(executeJob).mockImplementationOnce(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
    const id = await insertPendingJob(`${queuePrefix}-timeout`, SHORT_CRON_TYPE, 1);

    const before = Date.now();
    expect(await asInternals(worker).processNextJob()).toBe(true);

    expect((await readJob(id)).status).toBe('failed');
    expect(await nextRunDelaySeconds(before)).toBeGreaterThanOrEqual(STALE_JOB_THRESHOLD_MS / 1000 - 5);
  });

  it('keeps the normal interval when the last attempt threw an ordinary error', async () => {
    vi.mocked(executeJob).mockRejectedValueOnce(new Error('ordinary failure'));
    const id = await insertPendingJob(`${queuePrefix}-error`, SHORT_CRON_TYPE, 1);

    const before = Date.now();
    expect(await asInternals(worker).processNextJob()).toBe(true);

    expect((await readJob(id)).status).toBe('failed');
    const delay = await nextRunDelaySeconds(before);
    const intervalSeconds = CRON_JOBS[SHORT_CRON_TYPE] / 1000;
    expect(delay).toBeGreaterThan(intervalSeconds - 5);
    expect(delay).toBeLessThan(intervalSeconds + 5);
  });
});
