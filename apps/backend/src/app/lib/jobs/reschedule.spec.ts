import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../base.repo';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { scheduleNextRun, seedCronJob } from './reschedule';

/**
 * A cron type can also be queued for a single workspace with the same payload type
 * (`recompute_address_fingerprints` is queued per tenant when its households change). Such a job
 * does not schedule a next run, so it must not count as "the chain's next run is already queued",
 * or the nightly chain skips itself and stops.
 */

// Inserts and deletes pending rows of a cron type, which the claimer specs could otherwise pick up.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const TYPE = 'recompute_address_fingerprints';
const HOUR_MS = 60 * 60 * 1000;

describe('cron chain scheduling ignores single-workspace jobs of the same type', () => {
  const tenantId = String(Math.floor(Math.random() * 100_000_000) + 10_000_000);

  const deleteRowsOfType = async (): Promise<void> => {
    await db
      .deleteFrom('background_jobs')
      .where(sql`payload->>'type'`, '=', TYPE)
      .where((eb) => eb.or([eb('tenant_id', 'is', null), eb('tenant_id', '=', tenantId)]))
      .execute();
  };

  const chainRowCount = async (): Promise<number> => {
    const rows = await db
      .selectFrom('background_jobs')
      .select('id')
      .where(sql`payload->>'type'`, '=', TYPE)
      .where('status', 'in', ['pending', 'processing'])
      .where('tenant_id', 'is', null)
      .execute();
    return rows.length;
  };

  /** The job households-related code queues for one workspace; run_at is in the future so no claimer takes it. */
  const insertWorkspaceJob = async (status: 'pending' | 'processing'): Promise<void> => {
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status,
        payload: JSON.stringify({ type: TYPE, tenant_id: tenantId }),
        run_at: new Date(Date.now() + HOUR_MS),
        max_attempts: 3,
      })
      .execute();
  };

  beforeEach(async () => {
    await db
      .insertInto('tenants')
      .values({
        id: tenantId,
        name: 'Reschedule Spec Tenant',
        subscription_plan: 'free',
        subscription_quantity: 1,
        subscription_interval: 'month',
      })
      .execute();
    await deleteRowsOfType();
  });

  afterEach(async () => {
    await deleteRowsOfType();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('scheduleNextRun queues the next chain run while a single-workspace job is pending', async () => {
    await insertWorkspaceJob('pending');

    await scheduleNextRun(db, TYPE, HOUR_MS);

    expect(await chainRowCount()).toBe(1);
  });

  it('seedCronJob seeds the chain while a single-workspace job is pending or running', async () => {
    await insertWorkspaceJob('pending');
    await insertWorkspaceJob('processing');

    await seedCronJob(db, TYPE);

    expect(await chainRowCount()).toBe(1);
  });

  it('still does not stack a second chain run', async () => {
    await scheduleNextRun(db, TYPE, HOUR_MS);
    await scheduleNextRun(db, TYPE, HOUR_MS);
    await seedCronJob(db, TYPE);

    expect(await chainRowCount()).toBe(1);
  });
});
