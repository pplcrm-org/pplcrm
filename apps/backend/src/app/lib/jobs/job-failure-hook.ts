import type { Kysely } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

/**
 * Why a job will never run again.
 *  - `attempts-exhausted`: its handler threw on the last attempt it was allowed.
 *  - `worker-died`: the process running it stopped (out of memory, a crash) on its last attempt,
 *    so no handler error exists; stale recovery found the abandoned row.
 */
export type JobFailureCause = 'attempts-exhausted' | 'worker-died';

export type JobPayloadRecord = Record<string, unknown>;

export interface PermanentJobFailure {
  cause: JobFailureCause;
  db: Kysely<Models>;
  /** The handler's error. Absent when the worker died. */
  err?: unknown;
  errorMsg: string;
  jobId: string;
  payload: JobPayloadRecord;
  /**
   * False when the job row could not be marked failed because another worker holds it now. That
   * worker may be finishing the job, so a hook that would stop the work must not run.
   */
  rowMarkedFailed: boolean;
}

/**
 * What one kind of job does to its own record (the import, the receipt, the newsletter) when the
 * job is given up for good, so the record does not read "in progress" for ever.
 *
 * A hook is declared next to the job's handler and listed in `failure-hooks.ts`. Both places that
 * give a job up call every hook through `runPermanentFailureHooks`, so a job type cannot be
 * handled in one of them and forgotten in the other.
 */
export interface JobFailureHook {
  /** Used in the log line when the hook itself fails. */
  name: string;
  matches(payload: JobPayloadRecord): boolean;
  onPermanentFailure(failure: PermanentJobFailure): Promise<void>;
  /** Run only when this worker marked the job row failed. See `rowMarkedFailed`. */
  requiresRowMarkedFailed?: boolean;
}

function isRecord(value: unknown): value is JobPayloadRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A stored job payload as a plain object. Anything that is not one becomes an empty object. */
export function toJobPayloadRecord(stored: unknown): JobPayloadRecord {
  if (typeof stored !== 'string') return isRecord(stored) ? stored : {};
  try {
    const parsed: unknown = JSON.parse(stored);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
