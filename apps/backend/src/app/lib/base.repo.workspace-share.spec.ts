import { type ControlledTransaction, sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../env';
import { AppError } from '../errors/app-errors';
import { BaseRepository } from './base.repo';
import { runAcrossTenants, runWithTenant } from './tenant-context';

/**
 * One workspace cannot hold every database connection of the process, whatever its requests and jobs
 * do (A-4). Three are always left to the others.
 */
const LARGE = '101';
const OTHER = '202';
const SHARE = env.dbPoolMax - 3;
/** How long a query waits for a connection. */
const WAIT_MS = 5_000;

const db = BaseRepository.dbInstance;
const held: ControlledTransaction<Models>[] = [];

/** Keeps a connection of the workspace in use. */
async function hold(tenantId: string): Promise<void> {
  held.push(await runWithTenant(tenantId, () => db.startTransaction().execute()));
}
const giveBackOne = async (): Promise<void> => {
  await held.pop()?.rollback().execute();
};
const query = (tenantId: string): Promise<unknown> => runWithTenant(tenantId, () => sql`SELECT 1`.execute(db));

const outcomeOf = (work: Promise<unknown>): { state: string; error?: unknown } => {
  const outcome: { state: string; error?: unknown } = { state: 'waiting' };
  work.then(
    () => (outcome.state = 'done'),
    (error: unknown) => {
      outcome.state = 'refused';
      outcome.error = error;
    },
  );
  return outcome;
};

afterEach(async () => {
  while (held.length > 0) await giveBackOne();
});

describe('the database connections of one workspace', () => {
  it('leave three to other workspaces and to the work of all workspaces', async () => {
    // More slow lists than the pool has connections. Each keeps its connection until it is given back.
    const lists = Array.from({ length: env.dbPoolMax + 1 }, () => hold(LARGE));
    await expect.poll(() => held.length).toBe(SHARE);
    await Promise.all([query(OTHER), query('303'), runAcrossTenants(() => sql`SELECT 1`.execute(db))]);
    expect(held).toHaveLength(SHARE);

    for (let i = 0; i < lists.length - SHARE; i++) await giveBackOne();
    await Promise.all(lists);
  });

  it('are all of its share, and one more query waits until one is given back', async () => {
    for (let i = 0; i < SHARE - 1; i++) await hold(LARGE);
    await query(LARGE); // the last of its share

    await hold(LARGE);
    const waiting = outcomeOf(query(LARGE));
    await query(OTHER);
    await query(OTHER);
    expect(waiting.state).toBe('waiting');

    await giveBackOne();
    await expect.poll(() => waiting.state).toBe('done');
    await query(LARGE);
  });

  it('refuse a query that waited as long as for the pool, as a passing fault and not as a final answer', async () => {
    for (let i = 0; i < SHARE; i++) await hold(LARGE);
    const waiting = outcomeOf(query(LARGE));
    await expect.poll(() => waiting.state, { timeout: 2 * WAIT_MS }).toBe('refused');
    expect(waiting.error).toBeInstanceOf(Error);
    expect(waiting.error).not.toBeInstanceOf(AppError);
  });

  it('are given back by a query that failed', async () => {
    for (let i = 0; i < SHARE - 1; i++) await hold(LARGE);
    for (let i = 0; i < 3; i++) {
      await expect(runWithTenant(LARGE, () => sql`SELECT 1 / 0`.execute(db))).rejects.toThrow(/division by zero/);
    }
    await query(LARGE);
  });
});
