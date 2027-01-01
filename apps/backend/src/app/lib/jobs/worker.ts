import * as Sentry from '@sentry/node';
import { sql, type Updateable } from 'kysely';
import { Client } from 'pg';

import type { BackgroundJobs } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { logger } from '../../logger';
import { DB_KEEPALIVE_INITIAL_DELAY_MS } from '../db-pool-errors';
import { BaseRepository } from '../base.repo';
import { CRON_JOBS, isCronJobType, jobTimeoutMs } from './cron-registry';
import type { ClaimedJob } from './job-claim';
import { claimNextPendingJob } from './job-claim';
import {
  JobPostponedError,
  OUTSIDE_SERVICE_MAX_ATTEMPTS,
  isOutsideServiceFailure,
  outsideServiceRetryDelayMs,
} from './job-errors';
import { toJobPayloadRecord } from './job-failure-hook';
import { loadJobRuntime } from './job-runtime';
import { scheduleNextRun, seedCronJob } from './reschedule';
import { findUnfinishedRecords } from './unfinished-records';
import { EXPORT_TIMED_OUT_MESSAGE } from '../failure-text';
import { errorMessageOf } from '../statement-timeout';
import { runAcrossTenants, runWithTenant } from '../tenant-context';

// Given to the failure hooks for a record whose job row may be gone. They use it only in log lines.
const NO_JOB_ID = 'none';

// Backoff before polling again once the queue drained empty.
const IDLE_POLL_MS = 30000;

// Worker-pool slots kept out of any single tenant's reach, so one tenant's large batch can never
// occupy the whole pool and starve others (per-tenant in-flight fairness; see claimNextPendingJob).
const RESERVED_SLOTS = 1;

// A 'processing' job whose lock is older than this is treated as abandoned (its worker died) and
// recovered. While a job runs we refresh its lock every JOB_HEARTBEAT_MS so a legitimately long
// job (large import/sync/newsletter) is never mistaken for stale and double-run; the heartbeat
// interval sits well under the threshold so several heartbeats land within one stale window.
const STALE_JOB_THRESHOLD_MS = 30 * 60 * 1000;
const JOB_HEARTBEAT_MS = 5 * 60 * 1000;

// Stored on a job row that stale recovery gives up, and passed to the job's failure hooks: the
// process running the job died, so there is no handler error to quote.
const STALE_DEAD_LETTER_ERROR = 'Job processing timed out after maximum attempts';

// How long stop() waits for in-flight jobs to finish before releasing them back to the queue.
// Deliberately shorter than DEFAULT_SHUTDOWN_TIMEOUT_MS (25s) in shutdown.ts, which force-exits
// the process after SIGTERM: the ~10s gap is the budget for the release UPDATEs to commit before
// the force-exit lands. Without this release, a job killed mid-flight would sit invisible in
// 'processing' until recoverStaleJobs reclaims it after STALE_JOB_THRESHOLD_MS (30 minutes), and
// would burn one of its attempts on a deploy that was never the job's fault.
const SHUTDOWN_DRAIN_DEADLINE_MS = 15_000;

// A job released at shutdown becomes runnable again only after this delay. Invariant: 90s exceeds
// the force-exit window remaining after the drain deadline (25s − 15s = 10s), so the old process
// is certainly dead before any new process can claim the row — the un-cancellable zombie handler
// promise can never run concurrently with a re-claim.
const SHUTDOWN_RELEASE_RUN_DELAY_MS = 90_000;

// Waits between tries of the write that marks a finished job completed: four tries over about 20s.
// Short enough that the pool slot is not held for long, long enough to cover a dropped connection
// or a brief database failover.
const COMPLETION_RETRY_DELAYS_MS: readonly number[] = [1_000, 4_000, 15_000];

// A search takes milliseconds. One that takes this long hangs on a connection that died without being
// closed. The next search then starts without it; the hanging one keeps its slot until it ends.
const HANGING_SEARCH_MS = 60_000;

/**
 * Thrown when a handler outlives its wall-clock cap (see jobTimeoutMs). Distinct class because the
 * failure path treats it differently from an ordinary error: the timed-out promise keeps running.
 */
