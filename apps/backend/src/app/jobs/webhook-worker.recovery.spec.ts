import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BillingWebhookService } from '../modules/billing/services/billing-webhook.service';
import { BaseRepository } from '../lib/base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../lib/test-utils/exclusive-db-lock';
import { STRIPE_EVENT_MAX_ATTEMPTS } from '../lib/jobs/webhook-retry-policy';
import { WebhookEventWorker } from './webhook-worker';

/**
 * A Stripe event whose worker process stopped halfway. Stripe was already told that the event arrived and
 * does not send it again, so an event left 'processing' is a payment or a cancellation that never happens.
 */
// `recoverStaleEvents` takes the abandoned events of the whole table, and worker.heartbeat.spec.ts has one.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const MINUTE_MS = 60 * 1000;

interface WorkerInternals {
  processNextEvent(eventId: string): Promise<boolean>;
  recoverStaleEvents(): Promise<void>;
}

describe('a Stripe event left in progress', () => {
  let worker: WorkerInternals;
  let handled: ReturnType<typeof vi.spyOn>;
  const eventIds: string[] = [];

  const addEvent = async (attempts: number, lockedMinutesAgo: number): Promise<string> => {
    const type = 'customer.subscription.updated';
    const stripeEventId = `evt_${randomUUID()}`;
    const lockedAt = new Date(Date.now() - lockedMinutesAgo * MINUTE_MS);
    const row = await db
      .insertInto('webhook_events')
      .values({
        tenant_id: null,
        stripe_event_id: stripeEventId,
        type,
        payload: JSON.stringify({ id: stripeEventId, type, created: 1_700_000_000, data: { object: {} } }),
        status: 'processing',
        attempts,
        max_attempts: STRIPE_EVENT_MAX_ATTEMPTS,
        run_at: lockedAt,
        locked_at: lockedAt,
        locked_by: 'stopped-worker',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    eventIds.push(String(row.id));
    return String(row.id);
  };

  const readEvent = (id: string) =>
    db
      .selectFrom('webhook_events')
      .select(['status', 'attempts', 'locked_by', 'locked_at', 'run_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  beforeEach(() => {
    worker = new WebhookEventWorker() as unknown as WorkerInternals;
    // `recoverStaleEvents` starts looking for work when it finds something; a stopped worker does not.
    handled = vi.spyOn(BillingWebhookService.prototype, 'processWebhookEvent').mockResolvedValue(undefined as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.deleteFrom('webhook_events').where('id', 'in', eventIds.splice(0)).execute();
  });

  it('is processed by the next worker once its lock is half an hour old', async () => {
    const id = await addEvent(STRIPE_EVENT_MAX_ATTEMPTS - 1, 31);

    await worker.recoverStaleEvents();
    const { run_at, ...waiting } = await readEvent(id);
    expect(waiting).toEqual({
      status: 'pending',
      attempts: STRIPE_EVENT_MAX_ATTEMPTS - 1,
      locked_by: null,
      locked_at: null,
    });
    expect(run_at.getTime()).toBeLessThanOrEqual(Date.now());

    expect(await worker.processNextEvent(id)).toBe(true);
    expect(handled).toHaveBeenCalledTimes(1);
    expect((await readEvent(id)).status).toBe('processed');
  });

  it('is given up when it was in progress on its last attempt, so that it cannot stop every worker', async () => {
    const id = await addEvent(STRIPE_EVENT_MAX_ATTEMPTS, 31);

    await worker.recoverStaleEvents();

    expect(await readEvent(id)).toMatchObject({ status: 'failed', locked_by: null, locked_at: null });
    expect(await worker.processNextEvent(id)).toBe(false);
    expect(handled).not.toHaveBeenCalled();
  });

  it('is left to the worker that holds it while its lock is fresh', async () => {
    const retryLeft = await addEvent(1, 29);
    const lastAttempt = await addEvent(STRIPE_EVENT_MAX_ATTEMPTS, 29);

    await worker.recoverStaleEvents();

    for (const id of [retryLeft, lastAttempt]) {
      expect(await readEvent(id)).toMatchObject({ status: 'processing', locked_by: 'stopped-worker' });
    }
  });
});
