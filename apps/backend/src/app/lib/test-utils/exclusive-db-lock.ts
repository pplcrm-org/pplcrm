import type { ControlledTransaction } from 'kysely';
import { sql } from 'kysely';
import { afterAll, beforeAll } from 'vitest';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../base.repo';

/**
 * Advisory-lock keys, one per shared resource that specs must not contend over. Keep them unique
 * and stable -- two unrelated spec files sharing a key would serialize for no reason.
 */
export const DB_TEST_LOCKS = {
  /**
   * The `background_jobs` table as a whole queue.
   *
   * Only for specs that touch the queue globally: one that asserts which row `claimNextPendingJob`
   * picks out of the whole table, or one that runs a sweep selecting rows by age. Six files
   * qualify today: job-claim.spec.ts, worker.retry-backoff.spec.ts, worker.reliability.spec.ts,
   * job-handlers.spec.ts (its prune_retention sweep DELETEs by age across the whole table), and
   * the two maintenance sweep specs maintenance.detached-emails.spec.ts and
   * maintenance.exports-retention.spec.ts, whose handlers sweep `emails` / `data_exports` by age
   * across the whole table and can otherwise block on rows the queue specs hold open.
   *
   * A spec that merely LEAVES a `pending` row behind does NOT need this, and should not take it —
   * that would serialize roughly thirty files for nothing. The claim order is
   * `priority DESC, run_at, id`, so the three files above insert their own rows in a priority band
   * (1000 and up) well above anything production enqueues, which is what keeps another file's
   * leftover row from being picked ahead of theirs.
   *
   * The exception is a sweep selected by age rather than order: a priority band cannot exclude
   * rows from an age filter. If a spec ever commits a `background_jobs` row whose `locked_at` is
   * more than 30 minutes old, or a pending/processing `data_exports` row older than an hour, it
   * must take this lock so worker.reliability.spec.ts's recovery sweep cannot fail its rows.
   *
   * A whole-table sweep is also on the receiving end of the hazard, not just the causing end: its
   * statement blocks on any row a concurrent claimer holds in an open transaction. That is how
   * job-handlers.spec.ts's prune_retention test hit the 5s timeout before it took this lock.
   *
   * It also covers the `ops_watchdog` row of `ops_heartbeats`, which every run of the watchdog writes:
   * a spec that runs the watchdog on the database, or that asserts on that row, takes this lock.
   */
  BACKGROUND_JOB_QUEUE: 81_400_001,
  /** The `receipt_counters` table: counter-concurrency specs commit real transactions and read
   *  the counter globally, so they must not interleave with another file doing the same. */
  RECEIPT_COUNTERS: 81_400_002,
  /** The due rows of `workflow_enrollments`, for specs that run `handleProcessDripWorkflows` against the
   *  database. It takes the due enrollments of every workspace and passes over the ones another run
   *  has locked, so in parallel one file's run would leave the other file's enrollment untouched. */
  DUE_ENROLLMENTS: 81_400_003,
  /** Workspaces and users whose deletion is due, for specs that run `performScheduledDeletions`. It
   *  erases those of the whole database, so in parallel one file's run would erase the workspace that
   *  another file is still filling. */
  SCHEDULED_DELETIONS: 81_400_004,
} as const;

/** A spec file may sit behind a contended lock for as long as the other holder's whole run takes. */
const LOCK_WAIT_TIMEOUT_MS = 120_000;

/**
 * Serializes this spec file against every other file holding the same key.
 *
 * Backend specs run against one shared local Postgres, and Vitest runs spec *files* in parallel.
 * `useTestTransaction()` handles the common case -- rows a test writes stay invisible to everyone
 * else. It cannot help when the code under test reads the table *globally*: `claimNextPendingJob`
 * picks the longest-due runnable row in the whole table, so a `pending` row another spec file
 * committed mid-run is a real, claimable job and breaks a FIFO assertion (and gets stolen out from
 * under that other file). No amount of per-test cleanup fixes it -- the window is the overlap
 * between two files, not between two tests.
 *
 * So the contending files take turns instead. The lock is held by a transaction opened in
 * `beforeAll` and rolled back in `afterAll`: Kysely's `startTransaction()` pins one pooled
 * connection for its lifetime, which is what makes the lock outlive a single query, and
 * `pg_advisory_xact_lock` releases automatically when that transaction ends -- including when the
 * process is killed mid-run, so a crashed file can't wedge the next one.
 *
 * Usage -- call once at the top level of the file, outside any `describe`:
 * ```ts
 * useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);
 * ```
 */
export function useExclusiveDbLock(key: number): void {
  let holder: ControlledTransaction<Models> | undefined;

  beforeAll(async () => {
    holder = await BaseRepository.dbInstance.startTransaction().execute();
    // The app's own limits (statement-timeout.ts) are shorter than another file may hold the lock.
    const limit = String(LOCK_WAIT_TIMEOUT_MS);
    await sql`select set_config('lock_timeout', ${limit}, true), set_config('statement_timeout', ${limit}, true)`.execute(
      holder,
    );
    await sql`select pg_advisory_xact_lock(${key}::bigint)`.execute(holder);
  }, LOCK_WAIT_TIMEOUT_MS);

  afterAll(async () => {
    if (holder && !holder.isCommitted && !holder.isRolledBack) {
      await holder.rollback().execute();
    }
    holder = undefined;
  });
}
