import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { claimNextPendingJob, type ClaimedJob } from './job-claim';

// The claim reads the whole background_jobs table, so this file takes turns with every other file
// that does (see job-claim.spec.ts).
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
const db = (BaseRepository as any)._db;

/**
 * Above job-claim.spec.ts's band (1000+) and far above the default 0, so every claimer in this file
 * prefers its own rows to whatever pending rows other spec files left committed.
 */
const SPEC_PRIORITY = 7000;
const IN_FLIGHT_CAP = 1000;

describe('claimNextPendingJob under concurrent claimers', () => {
  const mine: string[] = [];
  const foreignClaimed: string[] = [];

  async function insertPending(): Promise<string> {
    const row = await db
      .insertInto('background_jobs')
      .values({
        tenant_id: null,
        queue: 'default',
        status: 'pending',
        priority: SPEC_PRIORITY,
        payload: JSON.stringify({ type: 'noop' }),
        run_at: new Date(),
        max_attempts: 3,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    mine.push(String(row.id));
    return String(row.id);
  }

  /** Runs `count` claimers at the same moment, each on its own pooled connection. */
  async function claimConcurrently(count: number): Promise<(ClaimedJob | null)[]> {
    const results = await Promise.all(
      Array.from({ length: count }, (_, i) => claimNextPendingJob(db, `concurrency-worker-${i}`, IN_FLIGHT_CAP)),
    );
    // A claimer that found none of this file's rows may have taken a leftover row from another
    // file; hand those back so this file leaves the queue as it found it.
    for (const job of results) if (job && !mine.includes(String(job.id))) foreignClaimed.push(String(job.id));
    return results;
  }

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

  it('two simultaneous claimers get one pending job exactly once', async () => {
    const jobId = await insertPending();
    const results = await claimConcurrently(2);

    const winners = results.filter((job) => job && String(job.id) === jobId);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.status).toBe('processing');
    expect(winners[0]?.attempts).toBe(1);

    const stored = await db
      .selectFrom('background_jobs')
      .select(['status', 'attempts'])
      .where('id', '=', jobId)
      .execute();
    expect(stored).toEqual([{ status: 'processing', attempts: 1 }]);
  });

  it('five claimers over five pending jobs claim every job exactly once', async () => {
    const jobIds = [];
    for (let i = 0; i < 5; i++) jobIds.push(await insertPending());

    const results = await claimConcurrently(5);

    const claimedIds = results.map((job) => (job ? String(job.id) : null));
    expect([...claimedIds].sort()).toEqual([...jobIds].sort());
    expect(new Set(claimedIds).size).toBe(5);
  });
});
