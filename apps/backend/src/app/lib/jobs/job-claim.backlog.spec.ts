import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { BaseRepository } from '../base.repo';
import { enqueueGeocodeJobs, queueSkippedHouseholds } from '../gis/geocode-queue';
import { runAcrossTenants } from '../tenant-context';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { claimNextPendingJob } from './job-claim';
import { scheduleNextRun, seedCronJob } from './reschedule';

/**
 * P3:JOBS-2. The address lookups of two imports held every free slot of the worker, so the recurring
 * jobs and the mail of other workspaces waited until thousands of lookups were done.
 *
 * Jobs are queued here by the functions the app uses, because the order comes from what they write.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const BUSY = [rand(), rand()];
const QUIET = rand();
const TENANTS = [...BUSY, QUIET];

const RECURRING = 'ops_watchdog';
const OTHER_WORKSPACE = 'send-newsletter';
const WORKER_SLOTS = 4;
const IN_FLIGHT_CAP = 3;
/** Slots that are busy when the other jobs arrive have to finish first. */
const SOON = 2 * WORKER_SLOTS;

const typeOf = (payload: unknown): string => {
  if (typeof payload !== 'object' || payload === null || !('type' in payload)) return '';
  return String(payload.type);
};

const dropRecurring = () =>
  db
    .deleteFrom('background_jobs')
    .where('tenant_id', 'is', null)
    .where(sql<boolean>`payload->>'type' = ${RECURRING}`)
    .execute();

beforeAll(async () => {
  await db
    .insertInto('tenants')
    .values(TENANTS.map((id) => ({ id, name: 'Claim order' })))
    .execute();
});

afterEach(async () => {
  await db.deleteFrom('background_jobs').where('tenant_id', 'in', TENANTS).execute();
  await db.deleteFrom('households').where('tenant_id', 'in', TENANTS).execute();
  await db.deleteFrom('authusers').where('tenant_id', 'in', TENANTS).execute();
  await dropRecurring();
});

afterAll(async () => {
  await db.deleteFrom('tenants').where('id', 'in', TENANTS).execute();
});

const householdIds = (count: number): string[] => Array.from({ length: count }, (_, i) => String(i + 1));

const addNewsletterJob = () =>
  db
    .insertInto('background_jobs')
    .values({
      tenant_id: QUIET,
      queue: 'default',
      status: 'pending',
      payload: JSON.stringify({ type: OTHER_WORKSPACE }),
      run_at: new Date(Date.now() - 1000),
    })
    .execute();

/**
 * Four slots, always refilled, the job that started first ending first. Returns how many jobs had
 * ended when each type first started. Other spec files queue jobs in the same database meanwhile, and
 * those are claimed here too, so only the jobs of these workspaces count.
 */
async function drainUntilStarted(types: string[]): Promise<Record<string, number>> {
  const running: { id: string; counts: boolean }[] = [];
  const startedAfter: Record<string, number> = {};
  let finished = 0;
  while (types.some((type) => startedAfter[type] === undefined)) {
    while (running.length < WORKER_SLOTS) {
      const job = await runAcrossTenants(() => claimNextPendingJob(db, 'w', IN_FLIGHT_CAP));
      if (!job) break;
      startedAfter[typeOf(job.payload)] ??= finished;
      running.push({ id: String(job.id), counts: TENANTS.includes(String(job.tenant_id)) });
    }
    const done = running.shift();
    if (done === undefined) throw new Error('queue ran dry');
    await db.updateTable('background_jobs').set({ status: 'completed' }).where('id', '=', done.id).execute();
    if (done.counts) finished++;
  }
  return startedAfter;
}

describe('jobs queued behind the address lookups of two busy workspaces', () => {
  it.each([[50], [200]])('start soon, with %i lookups per workspace', async (lookups) => {
    for (const tenantId of BUSY) await enqueueGeocodeJobs(db, tenantId, householdIds(lookups));
    await dropRecurring();
    await scheduleNextRun(db, RECURRING, 0);
    await addNewsletterJob();

    const startedAfter = await drainUntilStarted([RECURRING, OTHER_WORKSPACE]);

    expect(startedAfter[RECURRING]).toBeLessThanOrEqual(SOON);
    expect(startedAfter[OTHER_WORKSPACE]).toBeLessThanOrEqual(SOON);
  });

  it('control: the lookups run too', async () => {
    for (const tenantId of BUSY) await enqueueGeocodeJobs(db, tenantId, householdIds(5));
    await addNewsletterJob();
    const startedAfter = await drainUntilStarted(['geocode_household']);
    expect(startedAfter['geocode_household']).toBeLessThanOrEqual(SOON);
  });
});

describe('a recurring job queued behind other jobs of two busy workspaces', () => {
  it('starts as soon as a slot is free, from its first run on', async () => {
    for (const tenantId of BUSY) {
      await sql`
        INSERT INTO background_jobs (tenant_id, queue, status, payload, run_at)
        SELECT ${tenantId}::bigint, 'default', 'pending', '{"type":"trigger_workflow_event"}'::jsonb, now() - interval '1 second'
        FROM generate_series(1, 50)
      `.execute(db);
    }
    await dropRecurring();
    await seedCronJob(db, RECURRING);

    const startedAfter = await drainUntilStarted([RECURRING]);

    expect(startedAfter[RECURRING]).toBeLessThanOrEqual(WORKER_SLOTS);
  });
});

describe('address lookups queued after a plan change', () => {
  it('give way to other jobs too', async () => {
    const tenantId = QUIET;
    const user = rand();
    await db.updateTable('tenants').set({ subscription_plan: 'movement' }).where('id', '=', tenantId).execute();
    await db
      .insertInto('authusers')
      .values({
        id: user,
        tenant_id: tenantId,
        email: `owner-${user}@example.com`,
        password: 'x',
        first_name: 'Olive',
        role: 'owner',
        createdby_id: user,
        updatedby_id: user,
      })
      .execute();
    await db
      .insertInto('households')
      .values({ tenant_id: tenantId, geocoding_status: 'skipped', createdby_id: user, updatedby_id: user })
      .execute();
    await queueSkippedHouseholds(db, tenantId);
    await addNewsletterJob();

    // Other spec files queue jobs in the same database meanwhile, and those can be claimed first.
    let first = await runAcrossTenants(() => claimNextPendingJob(db, 'w', IN_FLIGHT_CAP));
    while (first && String(first.tenant_id) !== tenantId) {
      first = await runAcrossTenants(() => claimNextPendingJob(db, 'w', IN_FLIGHT_CAP));
    }

    expect(typeOf(first?.payload)).toBe(OTHER_WORKSPACE);
  });
});
