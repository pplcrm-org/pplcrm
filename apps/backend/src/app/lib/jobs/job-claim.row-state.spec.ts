import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { claimNextPendingJob, type ClaimedJob } from './job-claim';

/**
 * Finding BEQ-5: what `claimNextPendingJob` writes to the row it claims, and which rows it will
 * not claim. job-claim.spec.ts covers fairness / FIFO / the import-continuation priority and
 * job-claim.concurrency.spec.ts covers two claimers racing; neither asserts the claimed row's
 * lock columns, nor the future-`run_at` and already-processing exclusions.
 *
 * Rows use priority 9000+ (above job-claim.spec.ts's 1000 band and concurrency's 7000) and no
 * tenant, so they are claimed ahead of anything other spec files leave pending. When a claim
 * returns a row that is not ours (because every one of ours was ineligible), it is handed back.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
const db = (BaseRepository as any)._db;

const BASE_PRIORITY = 9000;
const IN_FLIGHT_CAP = 1000;
const WORKER_ID = 'row-state-worker';
const HOUR_MS = 60 * 60 * 1000;

describe('claimNextPendingJob row state and eligibility', () => {
  const mine: string[] = [];
  const foreignClaimed: string[] = [];

  async function insertJob(overrides: Record<string, unknown> = {}): Promise<string> {
    const row = await db
      .insertInto('background_jobs')
      .values({
        tenant_id: null,
        queue: 'default',
        status: 'pending',
        priority: BASE_PRIORITY,
        payload: JSON.stringify({ type: 'noop' }),
        run_at: new Date(Date.now() - 1000),
        max_attempts: 3,
        ...overrides,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    mine.push(String(row.id));
    return String(row.id);
  }

  async function claim(): Promise<ClaimedJob | null> {
    const job = await claimNextPendingJob(db, WORKER_ID, IN_FLIGHT_CAP);
    if (job && !mine.includes(String(job.id))) foreignClaimed.push(String(job.id));
    return job;
  }

  const stored = (id: string) =>
    db.selectFrom('background_jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

  afterEach(async () => {
    if (foreignClaimed.length > 0) {
      await db
        .updateTable('background_jobs')
        .set({ status: 'pending', locked_at: null, locked_by: null, attempts: sql`greatest(attempts - 1, 0)` })
        .where('id', 'in', foreignClaimed.splice(0))
        .execute();
    }
    if (mine.length > 0) await db.deleteFrom('background_jobs').where('id', 'in', mine.splice(0)).execute();
  });

  it('marks the claimed row processing with a lock time, the worker id and attempts incremented', async () => {
    const id = await insertJob();
    const before = await stored(id);
    expect(before.attempts).toBe(0);
    expect(before.locked_at).toBeNull();
    expect(before.locked_by).toBeNull();

    const startedAt = Date.now();
    const claimed = await claim();
    expect(String(claimed?.id)).toBe(id);

    // the returned row and the stored row agree
    const after = await stored(id);
    for (const row of [claimed, after]) {
      expect(row?.status).toBe('processing');
      expect(row?.attempts).toBe(1);
      expect(row?.locked_by).toBe(WORKER_ID);
      expect(new Date(row?.locked_at as Date).getTime()).toBeGreaterThanOrEqual(startedAt - 1000);
      expect(new Date(row?.locked_at as Date).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    }
    expect(new Date(after.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(before.updated_at).getTime());
    // fields the claim must not touch
    expect(after.priority).toBe(BASE_PRIORITY);
    expect(after.max_attempts).toBe(3);
    expect(after.payload).toEqual({ type: 'noop' });
    expect(after.error).toBeNull();
  });

  it('adds one to an existing attempt count (a retried job), not resets it', async () => {
    const id = await insertJob({ attempts: 2 });
    const claimed = await claim();
    expect(String(claimed?.id)).toBe(id);
    expect(claimed?.attempts).toBe(3);
    expect((await stored(id)).attempts).toBe(3);
  });

  it('does not claim a job whose run_at is in the future, and leaves its row untouched', async () => {
    const id = await insertJob({ run_at: new Date(Date.now() + HOUR_MS) });
    const claimed = await claim();
    expect(claimed === null || String(claimed.id) !== id).toBe(true);

    const row = await stored(id);
    expect(row.status).toBe('pending');
    expect(row.attempts).toBe(0);
    expect(row.locked_at).toBeNull();
    expect(row.locked_by).toBeNull();
  });

  it('claims a job whose run_at has just passed', async () => {
    const id = await insertJob({ run_at: new Date(Date.now() - 1) });
    expect(String((await claim())?.id)).toBe(id);
  });

  it('does not claim a job that is already processing, and leaves its row untouched', async () => {
    const lockedAt = new Date(Date.now() - 5000);
    const id = await insertJob({ status: 'processing', locked_at: lockedAt, locked_by: 'other-worker', attempts: 1 });

    const claimed = await claim();
    expect(claimed === null || String(claimed.id) !== id).toBe(true);

    const row = await stored(id);
    expect(row.status).toBe('processing');
    expect(row.locked_by).toBe('other-worker');
    expect(row.attempts).toBe(1);
    expect(new Date(row.locked_at).getTime()).toBe(lockedAt.getTime());
  });

  it('a job claimed once is not handed out again by the next claim', async () => {
    const id = await insertJob();
    expect(String((await claim())?.id)).toBe(id);

    const second = await claim();
    expect(second === null || String(second.id) !== id).toBe(true);
    expect((await stored(id)).attempts).toBe(1);
  });

  it('claims by priority (highest first), then by id (oldest first) within a priority', async () => {
    const lowFirst = await insertJob({ priority: BASE_PRIORITY });
    const highA = await insertJob({ priority: BASE_PRIORITY + 100 });
    const highB = await insertJob({ priority: BASE_PRIORITY + 100 });

    const order = [await claim(), await claim(), await claim()].map((job) => String(job?.id));
    expect(order).toEqual([highA, highB, lowFirst]);
  });
});
