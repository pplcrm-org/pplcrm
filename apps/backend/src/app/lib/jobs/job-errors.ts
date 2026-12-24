/**
 * Two ways a job handler can end without having failed in the ordinary sense. The worker
 * (worker.ts) recognises both classes; any other thrown value is an ordinary failure.
 */

/**
 * The job may not run yet. The worker puts it back to run at `runAt`. The attempt is not counted and
 * nothing is reported, so a job can be postponed any number of times.
 */
export class JobPostponedError extends Error {
  constructor(
    message: string,
    public readonly runAt: Date,
  ) {
    super(message);
    this.name = 'JobPostponedError';
  }
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Wait before each retry after a temporary failure of an outside service: about 8.5 hours in all. */
const OUTSIDE_SERVICE_RETRY_DELAYS_MS = [5 * MINUTE_MS, 30 * MINUTE_MS, 2 * HOUR_MS, 6 * HOUR_MS] as const;

/** Attempts a job gets when an outside service fails: the first one and one per delay above. */
export const OUTSIDE_SERVICE_MAX_ATTEMPTS = OUTSIDE_SERVICE_RETRY_DELAYS_MS.length + 1;

/** How long to wait after attempt number `attempt` (1 is the first). */
export function outsideServiceRetryDelayMs(attempt: number): number {
  const last = OUTSIDE_SERVICE_RETRY_DELAYS_MS.length - 1;
  const index = Math.min(Math.max(attempt - 1, 0), last);
  return OUTSIDE_SERVICE_RETRY_DELAYS_MS[index] ?? 6 * HOUR_MS;
}

/**
 * An outside service failed in a way that may pass: an outage, a rate limit, a network error. The
 * worker waits longer between attempts than for an ordinary failure, and sends no error report for
 * each attempt: the code that talks to the service reports the outage once.
 */
export class OutsideServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutsideServiceError';
  }
}

/**
 * Whether a job stopped because an outside service failed for now. The mail service also runs inside
 * requests, so it throws an error with a safe message and puts the `OutsideServiceError` in its `cause`.
 */
export function isOutsideServiceFailure(err: unknown): boolean {
  return err instanceof OutsideServiceError || (err instanceof Error && err.cause instanceof OutsideServiceError);
}
