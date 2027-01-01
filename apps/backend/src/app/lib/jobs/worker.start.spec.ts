import type * as PgModule from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../../logger';
import { CRON_JOBS } from './cron-registry';
import { claimNextPendingJob } from './job-claim';
import { seedCronJob } from './reschedule';
import { WebhookEventWorker } from '../../jobs/webhook-worker';
import { BackgroundJobWorker } from './worker';

/**
 * What the two workers set in motion when the server starts. Both run in one process with nobody watching:
 * a loop that is not started, or that ends, is noticed only when mail or payments stop.
 *
 * The queue itself is replaced, because a started worker takes whatever row another spec file has stored.
 */
vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof PgModule>();
  const { EventEmitter } = await import('node:events');
  class FakeClient extends EventEmitter {
    public connect = (): Promise<void> => Promise.resolve();
    public end = (): Promise<void> => Promise.resolve();
    public query = (): Promise<{ rows: never[] }> => Promise.resolve({ rows: [] });
  }
  return { ...actual, Client: FakeClient };
});
vi.mock('./job-claim', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claimNextPendingJob: vi.fn(),
}));
vi.mock('./reschedule', async (importOriginal) => ({ ...(await importOriginal<object>()), seedCronJob: vi.fn() }));

const RECOVERY_INTERVAL_MS = 5 * 60 * 1000;
const IDLE_POLL_MS = 30 * 1000;

interface StartedWorker {
  start(): void;
  stop(): Promise<void>;
}

const WORKERS = [
  {
    name: 'BackgroundJobWorker',
    create: (): StartedWorker => new BackgroundJobWorker(),
    recovery: 'recoverStaleJobs',
    lookForWork: (): ReturnType<typeof vi.fn> => vi.mocked(claimNextPendingJob),
  },
  {
    name: 'WebhookEventWorker',
    create: (): StartedWorker => new WebhookEventWorker(),
    recovery: 'recoverStaleEvents',
    lookForWork: (worker: StartedWorker): ReturnType<typeof vi.fn> =>
      vi.spyOn(worker as any, 'processNextEvent').mockResolvedValue(false),
  },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(claimNextPendingJob).mockReset().mockResolvedValue(null);
  vi.mocked(seedCronJob).mockReset().mockResolvedValue(undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(WORKERS)('start() of $name', ({ create, lookForWork, recovery }) => {
  let worker: StartedWorker;
  let recover: ReturnType<typeof vi.fn>;
  let look: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    worker = create();
    recover = vi.spyOn(worker as any, recovery).mockResolvedValue(undefined);
    look = lookForWork(worker);
  });

  afterEach(async () => {
    await worker.stop();
  });

  it('looks for work at once, and keeps looking while the queue is empty', async () => {
    worker.start();
    await vi.advanceTimersByTimeAsync(1);
    const atOnce = look.mock.calls.length;
    expect(atOnce).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS + 1);
    expect(look.mock.calls.length).toBeGreaterThan(atOnce);
  });

  it('keeps looking for work after the database failed to answer', async () => {
    look.mockRejectedValueOnce(new Error('connection lost'));
    worker.start();
    await vi.advanceTimersByTimeAsync(1);
    const before = look.mock.calls.length;

    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS + 1);
    expect(look.mock.calls.length).toBeGreaterThan(before);
  });

  it('recovers abandoned work at once and every five minutes, until it is stopped', async () => {
    worker.start();
    expect(recover).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * RECOVERY_INTERVAL_MS);
    expect(recover).toHaveBeenCalledTimes(3);

    await worker.stop();
    const looked = look.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * RECOVERY_INTERVAL_MS);
    expect(recover).toHaveBeenCalledTimes(3);
    expect(look).toHaveBeenCalledTimes(looked);
  });

  it('does not start its loops twice', async () => {
    worker.start();
    worker.start();
    await vi.advanceTimersByTimeAsync(RECOVERY_INTERVAL_MS);
    expect(recover).toHaveBeenCalledTimes(2);
  });
});

describe('BackgroundJobWorker.start()', () => {
  it('queues the first run of every recurring job, also when one of them cannot be stored', async () => {
    vi.mocked(seedCronJob).mockRejectedValueOnce(new Error('lock timeout'));
    const worker = new BackgroundJobWorker();
    vi.spyOn(worker as any, 'recoverStaleJobs').mockResolvedValue(undefined);

    worker.start();
    await vi.advanceTimersByTimeAsync(1);
    await worker.stop();

    expect(
      vi
        .mocked(seedCronJob)
        .mock.calls.map(([, type]) => type)
        .sort(),
    ).toEqual(Object.keys(CRON_JOBS).sort());
  });
});
