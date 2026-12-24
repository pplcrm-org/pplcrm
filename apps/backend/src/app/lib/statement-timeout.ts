import type { Compilable, Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * How long one SQL statement may run before Postgres cancels it (DB-4).
 *
 * The default is set on every connection as the app's pool hands it out (`onReserveConnection` in
 * base.repo.ts), not as a pg connection option: pg sends that option as a startup parameter, and a
 * connection pooler such as PgBouncer refuses connections that carry one it does not know.
 * Migrations, scripts and the LISTEN clients open their own connections and have no limit.
 *
 * The clock includes time spent waiting for a lock. A statement over its limit fails with Postgres
 * code 57014, which the API reports as its usual generic error and the job worker retries as usual.
 */
export const DEFAULT_STATEMENT_TIMEOUT_MS = 60_000;

/**
 * How long one statement may wait for a lock before Postgres cancels it, with code 55P03. Set beside
 * the statement limit, and shorter, so a blocked request gives its pooled connection back sooner. It
 * stays the same in transactions that ask for a longer statement limit: they need the time to work,
 * not to wait. Also applies to the advisory locks taken with pg_advisory_xact_lock.
 */
export const DEFAULT_LOCK_TIMEOUT_MS = 30_000;

/**
 * For statements whose work grows with a workspace's data: bulk deletes, full-membership scans,
 * rebuilds. Below DEFAULT_JOB_TIMEOUT_MS (15 minutes, lib/jobs/cron-registry.ts), so the statement is
 * cancelled before the worker gives up on the job and leaves it running.
 */
export const LONG_STATEMENT_TIMEOUT_MS = 10 * 60_000;

/**
 * For the two statements that may need most of a 60-minute job: erasing a whole workspace, and the
 * single query a CSV export streams from. Below LONG_JOB_TIMEOUT_MS for the same reason.
 */
export const WHOLE_WORKSPACE_STATEMENT_TIMEOUT_MS = 50 * 60_000;

/** query_canceled (over the statement limit) and lock_not_available (over the lock limit). */
const TIME_LIMIT_CODES: ReadonlySet<unknown> = new Set(['57014', '55P03']);

/** Shown to users (and kept on failed imports and exports) in place of the database's wording. */
export const STATEMENT_TIMEOUT_MESSAGE = 'This took too long and was stopped. Please try again.';

/**
 * Changes the limit for the rest of `trx` only. Postgres drops the setting when the transaction
 * ends, so the next user of the pooled connection never sees it. Outside a transaction it would
 * have no effect, hence the check.
 */
export async function extendStatementTimeout(trx: Transaction<Models>, timeoutMs: number): Promise<void> {
  if (!trx.isTransaction) throw new Error('extendStatementTimeout: needs an open transaction');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    // 0 would switch the limit off.
    throw new Error(`extendStatementTimeout: timeoutMs must be a positive integer, got ${String(timeoutMs)}`);
  }
  await sql`select set_config('statement_timeout', ${String(timeoutMs)}, true)`.execute(trx);
}

export function isOpenTransaction(db: Kysely<Models>): db is Transaction<Models> {
  return db.isTransaction;
}

/**
 * Runs `fn` in its own transaction with a longer limit. Given a transaction that is already open,
 * `fn` joins it and the limit stays whatever its owner chose.
 */
export async function withStatementTimeout<R>(
  db: Kysely<Models>,
  timeoutMs: number,
  fn: (trx: Transaction<Models>) => Promise<R>,
): Promise<R> {
  if (isOpenTransaction(db)) return fn(db);
  return db.transaction().execute(async (trx) => {
    await extendStatementTimeout(trx, timeoutMs);
    return fn(trx);
  });
}

/** {@link withStatementTimeout} for one query that was built elsewhere; returns its rows. */
export async function executeWithStatementTimeout<R>(
  db: Kysely<Models>,
  timeoutMs: number,
  query: Compilable<R>,
): Promise<R[]> {
  return withStatementTimeout(db, timeoutMs, async (trx) => (await trx.executeQuery(query)).rows);
}

/** Whether Postgres stopped a statement for running, or for waiting for a lock, too long. */
export function isStatementTimeout(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && TIME_LIMIT_CODES.has(err.code);
}

/**
 * The text to show or keep for a failure. It is the error's own message, except for a cancelled
 * statement, whose message is raw database wording.
 */
export function errorMessageOf(err: unknown): string {
  if (isStatementTimeout(err)) return STATEMENT_TIMEOUT_MESSAGE;
  return err instanceof Error && err.message ? err.message : String(err);
}
