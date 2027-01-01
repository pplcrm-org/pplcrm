import type * as PgModule from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../logger';
import { DB_KEEPALIVE_INITIAL_DELAY_MS } from '../db-pool-errors';
import { WebhookEventWorker } from '../../jobs/webhook-worker';
import { BackgroundJobWorker } from './worker';

/**
 * N-6: each worker holds one dedicated LISTEN connection (a `pg` Client outside the pool). When
 * that connection is lost the worker must (1) not stop the process, which needs an 'error'
 * listener on the client, and (2) open a new connection and issue LISTEN again, or it stays
 * running but no longer hears NOTIFY and falls back to its 30-second poll only.
 *
 * Both behaviours already existed when N-6 was written; this file pins them for both workers.
 * `pg`'s Client is replaced by an in-memory EventEmitter, so nothing here touches the database:
 * the workers are never start()ed, only their listener set-up is driven.
 */

interface FakeListenerClient {
  config: unknown;
  connect: ReturnType<typeof vi.fn>;
  emit(event: string, ...args: unknown[]): boolean;
  end: ReturnType<typeof vi.fn>;
  listenerCount(event: string): number;
  query: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  clients: [] as FakeListenerClient[],
  // How many of the next connect() calls reject, standing in for a database that is still down.
  connectFailures: 0,
}));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  const { EventEmitter } = await import('node:events');
  class FakeClient extends EventEmitter {
    public connect = vi.fn((): Promise<void> => {
      if (mocks.connectFailures > 0) {
        mocks.connectFailures--;
        return Promise.reject(new Error('connect ECONNREFUSED'));
      }
      return Promise.resolve();
    });
    public end = vi.fn((): Promise<void> => Promise.resolve());
    public query = vi.fn((): Promise<{ rows: never[] }> => Promise.resolve({ rows: [] }));

    constructor(public readonly config: unknown) {
      super();
      mocks.clients.push(this);
    }
  }
  // The pool in base.repo.ts keeps the real Pool; it is constructed but never asked to connect.
  return { ...actual, Client: FakeClient };
});

/** The fixed delay both workers wait before they try to open the listener connection again. */
const RECONNECT_DELAY_MS = 5_000;

interface ListenerInternals {
  isRunning: boolean;
  pgClient: unknown;
  reconnectTimer: NodeJS.Timeout | null;
  setupListener(): Promise<void>;
  stop(): Promise<void>;
}

const cases = [
  {
    name: 'BackgroundJobWorker',
    channel: 'background_jobs_channel',
    create: (): ListenerInternals => new BackgroundJobWorker() as unknown as ListenerInternals,
  },
  {
    name: 'WebhookEventWorker',
    channel: 'webhook_events_channel',
    create: (): ListenerInternals => new WebhookEventWorker() as unknown as ListenerInternals,
  },
];

describe.each(cases)('$name listener connection (N-6)', ({ channel, create }) => {
  let worker: ListenerInternals;

  const client = (index: number): FakeListenerClient => {
    const found = mocks.clients[index];
    if (!found) throw new Error(`listener connection #${index} was never opened`);
    return found;
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    mocks.clients.length = 0;
    mocks.connectFailures = 0;
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);

    worker = create();
    worker.isRunning = true; // as start() sets it, without starting the poll loop
    await worker.setupListener();
  });

  afterEach(async () => {
    await worker.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('opens one connection, listens for errors on it, and issues LISTEN on its channel', () => {
    expect(mocks.clients).toHaveLength(1);
    expect(client(0).query).toHaveBeenCalledWith(`LISTEN ${channel}`);
    // Without an 'error' listener, Node turns the event into an uncaught exception.
    expect(client(0).listenerCount('error')).toBeGreaterThan(0);
  });

  it('opens the connection with TCP keep-alive on, so a silently dropped connection is detected', () => {
    expect(client(0).config).toMatchObject({
      keepAlive: true,
      keepAliveInitialDelayMillis: DB_KEEPALIVE_INITIAL_DELAY_MS,
    });
  });

  it.each(['error', 'end'])(
    "'%s' on the connection does not throw, and LISTEN is issued on a new one",
    async (event) => {
      const args = event === 'error' ? [new Error('terminating connection due to administrator command')] : [];

      expect(() => client(0).emit(event, ...args)).not.toThrow();

      // The broken connection is closed and dropped straight away.
      expect(client(0).end).toHaveBeenCalled();
      expect(worker.pgClient).toBeNull();

      // No new connection before the delay has passed.
      await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS - 1);
      expect(mocks.clients).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.clients).toHaveLength(2);
      expect(client(1).connect).toHaveBeenCalledTimes(1);
      expect(client(1).query).toHaveBeenCalledWith(`LISTEN ${channel}`);
      expect(worker.pgClient).toBe(client(1));
    },
  );

  it("'error' followed by 'end' (what pg emits for one lost connection) opens exactly one new connection", async () => {
    client(0).emit('error', new Error('terminating connection due to administrator command'));
    client(0).emit('error', new Error('Connection terminated unexpectedly'));
    client(0).emit('end');

    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);

    expect(mocks.clients).toHaveLength(2);
    expect(client(1).query).toHaveBeenCalledWith(`LISTEN ${channel}`);
  });

  it('a new connection that is lost in turn is replaced again', async () => {
    client(0).emit('end');
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(() => client(1).emit('error', new Error('read ECONNRESET'))).not.toThrow();
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);

    expect(mocks.clients).toHaveLength(3);
    expect(client(2).query).toHaveBeenCalledWith(`LISTEN ${channel}`);
  });

  it('retries a failed reconnect after the same delay until one succeeds', async () => {
    mocks.connectFailures = 2;
    client(0).emit('end');

    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(mocks.clients).toHaveLength(2); // first retry: connect rejected
    expect(client(1).query).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(mocks.clients).toHaveLength(3); // second retry: connect rejected
    expect(client(2).query).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(mocks.clients).toHaveLength(4); // third retry connects
    expect(client(3).query).toHaveBeenCalledWith(`LISTEN ${channel}`);
    expect(worker.pgClient).toBe(client(3));

    // A connection that is up is left alone: no further attempts.
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS * 4);
    expect(mocks.clients).toHaveLength(4);
  });

  it('stop() ends the retries: the pending timer is cleared and no connection is opened afterwards', async () => {
    mocks.connectFailures = Number.POSITIVE_INFINITY;
    client(0).emit('end');
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    const attemptsBeforeStop = mocks.clients.length;
    expect(attemptsBeforeStop).toBe(3);
    expect(worker.reconnectTimer).not.toBeNull();

    await worker.stop();

    expect(worker.reconnectTimer).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS * 10);
    expect(mocks.clients).toHaveLength(attemptsBeforeStop);
  });

  it('an event that arrives after stop() does not throw and does not reconnect', async () => {
    await worker.stop();
    expect(client(0).end).toHaveBeenCalled();

    expect(() => client(0).emit('error', new Error('Connection terminated'))).not.toThrow();
    expect(() => client(0).emit('end')).not.toThrow();

    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS * 10);
    expect(mocks.clients).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
