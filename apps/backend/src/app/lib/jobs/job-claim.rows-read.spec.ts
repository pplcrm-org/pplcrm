import { sql } from 'kysely';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { claimNextPendingJob, type ClaimedJob } from './job-claim';

/**
 * A search that finds nothing must not read the jobs it may not run. An import leaves one address
 * lookup per household waiting, for days, and the queue is searched after every finished job.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

const FEW = 10;
const MANY = 4000;
/** Other spec files queue jobs meanwhile, and the search reads two rows for each of their workspaces. */
const NOISE = 1000;
const IN_FLIGHT_CAP = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Above every band of the other specs that claim jobs. */
const PRIORITY = 11_000;

interface PlanNode {
  'Node Type': string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  Plans?: PlanNode[];
}

const rowsOf = (node: PlanNode): number => {
  const own = node['Node Type'].endsWith('Scan')
    ? node['Actual Loops'] * (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0))
    : 0;
  return own + (node.Plans ?? []).reduce((sum, child) => sum + rowsOf(child), 0);
};

/** Runs `work` and counts the rows its searches of the queue read, on their own connection and settings. */
async function rowsReadBy<T>(work: () => Promise<T>): Promise<{ read: number; result: T }> {
  let read = 0;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called below with the client as `this`
  const original = Client.prototype.query as (this: Client, ...args: unknown[]) => Promise<{ rows: unknown[] }>;
  const spy = vi.spyOn(Client.prototype, 'query').mockImplementation(async function (this: Client, ...args: unknown[]) {
    const [text, values] = args;
    if (typeof text === 'string' && /^\s*(select|with)\b/i.test(text) && text.includes('background_jobs')) {
      const { rows } = await original.call(this, `EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, values);
      const plan = (rows[0] as { 'QUERY PLAN': { Plan: PlanNode }[] })['QUERY PLAN'][0]?.Plan;
      if (plan) read += rowsOf(plan);
    }
    return original.apply(this, args);
  } as never);
  try {
    const result = await work();
    return { read, result };
  } finally {
    spy.mockRestore();
  }
}

describe('a search of the job queue', () => {
  const tenants: string[] = [];
  const foreign: string[] = [];

  async function tenant(): Promise<string> {
    const id = rand();
    await db.insertInto('tenants').values({ id, name: 'Queue search' }).execute();
    tenants.push(id);
    return id;
  }

  async function addJobs(tenantId: string, count: number, runAt: Date, status = 'pending'): Promise<void> {
    await sql`
      INSERT INTO background_jobs (tenant_id, status, payload, run_at, priority, locked_at)
      SELECT ${tenantId}::bigint, ${status}, '{"type":"noop"}'::jsonb, ${runAt}::timestamptz, ${PRIORITY}::int,
        ${status === 'processing' ? new Date() : null}::timestamptz
      FROM generate_series(1, ${count}::int)
    `.execute(db);
  }

  /** Claims once. A job of another spec file, which can only be found when none of ours may run, is handed back. */
  async function claim(): Promise<ClaimedJob | null> {
    const job = await claimNextPendingJob(db, 'rows-read-worker', IN_FLIGHT_CAP);
    if (job && !tenants.includes(String(job.tenant_id))) {
      foreign.push(String(job.id));
      return null;
    }
    return job;
  }

  let waiting: string;
  beforeEach(async () => {
    waiting = await tenant();
  });

  afterEach(async () => {
    if (foreign.length > 0) {
      await db
        .updateTable('background_jobs')
        .set({ status: 'pending', locked_at: null, locked_by: null, attempts: sql`greatest(attempts - 1, 0)` })
        .where('id', 'in', foreign.splice(0))
        .execute();
    }
    await db.deleteFrom('background_jobs').where('tenant_id', 'in', tenants).execute();
    await db.deleteFrom('tenants').where('id', 'in', tenants.splice(0)).execute();
  });

  it.each([
    ['dated tomorrow', new Date(Date.now() + DAY_MS), 0],
    ['of a workspace at its limit', new Date(Date.now() - DAY_MS), IN_FLIGHT_CAP],
  ])('does not read the waiting jobs %s', async (_what, runAt, running) => {
    if (running > 0) await addJobs(waiting, running, runAt, 'processing');
    await addJobs(waiting, FEW, runAt);
    const few = await rowsReadBy(claim);
    await addJobs(waiting, MANY - FEW, runAt);
    const many = await rowsReadBy(claim);

    expect(few.result).toBeNull();
    expect(many.result).toBeNull();
    expect(few.read).toBeGreaterThan(0);
    expect(many.read - few.read).toBeLessThan(NOISE);
  });

  it('finds the one job that may run behind them, whichever workspace it belongs to', async () => {
    await addJobs(waiting, IN_FLIGHT_CAP, new Date(Date.now() - DAY_MS), 'processing');
    await addJobs(waiting, MANY, new Date(Date.now() - DAY_MS));
    const later = await tenant();
    await addJobs(later, MANY, new Date(Date.now() + DAY_MS));
    const due = await tenant();
    await addJobs(due, 1, new Date());

    const { read, result } = await rowsReadBy(claim);
    expect(String(result?.tenant_id)).toBe(due);
    expect(read).toBeLessThan(MANY);

    // One place becomes free: the workspace that was at its limit goes on.
    expect(await claim()).toBeNull();
    await sql`
      UPDATE background_jobs SET status = 'completed'
      WHERE id = (SELECT min(id) FROM background_jobs WHERE tenant_id = ${waiting}::bigint AND status = 'processing')
    `.execute(db);
    expect(String((await claim())?.tenant_id)).toBe(waiting);
    expect(await claim()).toBeNull();
  });

  it('passes over jobs that another process holds, in their own group and in the next', async () => {
    const other = await tenant();
    const early = new Date(Date.now() - DAY_MS);
    await addJobs(waiting, 3, early);
    await addJobs(other, 1, new Date());
    const ids: { id: string }[] = await db
      .selectFrom('background_jobs')
      .select('id')
      .where('tenant_id', '=', waiting)
      .orderBy('id')
      .execute();
    const [first, second, third] = ids.map((row) => String(row.id));

    const holder = await db.startTransaction().execute();
    try {
      const hold = (id: string | undefined) =>
        holder.selectFrom('background_jobs').select('id').where('id', '=', id).forUpdate().execute();
      await hold(first);
      expect(String((await claim())?.id)).toBe(second);
      await hold(third);
      expect(String((await claim())?.tenant_id)).toBe(other);
      expect(await claim()).toBeNull();
    } finally {
      await holder.rollback().execute();
    }
    expect(String((await claim())?.id)).toBe(first);
  });
});
