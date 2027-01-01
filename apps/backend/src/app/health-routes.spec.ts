import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { healthRoutes } from './health-routes';
import { env } from '../env';
import { BaseRepository } from './lib/base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from './lib/test-utils/exclusive-db-lock';

// The specs that run the watchdog write the same row in `ops_heartbeats`, and hold this lock while they do.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

/**
 * The two answers that the uptime monitor and the deployment act on. An "ok" given while the database or the
 * job worker is down means that nobody is told.
 */
const db = BaseRepository.dbInstance;
const MINUTE = 60_000;

describe('health checks', () => {
  let app: FastifyInstance;
  let saved: Date | undefined;

  beforeAll(async () => {
    app = Fastify();
    await app.register(healthRoutes);
    const row = await db
      .selectFrom('ops_heartbeats')
      .select('beat_at')
      .where('name', '=', 'ops_watchdog')
      .executeTakeFirst();
    saved = row?.beat_at;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await setHeartbeat(saved);
    await app.close();
  });

  async function setHeartbeat(beat_at: Date | undefined): Promise<void> {
    await db.deleteFrom('ops_heartbeats').where('name', '=', 'ops_watchdog').execute();
    if (beat_at) await db.insertInto('ops_heartbeats').values({ name: 'ops_watchdog', beat_at }).execute();
  }

  const status = async (url: string): Promise<number> => (await app.inject({ method: 'GET', url })).statusCode;

  it.each([
    ['a heartbeat 15 minutes old', 15, 200],
    ['a heartbeat 25 minutes old', 25, 503],
    ['no heartbeat at all', null, 503],
  ])('answers for the job worker: %s', async (_what, age, expected) => {
    await setHeartbeat(age === null ? undefined : new Date(Date.now() - age * MINUTE));
    expect(await status('/healthz/worker')).toBe(expected);
  });

  it('reports a database that cannot be reached, and again when it is back', async () => {
    const now = vi.spyOn(Date, 'now');
    const start = Date.now();
    const later = (minutes: number) => now.mockReturnValue(start + minutes * MINUTE);

    expect(await status('/healthz')).toBe(200);

    later(1);
    const broken = vi.spyOn(Pool.prototype, 'query').mockRejectedValue(new Error('connection refused') as never);
    expect(await status('/healthz')).toBe(503);
    broken.mockRestore();

    later(2);
    expect(await status('/healthz')).toBe(200);
    now.mockRestore();
  });

  /** Moves past the time for which a result is reused. */
  const afterCache = () => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * MINUTE);

  it('stays in service while slow queries hold every connection of the app, and says that jobs cannot run', async () => {
    await setHeartbeat(new Date());
    expect(await status('/healthz/worker')).toBe(200);
    // This file's own lock (above) holds one more.
    const holders = Array.from({ length: env.dbPoolMax - 1 }, () => db.startTransaction().execute());
    const held = await Promise.all(holders);
    try {
      const now = afterCache();
      expect(await status('/healthz')).toBe(200);
      now.mockRestore();
      expect(await status('/healthz/worker')).toBe(503);
    } finally {
      await Promise.all(held.map((trx) => trx.rollback().execute()));
    }
  });

  it('opens its connection again after the database closed it', async () => {
    const now = vi.spyOn(Date, 'now');
    const start = Date.now();
    now.mockReturnValue(start + 20 * MINUTE);
    expect(await status('/healthz')).toBe(200);

    const { rows } = await sql<{ closed: boolean }>`
      SELECT pg_terminate_backend(pid) AS closed FROM pg_stat_activity
      WHERE application_name = 'pplcrm-health' AND datname = current_database()`.execute(db);
    expect(rows.length).toBeGreaterThan(0);

    let minute = 20;
    await vi.waitFor(async () => {
      minute++;
      now.mockReturnValue(start + minute * MINUTE);
      expect(await status('/healthz')).toBe(200);
    });
    now.mockRestore();
  });
});
