import type * as PgModule from 'pg';
import { sql } from 'kysely';
import { describe, expect, it, vi } from 'vitest';

/**
 * DB-4: every statement has a time limit, and a longer one ends with the transaction that asked
 * for it. The limit is shortened to SHORT_MS here, and the pool holds one connection, so every
 * query in this file runs on the connection the previous one used.
 */
const { SHORT_MS, LOCK_MS } = vi.hoisted(() => ({ SHORT_MS: 500, LOCK_MS: 200 }));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  class SingleConnectionPool extends actual.Pool {
    constructor(config: PgModule.PoolConfig) {
      super({ ...config, max: 1 });
    }
  }
  return { ...actual, default: { ...actual, Pool: SingleConnectionPool }, Pool: SingleConnectionPool };
});
vi.mock('./statement-timeout', async (importOriginal) => ({
  ...(await importOriginal<typeof StatementTimeout>()),
  DEFAULT_STATEMENT_TIMEOUT_MS: SHORT_MS,
  DEFAULT_LOCK_TIMEOUT_MS: LOCK_MS,
}));

import { Client } from 'pg';
import { env } from '../../env';
import { toTRPCError } from '../errors/to-trpc-errors';
import { BaseRepository } from './base.repo';
import type * as StatementTimeout from './statement-timeout';
import {
  STATEMENT_TIMEOUT_MESSAGE,
  errorMessageOf,
  executeWithStatementTimeout,
  extendStatementTimeout,
  withStatementTimeout,
} from './statement-timeout';

const LONGER_MS = 20_000;
const db = BaseRepository.dbInstance;
/** Longer than SHORT_MS, shorter than LONGER_MS. */
const slowQuery = sql`select pg_sleep(1.2)`;
const CANCELLED = { code: '57014' };

async function currentLimit(on = db): Promise<{ pid: number; limit: string }> {
  const { rows } = await sql<{ pid: number; limit: string }>`
    select pg_backend_pid() as pid, current_setting('statement_timeout') as limit`.execute(on);
  const row = rows[0];
  if (!row) throw new Error('no row');
  return row;
}

describe('statement time limit (DB-4)', () => {
  it('cancels a statement over the limit, and the connection keeps working', async () => {
    const before = await currentLimit();
    expect(before.limit).toBe(`${SHORT_MS}ms`);
    await expect(slowQuery.execute(db)).rejects.toMatchObject(CANCELLED);
    expect(await currentLimit()).toEqual(before);
  });

  it('also applies inside an ordinary transaction, and rolls it back', async () => {
    await expect(db.transaction().execute((trx) => slowQuery.execute(trx))).rejects.toMatchObject(CANCELLED);
    expect((await currentLimit()).limit).toBe(`${SHORT_MS}ms`);
  });

  it('allows a longer limit for one transaction, and the next user of the connection does not get it', async () => {
    const before = await currentLimit();
    const inside = await withStatementTimeout(db, LONGER_MS, async (trx) => {
      await slowQuery.execute(trx);
      return currentLimit(trx);
    });
    expect(inside).toEqual({ pid: before.pid, limit: '20s' });
    expect(await currentLimit()).toEqual(before);

    const failed = withStatementTimeout(db, LONGER_MS, () => Promise.reject(new Error('work failed')));
    await expect(failed).rejects.toThrow('work failed');
    expect(await currentLimit()).toEqual(before);
    await expect(slowQuery.execute(db)).rejects.toMatchObject(CANCELLED);
  });

  it('runs a query built on the pool under the longer limit', async () => {
    const query = db.selectNoFrom(sql<string>`current_setting('statement_timeout')`.as('limit'));
    expect(await executeWithStatementTimeout(db, LONGER_MS, query)).toEqual([{ limit: '20s' }]);
  });

  it('joins a transaction that is already open without changing its limit', async () => {
    await db.transaction().execute(async (outer) => {
      const inner = await withStatementTimeout(outer, LONGER_MS, (trx) => currentLimit(trx));
      expect(inner.limit).toBe(`${SHORT_MS}ms`);
    });
  });

  it('refuses to change the limit outside a transaction, or to switch it off', async () => {
    await expect(extendStatementTimeout(db as any, LONGER_MS)).rejects.toThrow('needs an open transaction');
    await expect(db.transaction().execute((trx) => extendStatementTimeout(trx, 0))).rejects.toThrow('positive integer');
    expect((await currentLimit()).limit).toBe(`${SHORT_MS}ms`);
  });

  it('does not reach connections opened from the same settings outside the pool', async () => {
    // As the LISTEN clients, the migration runner and the scripts do.
    const client = new Client({ ...env.db });
    await client.connect();
    try {
      const { rows } = await client.query<{ statement_timeout: string }>('show statement_timeout');
      expect(rows).toEqual([{ statement_timeout: '0' }]);
    } finally {
      await client.end();
    }
  });

  it('stops waiting for a lock at the lock limit, also when the statement limit is longer', async () => {
    const lock = sql`select pg_advisory_xact_lock(727274)`;
    const holder = new Client({ ...env.db });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select pg_advisory_xact_lock(727274)');
      const waits = [lock.execute(db), withStatementTimeout(db, LONGER_MS, (trx) => lock.execute(trx))];
      for (const wait of await Promise.allSettled(waits)) {
        const err: unknown = wait.status === 'rejected' ? wait.reason : null;
        expect(err).toMatchObject({ code: '55P03' });
        expect(errorMessageOf(err)).toBe(STATEMENT_TIMEOUT_MESSAGE);
      }
      await holder.query('commit');
      await lock.execute(db); // free again, on the same connection
    } finally {
      await holder.end();
    }
  });

  it('never shows the database wording to a client or on a saved failure', async () => {
    const err: unknown = await slowQuery.execute(db).catch((e: unknown) => e);
    expect(err).toMatchObject(CANCELLED);
    expect(errorMessageOf(err)).toBe(STATEMENT_TIMEOUT_MESSAGE);
    expect(errorMessageOf(new Error('Bad row'))).toBe('Bad row');

    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(toTRPCError(err)).toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Something went wrong, please try again',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
