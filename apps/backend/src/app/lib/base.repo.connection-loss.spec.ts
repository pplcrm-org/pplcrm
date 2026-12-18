import { sql } from 'kysely';
import type * as PgModule from 'pg';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../env';
import { logger } from '../logger';
import { BaseRepository } from './base.repo';
import { DB_KEEPALIVE_INITIAL_DELAY_MS } from './db-pool-errors';

/**
 * DB-3: a database connection closed by the server (maintenance restart, failover, idle reset) must
 * not stop the process. `pg` reports a broken connection as an 'error' event; an 'error' event with
 * no listener is an uncaught exception, which shutdown.ts answers by draining and exiting.
 *
 * The pool in base.repo.ts is module-private, so this file records it as it is constructed: `pg` is
 * mocked with a subclass of the real Pool that only remembers its instances. Everything else is the
 * real driver, and the last two tests terminate real backends in the test database.
 */

const mocks = vi.hoisted(() => ({
  pools: [] as Pool[],
}));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  class RecordingPool extends actual.Pool {
    constructor(config?: PoolConfig) {
      super(config);
      mocks.pools.push(this);
    }
  }
  return { ...actual, Pool: RecordingPool };
});

/** Time allowed for a late second event (the socket close after the server's message) to arrive. */
const SETTLE_MS = 200;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

const NOTICE_WAIT = { timeout: 5_000, interval: 20 };
const MAX_EVENTS_PER_LOST_CONNECTION = 2;

const IDLE_MESSAGE = /idle database connection was lost/;
const IN_USE_MESSAGE = /database connection was lost while in use/;

function repoPool(): Pool {
  // Touch the repository so base.repo.ts has certainly been evaluated.
  expect(BaseRepository.dbInstance).toBeDefined();
  const pool = mocks.pools[0];
  if (!pool) throw new Error('base.repo.ts did not construct a pg Pool');
  return pool;
}

async function backendPid(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
  const pid = rows[0]?.pid;
  if (pid == null) throw new Error('pg_backend_pid() returned no row');
  return pid;
}

async function terminateBackend(via: PoolClient | Pool, pid: number): Promise<boolean> {
  const { rows } = await via.query<{ terminated: boolean }>('select pg_terminate_backend($1) as terminated', [pid]);
  return rows[0]?.terminated === true;
}

describe('database pool: a lost connection does not stop the process (DB-3)', () => {
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown): void => {
    uncaught.push(err);
  };
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    uncaught.length = 0;
    process.on('uncaughtException', onUncaught);
    errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.off('uncaughtException', onUncaught);
    vi.restoreAllMocks();
  });

  /**
   * Resolves once the process has noticed the lost connection, whichever way it did: a log line
   * (the handled path) or an uncaught exception (the unhandled path). The tests then assert which.
   */
  const lossNoticed = (): Promise<void> =>
    vi.waitFor(() => expect(errorLog.mock.calls.length + uncaught.length).toBeGreaterThan(0), NOTICE_WAIT);

  it('constructs exactly one pool, with TCP keep-alive on and the other settings unchanged', () => {
    const pool = repoPool();
    expect(mocks.pools).toHaveLength(1);
    expect(pool.options.keepAlive).toBe(true);
    expect(pool.options.keepAliveInitialDelayMillis).toBe(DB_KEEPALIVE_INITIAL_DELAY_MS);
    expect(DB_KEEPALIVE_INITIAL_DELAY_MS).toBeGreaterThan(0);

    // Unchanged by DB-3: pool size, timeouts, application name, SSL.
    expect(pool.options.max).toBe(env.dbPoolMax);
    expect(pool.options.connectionTimeoutMillis).toBe(5_000);
    expect(pool.options.idleTimeoutMillis).toBe(30_000);
    expect(pool.options.application_name).toBe('pplcrm-api');
    expect(pool.options.ssl).toBe(env.db.ssl);
  });

  it("an 'error' event on the pool does not throw and is logged once, without the client object", () => {
    const pool = repoPool();
    // pg-pool attaches the client to the error it emits; the log line must not carry it.
    const err = Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
      client: { password: 'must-not-be-logged' },
    });

    expect(() => pool.emit('error', err, {})).not.toThrow();

    expect(errorLog).toHaveBeenCalledTimes(1);
    const [fields, message] = errorLog.mock.calls[0] ?? [];
    expect(message).toMatch(IDLE_MESSAGE);
    expect(fields).toEqual({
      err: { name: 'Error', message: err.message, code: '57P01', stack: expect.any(String) },
    });
    expect(JSON.stringify(fields)).not.toContain('must-not-be-logged');
  });

  it('terminating an idle pooled connection is logged once, and the next query opens a new connection', async () => {
    const pool = repoPool();
    const victim = await pool.connect();
    const killer = await pool.connect();
    let victimPid: number;
    try {
      try {
        victimPid = await backendPid(victim);
      } finally {
        victim.release(); // back in the pool, idle
      }
      expect(await terminateBackend(killer, victimPid)).toBe(true);
    } finally {
      killer.release();
    }

    await lossNoticed();
    await settle();

    expect(uncaught).toEqual([]);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0]?.[1]).toMatch(IDLE_MESSAGE);

    // The process is still running and the pool still works: this query runs on a live connection.
    const result = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(BaseRepository.dbInstance);
    expect(result.rows[0]?.pid).toBeDefined();
    expect(result.rows[0]?.pid).not.toBe(victimPid);
  });

  it('terminating a connection that is checked out fails its query, does not stop the process, and the pool recovers', async () => {
    const pool = repoPool();
    const victim = await pool.connect();
    let victimPid: number;
    try {
      victimPid = await backendPid(victim);
      // The victim is checked out, so pool.query() runs on a different connection.
      expect(await terminateBackend(pool, victimPid)).toBe(true);

      await lossNoticed();
      await settle();

      expect(uncaught).toEqual([]);
      // pg reports one terminated connection as up to two events: the server's message, then the
      // socket closing.
      expect(errorLog.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(errorLog.mock.calls.length).toBeLessThanOrEqual(MAX_EVENTS_PER_LOST_CONNECTION);
      for (const call of errorLog.mock.calls) expect(call[1]).toMatch(IN_USE_MESSAGE);
      // The caller sees the failure through its own query, which is the normal error path.
      await expect(victim.query('select 1')).rejects.toThrow();
    } finally {
      victim.release();
    }

    const result = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(BaseRepository.dbInstance);
    expect(result.rows[0]?.pid).toBeDefined();
    expect(result.rows[0]?.pid).not.toBe(victimPid);
    expect(uncaught).toEqual([]);
  });

  it("does not accumulate 'error' listeners on a connection across checkouts", async () => {
    const pool = repoPool();
    const CHECKOUTS = 20;

    const first = await pool.connect();
    first.release();
    const afterFirstRelease = first.listenerCount('error');

    let last: PoolClient = first;
    for (let i = 0; i < CHECKOUTS; i++) {
      last = await pool.connect();
      // While checked out, at least one listener must be attached or a lost connection is uncaught.
      expect(last.listenerCount('error')).toBeGreaterThan(0);
      last.release();
    }

    expect(last.listenerCount('error')).toBe(afterFirstRelease);
  });
});
