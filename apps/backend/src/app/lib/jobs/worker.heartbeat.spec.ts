import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../jobs/job-handlers', () => ({ executeJob: vi.fn() }));

import { executeJob } from '../../jobs/runtime';
import { BillingWebhookService } from '../../modules/billing/services/billing-webhook.service';
import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { WebhookEventWorker } from '../../jobs/webhook-worker';
import { BackgroundJobWorker } from './worker';

/**
 * Work that has been locked for half an hour is taken for abandoned and handed out again. A large send,
 * import or sync takes longer than that, so its worker renews the lock while it runs. Without the renewal
 * a second worker does the same work next to the first one: mail goes out twice.
 */
// The job worker claims from, and sweeps, the whole queue.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const HEARTBEAT_MS = 5 * 60 * 1000;
const PAST_THE_STALE_LIMIT_MS = 40 * 60 * 1000;
// Above any priority production code uses, so that the worker takes this file's row.
const SPEC_CLAIM_PRIORITY = 1000;

interface WorkerCase {
  name: string;
  table: 'background_jobs' | 'webhook_events';
  add: () => Promise<string>;
  /** Makes the work take until `finish` is resolved. */
  busyUntil: (finish: Promise<void>) => void;
  timesRun: () => number;
  start: (id: string) => Promise<boolean>;
  recover: () => Promise<void>;
  done: string;
}

const jobWorker = new BackgroundJobWorker() as unknown as {
  processNextJob(): Promise<boolean>;
  recoverStaleJobs(): Promise<void>;
};
const webhookWorker = new WebhookEventWorker() as unknown as {
  processNextEvent(id: string): Promise<boolean>;
  recoverStaleEvents(): Promise<void>;
};

const CASES: WorkerCase[] = [
  {
    name: 'a background job',
    table: 'background_jobs',
    add: async () => {
      const row = await db
        .insertInto('background_jobs')
        .values({
          tenant_id: null,
          queue: 'default',
          status: 'pending',
          payload: JSON.stringify({ type: 'send-sms', to: '1', body: 'x' }),
          run_at: new Date(),
          priority: SPEC_CLAIM_PRIORITY,
          max_attempts: 3,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    },
    busyUntil: (finish) => vi.mocked(executeJob).mockReturnValue(finish),
    timesRun: () => vi.mocked(executeJob).mock.calls.length,
    start: () => jobWorker.processNextJob(),
    recover: () => jobWorker.recoverStaleJobs(),
    done: 'completed',
  },
  {
    name: 'a Stripe event',
    table: 'webhook_events',
    add: async () => {
      const stripe_event_id = `evt_${randomUUID()}`;
      const type = 'customer.subscription.updated';
      const row = await db
        .insertInto('webhook_events')
        .values({
          tenant_id: null,
          stripe_event_id,
          type,
          payload: JSON.stringify({ id: stripe_event_id, type, created: 1_700_000_000, data: { object: {} } }),
          status: 'pending',
          run_at: new Date(),
          max_attempts: 3,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return String(row.id);
    },
    busyUntil: (finish) =>
      vi.spyOn(BillingWebhookService.prototype, 'processWebhookEvent').mockReturnValue(finish as Promise<never>),
    timesRun: () => vi.mocked(BillingWebhookService.prototype.processWebhookEvent).mock.calls.length,
    start: (id) => webhookWorker.processNextEvent(id),
    recover: () => webhookWorker.recoverStaleEvents(),
    done: 'processed',
  },
];

describe.each(CASES)('$name that runs for longer than half an hour', (work) => {
  let id: string;

  const read = () =>
    db.selectFrom(work.table).select(['status', 'locked_at']).where('id', '=', id).executeTakeFirstOrThrow();

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    id = await work.add();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.mocked(executeJob).mockReset();
    await db.deleteFrom(work.table).where('id', '=', id).execute();
  });

  it('keeps its lock, so it is not started a second time', async () => {
    let finish = (): void => undefined;
    work.busyUntil(new Promise((resolve) => (finish = resolve)));
    const running = work.start(id);
    await vi.waitFor(() => expect(work.timesRun()).toBe(1));

    // As if the work had been going on for 40 minutes since the lock was taken.
    await db
      .updateTable(work.table)
      .set({ locked_at: new Date(Date.now() - PAST_THE_STALE_LIMIT_MS) })
      .where('id', '=', id)
      .execute();
    const renewedAfter = Date.now();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    await vi.waitFor(async () => {
      const { locked_at } = await read();
      expect(locked_at?.getTime()).toBeGreaterThanOrEqual(renewedAfter);
    });

    await work.recover();
    expect((await read()).status).toBe('processing');

    finish();
    expect(await running).toBe(true);
    expect((await read()).status).toBe(work.done);
    expect(work.timesRun()).toBe(1);
  });
});
