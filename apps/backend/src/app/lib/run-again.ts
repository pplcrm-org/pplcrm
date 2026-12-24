import { setTimeout as wait } from 'node:timers/promises';

import { logger } from '../logger';

/**
 * Runs a transaction again when the database cancelled it because of other work at the same moment.
 * Nothing is wrong with the data then, and a second run usually succeeds.
 */

const DEADLOCK = '40P01';
const SERIALIZATION_FAILURE = '40001';
/** A row this one names is gone. Worth another run only when each run looks its records up again. */
export const MISSING_REFERENCE = '23503';
/** The statement waited too long for a lock (DEFAULT_LOCK_TIMEOUT_MS). */
export const LOCK_TIMEOUT = '55P03';

const MAX_RUNS = 4;
/** A lock timeout has already cost half a minute, so it is followed by one more run at most. */
const MAX_RUNS_AFTER_LOCK_TIMEOUT = 2;
/** The pause before run n+1 is n times this, plus up to as much again, so that two do not meet again. */
const PAUSE_MS = 25;

interface RunAgainOptions {
  /** Codes to run again for, besides a deadlock and a serialization failure. */
  also?: ReadonlyArray<typeof LOCK_TIMEOUT | typeof MISSING_REFERENCE>;
}

/**
 * For a record that was read earlier in the transaction and is gone when it is changed. Such an update
 * changes no row and gives no error, unlike a new row that names the record.
 */
export class RecordGoneError extends Error {
  public readonly code = MISSING_REFERENCE;
}

function codeOf(err: unknown): unknown {
  return typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
}

/**
 * Calls `run`, and calls it again when the database cancelled it, up to four times in all. The last error
 * is thrown on.
 *
 * `run` must open its own transaction and do all its work in it: the whole of it is repeated, so anything
 * it does outside the transaction (a counter in memory, a mail, a file) would happen twice. `run` is told
 * which errors will lead to another run, for a caller that otherwise handles an error itself.
 */
export async function runAgainAfterCollision<R>(
  run: (willRunAgain: (err: unknown) => boolean) => Promise<R>,
  { also = [] }: RunAgainOptions = {},
): Promise<R> {
  const codes = new Set<unknown>([DEADLOCK, SERIALIZATION_FAILURE, ...also]);
  for (let runs = 1; ; runs++) {
    const willRunAgain = (err: unknown): boolean => {
      const code = codeOf(err);
      return codes.has(code) && runs < (code === LOCK_TIMEOUT ? MAX_RUNS_AFTER_LOCK_TIMEOUT : MAX_RUNS);
    };
    try {
      return await run(willRunAgain);
    } catch (err: unknown) {
      if (!willRunAgain(err)) throw err;
      logger.warn({ code: codeOf(err), runs }, 'The database cancelled a transaction; running it again');
      await wait(PAUSE_MS * (runs + Math.random()));
    }
  }
}