class JobExecutionTimeoutError extends Error {
  constructor(type: string, timeoutMs: number) {
    super(`Job '${type}' exceeded its ${Math.round(timeoutMs / 1000)}s execution timeout`);
    this.name = 'JobExecutionTimeoutError';
  }
}

/**
 * Run a job limited to the workspace its payload names. Recurring jobs name none, because they visit
 * every workspace.
 */
function runInJobScope<T>(payload: { tenant_id?: unknown; tenantId?: unknown }, fn: () => T): T {
  const tenantId = payload.tenant_id ?? payload.tenantId;
  return tenantId == null || tenantId === '' ? runAcrossTenants(fn) : runWithTenant(String(tenantId), fn);
}

export class BackgroundJobWorker {
  private readonly db = BaseRepository.dbInstance;

  // Number of jobs currently in flight (real concurrency), capped at maxConcurrency.
  private activeJobsCount = 0;
  // Ids of the job rows currently being executed by this process (added at claim, removed when the
  // job settles). stop() uses this to release still-running rows back to 'pending' when the drain
  // deadline passes, instead of leaving them stuck in 'processing' until stale recovery.
  private readonly inFlightJobIds = new Set<string>();
  private readonly maxConcurrency = env.workerConcurrency;
  // Whether a search for the next job is under way, and whether another was asked for meanwhile.
  private isSearching = false;
  private searchAgain = false;
  // Instance field so tests can shorten it.
  private hangingSearchMs = HANGING_SEARCH_MS;
  private isRunning = false;
  // Instance field (not a const reference at the callsite) so tests can shorten the wait.
  private shutdownDrainDeadlineMs = SHUTDOWN_DRAIN_DEADLINE_MS;
  // Waits between tries of the completion write (see recordJobCompleted). Instance field so tests
  // can shorten them.
  private completionRetryDelaysMs: readonly number[] = COMPLETION_RETRY_DELAYS_MS;
  // Epoch ms the next drain is scheduled for, so overlapping schedule requests coalesce to the
  // soonest one instead of stacking timers.
  private nextDrainAt = Number.POSITIVE_INFINITY;
  private pgClient: Client | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private recoveryInterval: NodeJS.Timeout | null = null;
  private shutdownResolver: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;

  public start() {
    if (this.isRunning) return;
    this.isRunning = true;
    logger.info('Background Job Worker started.');
    // The queue holds every workspace's jobs. runInJobScope limits each one to its own.
    runAcrossTenants(() => this.startLoops());
  }

  private startLoops(): void {
    // Seed the first run of every recurring job straight from the registry, so the set can't drift
    // from CRON_JOBS. Seeds are independent and non-blocking: one failure (lock wait, transient DB
    // error) must not stop the other seeds or the rest of start(). The .filter(isCronJobType) is
    // only there to narrow Object.keys' string[] to CronJobType[].
    for (const type of Object.keys(CRON_JOBS).filter(isCronJobType)) {
      seedCronJob(this.db, type).catch((err) => logger.error({ err, type }, 'Failed to seed recurring job'));
    }

    // Run stale job recovery on startup and then every 5 minutes
    this.recoverStaleJobs().catch((err) => logger.error({ err }, 'Failed to recover stale jobs on startup'));
    this.recoveryInterval = setInterval(
      () => {
        this.recoverStaleJobs().catch((err) => logger.error({ err }, 'Failed to recover stale jobs'));
      },
      5 * 60 * 1000,
    );

    void this.setupListener();
    this.drain();
  }

  public async stop(): Promise<void> {
    this.isRunning = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.nextDrainAt = Number.POSITIVE_INFINITY;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.recoveryInterval) {
      clearInterval(this.recoveryInterval);
      this.recoveryInterval = null;
    }
    if (this.pgClient) {
      try {
        await this.pgClient.end();
      } catch (err) {
        logger.error({ err }, 'Error closing Postgres listener client on shutdown');
      }
      this.pgClient = null;
    }

