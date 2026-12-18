import type { Pool } from 'pg';

import { logger } from '../logger';

/**
 * How long a pooled database connection may carry no traffic before the operating system sends the
 * first TCP keep-alive probe. Without an explicit delay Node leaves the operating system default in
 * place (two hours on Linux), which is longer than cloud load balancers keep a silent connection.
 */
export const DB_KEEPALIVE_INITIAL_DELAY_MS = 10_000;

const IDLE_CONNECTION_LOST_MESSAGE =
  'An idle database connection was lost; the pool discarded it and will open a new one on the next query';

const IN_USE_CONNECTION_LOST_MESSAGE =
  'A database connection was lost while in use; the query on it fails and the pool discards it on release';

interface ConnectionErrorSummary {
  code?: string;
  message: string;
  name: string;
  stack?: string;
}

/**
 * The fields of a connection error worth logging. `pg-pool` attaches the whole client object to the
 * error it passes to the pool's 'error' listener (`err.client`), so the error is never logged as-is:
 * that would write the client's socket and connection settings into the log.
 */
function summarizeConnectionError(err: Error): ConnectionErrorSummary {
  const summary: ConnectionErrorSummary = { name: err.name, message: err.message, stack: err.stack };
  if ('code' in err && typeof err.code === 'string') summary.code = err.code;
  return summary;
}

/**
 * Keep the process running when the database closes a pooled connection (maintenance restart,
 * failover, idle-connection reset). `pg` reports a broken connection as an 'error' event, and Node
 * turns an 'error' event that has no listener into an uncaught exception, which shutdown.ts answers
 * by draining and exiting. Two separate emitters need a listener:
 *
 *  - The pool, for a connection that broke while idle. `pg-pool` has already removed that
 *    connection, so the next query opens a new one.
 *  - Each client while it is checked out. `pg-pool` takes its own listener off a client for as long
 *    as the client is checked out, so a connection that breaks mid-query or mid-transaction emits
 *    'error' on the client itself. `pg` also rejects the query that was running, so the caller sees
 *    the failure through its normal error path, and the pool discards the client when it is released.
 *
 * The client listener is added on 'acquire' and removed on 'release' so that exactly one of the two
 * listeners is attached at any moment and a lost connection is not logged twice.
 */
export function logPoolConnectionErrors(pool: Pool): void {
  pool.on('error', (err) => {
    logger.error({ err: summarizeConnectionError(err) }, IDLE_CONNECTION_LOST_MESSAGE);
  });

  const onInUseConnectionError = (err: Error): void => {
    logger.error({ err: summarizeConnectionError(err) }, IN_USE_CONNECTION_LOST_MESSAGE);
  };
  pool.on('acquire', (client) => {
    client.on('error', onInUseConnectionError);
  });
  pool.on('release', (_err, client) => {
    client.removeListener('error', onInUseConnectionError);
  });
}
