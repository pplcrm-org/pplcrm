import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BaseRepository } from '../base.repo';
import { logger } from '../../logger';
import { BackgroundJobWorker } from './worker';

/**
 * N-6 against the real driver and the real test database: the server terminates the worker's
 * LISTEN connection (pg_terminate_backend on that connection's own backend pid). The process must
 * keep running, the worker must open a new connection, and a NOTIFY sent afterwards must reach it.
 *
 * The worker is never start()ed, so it claims nothing from the shared queue: only its listener
 * set-up runs, and wakeUp() (which would start a drain) is replaced by a spy.
 *
 * Timers are real, so this test takes as long as the worker's reconnect delay (about 5 seconds).
 */

interface ListenerInternals {
  isRunning: boolean;
  pgClient: { processID: number | null } | null;
  setupListener(): Promise<void>;
  wakeUp(): void;
}

const LISTENING_MESSAGE = 'Listening for background_jobs notifications';
/** Three times the worker's 5-second reconnect delay, and under the suite's 30-second test timeout. */
const WAIT = { timeout: 15_000, interval: 25 };

describe('BackgroundJobWorker listener connection against a real database (N-6)', () => {
  const db = BaseRepository.dbInstance;
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown): void => {
    uncaught.push(err);
  };
  let worker: BackgroundJobWorker | undefined;

  afterEach(async () => {
    process.off('uncaughtException', onUncaught);
    await worker?.stop();
    worker = undefined;
    vi.restoreAllMocks();
  });

  it('survives its LISTEN connection being terminated, reconnects, and hears NOTIFY again', async () => {
    process.on('uncaughtException', onUncaught);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const infoLog = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const listeningCount = (): number => infoLog.mock.calls.filter((call) => call[0] === LISTENING_MESSAGE).length;

    worker = new BackgroundJobWorker();
    const w = worker as unknown as ListenerInternals;
    const wakeUp = vi.spyOn(w, 'wakeUp').mockImplementation(() => undefined);
    w.isRunning = true; // as start() sets it, without starting the poll loop
    await w.setupListener();
    expect(listeningCount()).toBe(1);
    const firstPid = w.pgClient?.processID;
    expect(typeof firstPid).toBe('number');

    const { rows } = await sql<{
      terminated: boolean;
    }>`select pg_terminate_backend(${firstPid}::int) as terminated`.execute(db);
    expect(rows[0]?.terminated).toBe(true);

    // The process notices the loss (a real socket event): either the worker drops the dead
    // connection, or, with no 'error' listener, Node raises an uncaught exception. The assertions
    // compare booleans and counts, never the client object, whose printed form is very large.
    await vi.waitFor(() => expect(w.pgClient === null || uncaught.length > 0).toBe(true), WAIT);
    expect(uncaught).toEqual([]);

    // After its reconnect delay the worker opens a new connection and issues LISTEN on it.
    await vi.waitFor(() => {
      expect(listeningCount()).toBeGreaterThanOrEqual(2);
      expect(w.pgClient !== null).toBe(true);
    }, WAIT);

    expect(w.pgClient?.processID).not.toBe(firstPid);
    expect(uncaught).toEqual([]);

    // LISTEN is in force on the new connection: a notification sent now reaches the worker.
    wakeUp.mockClear();
    await sql`select pg_notify('background_jobs_channel', '')`.execute(db);
    await vi.waitFor(() => expect(wakeUp).toHaveBeenCalled(), WAIT);
  });
});