    if (this.activeJobsCount > 0) {
      logger.info(
        `Background Job Worker: Waiting for ${this.activeJobsCount} active jobs to complete before shutting down...`,
      );
      const drained = new Promise<void>((resolve) => {
        this.shutdownResolver = resolve;
      });

      // Wait for a clean drain, but only up to SHUTDOWN_DRAIN_DEADLINE_MS: shutdown.ts force-exits
      // the process soon after, so past the deadline we hand the still-running jobs back to the
      // queue while there is still time for those UPDATEs to reach the database.
      let deadlineTimer: NodeJS.Timeout | undefined;
      const drainedInTime = await Promise.race([
        drained.then(() => true),
        new Promise<boolean>((resolve) => {
          deadlineTimer = setTimeout(() => resolve(false), this.shutdownDrainDeadlineMs);
          if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();
        }),
      ]);
      if (deadlineTimer) clearTimeout(deadlineTimer);

      if (!drainedInTime) {
        await runAcrossTenants(() => this.releaseInFlightJobs());
      }
    }
    logger.info('Background Job Worker stopped.');
  }

  /**
   * Look for the next job, if a slot is free. One search runs at a time. It starts the next one when it
   * has found a job, so the slots fill one after another within milliseconds, and a search that finds
   * nothing ends the round. The search holds the slot its job will run in (`activeJobsCount++`), so
   * there are never more than `maxConcurrency` jobs, and stop() waits for it.
   */
  private drain(): void {
    if (!this.isRunning) return;
    if (this.isSearching) {
      // That search may have read the queue before the new job was stored, or before the finished job
      // gave its workspace room for another.
      this.searchAgain = true;
      return;
    }
    if (this.activeJobsCount >= this.maxConcurrency) return;
    this.isSearching = true;
    this.searchAgain = false;
    this.activeJobsCount++;
    void this.processSlot();
  }

  private async processSlot(): Promise<void> {
    let foundAJob = false;
    // False once the search has ended or was given up, so it cannot end the next search by mistake.
    let isTheSearch = true;
    const endSearch = (): void => {
      clearTimeout(hangTimer);
      if (isTheSearch) this.isSearching = false;
      isTheSearch = false;
    };
    const hangTimer = setTimeout(() => {
      logger.error('The search for the next background job hangs. Starting another one.');
      endSearch();
      this.drain();
    }, this.hangingSearchMs);
    hangTimer.unref();
    const onFound = (): void => {
      foundAJob = true;
      endSearch();
      this.drain();
    };
    try {
      await runAcrossTenants(() => this.processNextJob(onFound));
    } catch (err) {
      logger.error({ err }, 'Error in background job worker poll cycle');
    } finally {
      this.activeJobsCount--;
      endSearch();

      // If shutdown was requested and no active jobs remain, resolve the stop() promise.
      if (!this.isRunning && this.activeJobsCount === 0 && this.shutdownResolver) {
        this.shutdownResolver();
      } else {
        // Look for more work immediately if we just processed a job (keep the pool full to drain the
        // queue), or back off if the queue was empty.
        this.scheduleDrain(foundAJob || this.searchAgain ? 0 : IDLE_POLL_MS);
      }
    }
  }

  /**
   * Schedule a drain in `ms`, coalescing with any already-pending drain: the soonest requested time
   * wins, so a just-finished slot's immediate re-poll supersedes an idle slot's long backoff.
   */
  private scheduleDrain(ms: number) {
    if (!this.isRunning) return;
    const fireAt = Date.now() + ms;
    if (this.timer && this.nextDrainAt <= fireAt) return; // a sooner (or equal) drain is already queued
    if (this.timer) clearTimeout(this.timer);
    this.nextDrainAt = fireAt;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.nextDrainAt = Number.POSITIVE_INFINITY;
      this.drain();
    }, ms);
  }

  /** Claims one job and runs it to its end. `onFound` is called between the two. False: nothing to run. */
  private async processNextJob(onFound?: () => void): Promise<boolean> {
    const workerId = `worker-${process.pid}-${Math.random().toString(36).slice(2, 9)}`;

    // Per-tenant in-flight fairness: a tenant may hold at most (pool − RESERVED_SLOTS) jobs in flight,
    // so one tenant's big batch can never take the whole pool. See claimNextPendingJob.
    const inFlightCap = Math.max(1, this.maxConcurrency - RESERVED_SLOTS);
    const job = await claimNextPendingJob(this.db, workerId, inFlightCap);

    if (!job) return false;
    onFound?.();

    // Registered before the handler starts so a shutdown at any point mid-execution can find and
    // release this row; removed in the finally below once the job has settled either way.
    this.inFlightJobIds.add(job.id);

    logger.info({ jobId: job.id, queue: job.queue }, 'Processing job');

    const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;

    // Keep this job's lock fresh while it runs so recoverStaleJobs never reclaims a healthy
    // long-running job out from under us. Scoped to (this job, still processing, still ours) so it
    // can't revive a job another worker legitimately took over. Unref'd so it never holds the
    // process open during shutdown.
    const heartbeat = setInterval(() => {
      void this.db
        .updateTable('background_jobs')
        .set({ locked_at: new Date(), updated_at: new Date() })
        .where('id', '=', job.id)
        .where('status', '=', 'processing')
        .where('locked_by', '=', workerId)
        .execute()
        .catch((err) => logger.error({ err, jobId: job.id }, 'Job heartbeat failed'));
    }, JOB_HEARTBEAT_MS);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    // Wall-clock cap. The heartbeat above keeps `locked_at` fresh, so a live-but-wedged handler
    // (a hung HTTP call, a lock wait) would never look stale to recoverStaleJobs and would hold its
    // pool slot forever. Racing the handler against a timer is what makes that recoverable.
    const payloadType = typeof payload.type === 'string' ? payload.type : undefined;
    const timeoutMs = jobTimeoutMs(payloadType);
    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        runInJobScope(payload, async () => {
          const { executeJob } = await loadJobRuntime();
          await executeJob(payload, this.db, job.id, workerId);
        }),
        new Promise<never>((_resolve, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new JobExecutionTimeoutError(payloadType ?? 'unknown', timeoutMs)),
            timeoutMs,
          );
          if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
        }),
      ]);

      // The handler has finished, so its side effects (an email or SMS sent, a payment recorded)
      // are done. From here on nothing may requeue the job: a failed completion write is handled
      // inside recordJobCompleted and never reaches the catch below, which would treat it as a
      // handler failure and run the handler a second time.
      //
      // Dropped from the in-flight set first, so a shutdown that passes its drain deadline while the
      // completion write is still being retried does not release the row back to 'pending' either.
      this.inFlightJobIds.delete(job.id);
      await this.recordJobCompleted(job.id, workerId);
    } catch (err: unknown) {
      if (err instanceof JobPostponedError) {
        await this.postponeJob(job, workerId, err);
        return true;
      }

      const errorMsg = errorMessageOf(err);
      const outsideServiceFailed = isOutsideServiceFailure(err);
      if (outsideServiceFailed) {
        // Reported once per outage by the code that talks to the service.
        logger.warn({ jobId: job.id, error: errorMsg }, 'Background job stopped by an outside service');
      } else {
        logger.error({ err, jobId: job.id }, 'Failed to process background job');
        // Job failures never surface through a request path, so capture them here explicitly
        // (no-op when SENTRY_DSN is unset).
        Sentry.captureException(err, {
          tags: { jobType: String(payload.type ?? 'unknown') },
          extra: { jobId: job.id, attempts: job.attempts },
        });
      }

      const attempts = Number(job.attempts || 0);
      const maxAttempts = outsideServiceFailed ? OUTSIDE_SERVICE_MAX_ATTEMPTS : Number(job.max_attempts || 3);

      if (attempts < maxAttempts) {
        // Retry with backoff (exponential backoff for mail, linear for others, hours for an outside
        // service that is down)
        const isMail =
          payload.type === 'send-transactional-email' ||
          payload.type === 'send-form-notifications' ||
          payload.type === 'send-webform-notifications' ||
          payload.type === 'send-shift-reminder' ||
          payload.type === 'send-newsletter' ||
          payload.type === 'send-bug-report-email';
        const ordinaryDelayMs = (isMail ? Math.pow(2, attempts) * 30 : attempts * 30) * 1000;
        const delayMs = outsideServiceFailed ? outsideServiceRetryDelayMs(attempts) : ordinaryDelayMs;
        // A timed-out handler's promise cannot be cancelled and may still be writing. Defer the
        // retry past the stale-recovery window instead of the usual seconds-scale backoff: by then
        // the zombie has either finished or died, so the retry can't run concurrently with it.
        const retryDelayMs = err instanceof JobExecutionTimeoutError ? STALE_JOB_THRESHOLD_MS : delayMs;
        const runAt = new Date(Date.now() + retryDelayMs);
        logger.info({ jobId: job.id, runAt: runAt.toISOString(), attempt: attempts, maxAttempts }, 'Rescheduling job');

        // Same claim guard as the success path: if the row was already released or recovered,
        // that owner's run_at/attempts win and this reschedule must not overwrite them.
        const rescheduled = await this.settleClaimedJob(job.id, workerId, {
          status: 'pending',
          locked_at: null,
          locked_by: null,
          error: errorMsg,
          run_at: runAt,
          updated_at: new Date(),
        });
        if (!rescheduled) {
          logger.warn(
            { jobId: job.id, workerId },
            'Job failed but its row was no longer claimed by this worker; retry left to the current owner',
          );
        }
      } else {
        // Short reference id so a user's bug report ("my newsletter paused itself") can be matched
        // to a log line — same generation pattern as the ms_sync/google_sync correlationId below,
        // but this one is also persisted (as a prefix) on the job row itself, since the generic
        // dead-letter path has no other record a user could ever quote back to support.
        const correlationId = Math.random().toString(36).slice(2, 10).toUpperCase();
        logger.error(
          { jobId: job.id, queue: job.queue, correlationId, maxAttempts },
          'Job exceeded maximum attempts, marking as failed',
        );
        const deadLettered = await this.settleClaimedJob(job.id, workerId, {
          status: 'failed',
          locked_at: null,
          locked_by: null,
          error: `[ref:${correlationId}] ${errorMsg}`,
          updated_at: new Date(),
        });
        if (!deadLettered) {
          logger.warn(
            { jobId: job.id, workerId, correlationId },
            'Job exhausted its attempts but its row was no longer claimed by this worker; not marked failed here',
          );
        }

        // What giving this job up means for the record it belongs to (the import, the receipt, the
        // newsletter) is declared by each job type next to its handler. Stale recovery below runs
        // the same hooks for a job whose worker process died.
        const { runPermanentFailureHooks } = await loadJobRuntime();
        await runPermanentFailureHooks({
          cause: 'attempts-exhausted',
          db: this.db,
          err,
          errorMsg,
          jobId: String(job.id),
          payload: toJobPayloadRecord(payload),
          rowMarkedFailed: deadLettered,
        });

        // If a recurrent cron-like job fails permanently, schedule the next iteration. A timed-out
        // handler's promise cannot be cancelled and may still be running, so the next run waits at
        // least the stale-recovery window — the same rule the retry path above applies — instead of
        // starting a second copy of the job alongside it after the job's normal interval.
        const minDelayMs = err instanceof JobExecutionTimeoutError ? STALE_JOB_THRESHOLD_MS : 0;
        await this.rescheduleCronJobOnFailure(payload.type, minDelayMs);
      }
    } finally {
      // Reached on success, on handler failure, and on timeout — so neither the heartbeat interval
      // nor the timeout timer can outlive the job.
      this.inFlightJobIds.delete(job.id);
      clearInterval(heartbeat);
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }

    return true;
  }

  private reconnectListener() {
    if (this.pgClient) {
      void this.pgClient.end().catch(() => {
        /* noop */
      });
      this.pgClient = null;
    }
    if (!this.isRunning) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      void this.setupListener();
    }, 5000);
  }

  private async recoverStaleJobs(): Promise<void> {
    try {
      const staleTime = new Date(Date.now() - STALE_JOB_THRESHOLD_MS);

      // A job that crashes the worker process (OOM, native fault, an escaping rejection) stops
      // heartbeating and never reaches the catch that enforces max_attempts, so it goes stale.
      // Dead-letter such a job once it has been claimed max_attempts times instead of requeuing it
      // forever — otherwise a poison job re-crashes the worker every stale window indefinitely.
      // `attempts` is incremented at claim time, so it reflects real tries.
      const deadLettered = await this.db
        .updateTable('background_jobs')
        .set({
          status: 'failed',
          locked_at: null,
          locked_by: null,
          updated_at: new Date(),
          error: STALE_DEAD_LETTER_ERROR,
        })
        .where('status', '=', 'processing')
        .where('locked_at', '<', staleTime)
        .where(sql<boolean>`attempts >= coalesce(max_attempts, 3)`)
        .returning(['id', sql<string | null>`payload->>'type'`.as('type'), 'payload'])
        .execute();

      // A job whose worker process died never reaches the catch in processNextJob, so the record it
      // belongs to would stay "in progress" for ever. Run the same failure hooks that catch runs.
      if (deadLettered.length > 0) {
        const { runPermanentFailureHooks } = await loadJobRuntime();
        for (const row of deadLettered) {
          await runPermanentFailureHooks({
            cause: 'worker-died',
            db: this.db,
            errorMsg: STALE_DEAD_LETTER_ERROR,
            jobId: String(row.id),
            payload: toJobPayloadRecord(row.payload),
            rowMarkedFailed: true,
          });
        }
      }

      // Mirror of the in-process dead-letter path in processNextJob: a dead-lettered recurring
      // (cron) job whose chain isn't re-seeded silently stops until the next deploy — retention
      // pruning, scheduled deletions, the ops watchdog itself. rescheduleCronJobOnFailure no-ops
      // for non-cron types and scheduleNextRun dedups under an advisory lock, so calling it for
      // every distinct dead-lettered type is safe.
      const deadLetteredTypes = new Set(deadLettered.map((row) => row.type).filter((type) => type != null));
      for (const type of deadLetteredTypes) {
        await this.rescheduleCronJobOnFailure(type);
      }

      // Requeue stale jobs that still have retries left.
      await this.db
        .updateTable('background_jobs')
        .set({
          status: 'pending',
          locked_at: null,
          locked_by: null,
          updated_at: new Date(),
          error: 'Job processing timed out',
        })
        .where('status', '=', 'processing')
        .where('locked_at', '<', staleTime)
        .where(sql<boolean>`attempts < coalesce(max_attempts, 3)`)
        .execute();

      await this.giveUpUnfinishedRecords();
    } catch (err) {
      logger.error({ err }, 'Failed to recover stale background jobs');
    }
  }

  /**
   * End the records that still read "in progress" although no job is left to finish them: the write
   * that should have ended them failed, or their job was never queued or was lost.
   */
  private async giveUpUnfinishedRecords(): Promise<void> {
    const records = await findUnfinishedRecords(this.db);
    if (records.length === 0) return;
    const { runPermanentFailureHooks } = await loadJobRuntime();
    for (const { jobType, payload, recordId, tenantId } of records) {
      logger.warn({ jobType, recordId, tenantId }, 'Giving up a record that has no job left to finish it');
      await runPermanentFailureHooks({
        cause: 'worker-died',
        db: this.db,
        errorMsg: EXPORT_TIMED_OUT_MESSAGE,
        jobId: NO_JOB_ID,
        payload,
        rowMarkedFailed: true,
      });
    }
  }

  /**
   * Mark a job whose handler finished as completed. Never throws.
   *
   * The handler's work is already done, so a failure of this write must not be treated as a
   * handler failure: requeuing the job would repeat its side effects (a second email or SMS). The
   * write is retried a few times with a short wait, which covers a dropped connection or a brief
   * database restart.
   *
   * Remaining risk: if every try fails, the row stays 'processing' with this worker's claim on it.
   * Once its lock is older than STALE_JOB_THRESHOLD_MS, recoverStaleJobs requeues it (or
   * dead-letters it on its last attempt) and the handler runs again. That needs the database to
   * be unreachable for the whole retry window and then reachable again for stale recovery; the
   * error logged here is the record of it. Handlers that must never repeat keep their own
   * idempotency guards for this reason.
   */
  private async recordJobCompleted(jobId: string, workerId: string): Promise<void> {
    const delaysMs = this.completionRetryDelaysMs;
    for (let attempt = 0; ; attempt++) {
      try {
        // Only while this worker still holds the claim (see settleClaimedJob). An unconditional
        // UPDATE could stamp 'completed' on a row that shutdown release or stale recovery had
        // already handed back to 'pending'.
        const settled = await this.settleClaimedJob(jobId, workerId, {
          status: 'completed',
          locked_at: null,
          locked_by: null,
          updated_at: new Date(),
        });
        if (settled) {
          logger.info({ jobId }, 'Job completed successfully');
        } else {
          // The work is done, but the row now belongs to someone else (a release/recovery requeue,
          // or another worker that re-claimed it). Do NOT retry or rewrite it from here: whoever
          // owns the row decides its fate. (Also reached when an earlier try here did commit but
          // its reply was lost: the row is then already 'completed'.)
          logger.warn(
            { jobId, workerId },
            'Job finished but its row was no longer claimed by this worker; leaving the current owner state alone',
          );
        }
        return;
      } catch (err: unknown) {
        const delayMs = delaysMs[attempt];
        if (delayMs === undefined) {
          logger.error(
            { err, jobId, workerId, tries: attempt + 1 },
            'Job finished but could not be marked completed; its row stays processing until stale recovery',
          );
          Sentry.captureException(err, { extra: { jobId, stage: 'mark-completed' } });
          return;
        }
        logger.warn({ err, jobId, retryInMs: delayMs }, 'Marking a finished job completed failed; retrying');
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  /**
   * Write a terminal (or retry) state for a job THIS worker claimed, and only while the claim
   * still holds: `status = 'processing'` and `locked_by` still equal to this run's worker id.
   *
   * Without those two predicates the settle write matches on `id` alone, so it lands even after
   * the row has been handed to someone else — shutdown release, stale recovery, or a re-claim by
   * another worker. That is how one import could end up both marked completed and sitting in the
   * queue for a second run against the same `processed_row_offset`.
   *
   * Returns true when the row was still ours and the write landed, false when it was not (the
   * caller logs and leaves the current owner's state untouched).
   */
  private async settleClaimedJob(
    jobId: string,
    workerId: string,
    changes: Updateable<BackgroundJobs>,
  ): Promise<boolean> {
    const result = await this.db
      .updateTable('background_jobs')
      .set(changes)
      .where('id', '=', jobId)
      .where('status', '=', 'processing')
      .where('locked_by', '=', workerId)
      .executeTakeFirst();
    if (Number(result?.numUpdatedRows ?? 0) > 0) return true;

    // Read back who holds the row now. Skipping the write is correct here, but "the write was
    // skipped" on its own is not diagnosable: whether the row was deleted, requeued, or taken by
    // another worker changes what an operator should do about it. This costs one extra query on a
    // path that only runs when the claim was already lost.
    const current = await this.db
      .selectFrom('background_jobs')
      .select(['status', 'locked_by'])
      .where('id', '=', jobId)
      .executeTakeFirst();
    logger.warn(
      {
        jobId,
        workerId,
        rowExists: current != null,
        currentStatus: current?.status ?? null,
        currentLockedBy: current?.locked_by ?? null,
      },
      'Settle write skipped: this worker no longer holds the claim on the job row',
    );
    return false;
  }

  /**
   * Put a job back to run at the time its handler named. The claim's attempt is given back, because
   * the handler decided not to do the work rather than failing at it.
   */
  private async postponeJob(job: ClaimedJob, workerId: string, reason: JobPostponedError): Promise<void> {
    logger.info({ jobId: job.id, runAt: reason.runAt.toISOString(), reason: reason.message }, 'Job postponed');
    await this.settleClaimedJob(job.id, workerId, {
      status: 'pending',
      locked_at: null,
      locked_by: null,
      error: reason.message,
      run_at: reason.runAt,
      attempts: Math.max(Number(job.attempts) - 1, 0),
      updated_at: new Date(),
    });
  }

  /**
   * Shutdown drain deadline passed with jobs still running: hand their rows back to the queue so
   * the next deploy's worker picks them up ~90s later instead of 30 minutes later via stale
   * recovery. The attempts decrement refunds the claim-time increment — a deploy kill is not a
   * real execution failure, and without the refund three deploys against the same long job would
   * dead-letter it.
   *
   * Guarded on status='processing' so a job that finishes (or fails) between the deadline and the
   * force-exit keeps its final state. The reverse collision — this release landing first and the
   * settle write then overwriting it — is prevented on the other side: settleClaimedJob requires
   * status='processing' AND locked_by = the running worker's id, both of which this UPDATE clears.
   * So exactly one of the two writes can win.
   */
  private async releaseInFlightJobs(): Promise<void> {
    const jobIds = [...this.inFlightJobIds];
    if (jobIds.length === 0) return;

    logger.warn({ jobIds }, 'Shutdown drain deadline passed; releasing in-flight jobs back to pending');
    try {
      await this.db
        .updateTable('background_jobs')
        .set({
          status: 'pending',
          locked_at: null,
          locked_by: null,
          // See SHUTDOWN_RELEASE_RUN_DELAY_MS: the delay outlives the force-exit backstop, so the
          // zombie handler in this process is dead before any new process can claim the row.
          run_at: new Date(Date.now() + SHUTDOWN_RELEASE_RUN_DELAY_MS),
          attempts: sql<number>`greatest(attempts - 1, 0)`,
          updated_at: new Date(),
        })
        .where('id', 'in', jobIds)
        .where('status', '=', 'processing')
        .execute();
    } catch (err) {
      logger.error({ err, jobIds }, 'Failed to release in-flight jobs during shutdown');
    }
  }

  /**
   * A dead-lettered cron job must still get its next run queued, or the chain stops until the next
   * deploy — silent breakage, since nothing else re-seeds it while the process lives. (For
   * ops_watchdog it's worse than silent: no run means no heartbeat, so /healthz/worker goes stale
   * and alerts until it recovers.) Intervals come from CRON_JOBS so no cron can be forgotten here.
   */
  private async rescheduleCronJobOnFailure(type: string, minDelayMs = 0): Promise<void> {
    if (!isCronJobType(type)) return;

    try {
      await scheduleNextRun(this.db, type, Math.max(CRON_JOBS[type], minDelayMs));
    } catch (schedErr) {
      logger.error({ err: schedErr, type }, 'Failed to reschedule failed cron job');
    }
  }

  private async setupListener() {
    if (!this.isRunning) return;
    try {
      // N-6: TCP keep-alive, so a LISTEN connection the network dropped without closing is detected
      // and the 'error'/'end' listeners below reconnect it.
      this.pgClient = new Client({
        ...env.db,
        keepAlive: true,
        keepAliveInitialDelayMillis: DB_KEEPALIVE_INITIAL_DELAY_MS,
      });
      await this.pgClient.connect();

      this.pgClient.on('notification', (msg) => {
        if (msg.channel === 'background_jobs_channel') {
          logger.debug('Background Job Worker received notify, waking up...');
          this.wakeUp();
        }
      });

      this.pgClient.on('error', (err) => {
        logger.error({ err }, 'Postgres listener client error');
        this.reconnectListener();
      });

      this.pgClient.on('end', () => {
        logger.warn('Postgres listener connection closed');
        this.reconnectListener();
      });

      await this.pgClient.query('LISTEN background_jobs_channel');
      logger.info('Listening for background_jobs notifications');
    } catch (err) {
      logger.error({ err }, 'Failed to setup Postgres listener');
      this.reconnectListener();
    }
  }

  private wakeUp() {
    // A NOTIFY means work may be waiting — drain the pool right away, superseding any idle backoff.
    this.scheduleDrain(0);
  }
}
