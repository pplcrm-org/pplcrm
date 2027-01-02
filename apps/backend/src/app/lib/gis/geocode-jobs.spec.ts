import * as Sentry from '@sentry/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { BaseRepository } from '../base.repo';
import { JobPostponedError } from '../jobs/job-errors';
import { handleGeocodeHousehold } from '../../jobs/handlers/maintenance.handlers';
import { BackgroundJobWorker } from '../jobs/worker';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../test-utils/exclusive-db-lock';
import { geocodeDayStart, nextGeocodeDayStart, nextGeocodeMonthStart } from './geocode-limits';
import { geocodeProviderStatus } from './geocode-provider-state';
import { enqueueGeocodeJobs, moveGeocodeJobsToLaterDays, queueSkippedHouseholds } from './geocode-queue';

/**
 * Address lookup jobs from claim to result, with the real worker and database. A made-up key switches
 * the paid path on and `fetch` is replaced, so nothing here contacts Google.
 */
vi.mock('@sentry/node', async (importOriginal) => ({
  ...(await importOriginal<typeof Sentry>()),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

// These jobs go through the real claimer, and the code under test moves every waiting lookup.
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

/** Above everything production enqueues, so the claimer takes this file's rows first. */
const SPEC_CLAIM_PRIORITY = 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const db = (BaseRepository as any)._db;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

interface WorkerInternals {
  processNextJob(): Promise<boolean>;
  recoverStaleJobs(): Promise<void>;
}
const worker = new BackgroundJobWorker() as unknown as WorkerInternals;

const reply = (body: unknown, status = 200): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const FOUND = {
  status: 'OK',
  results: [
    { formatted_address: 'Somewhere', geometry: { location: { lat: 45.4, lng: -75.7 }, location_type: 'ROOFTOP' } },
  ],
};

describe('address lookup jobs', () => {
  const google = vi.fn<(url: string) => Promise<Response>>();
  const saved = {
    key: env.googleMapsApiKey,
    workspace: env.geocodeDailyBudget,
    all: env.geocodeDailyBudgetAllWorkspaces,
  };
  let tenants: string[];

  async function addTenant(values: Record<string, unknown> = {}): Promise<string> {
    const id = rand();
    await db
      .insertInto('tenants')
      .values({ id, name: 'Lookup Jobs', subscription_plan: 'movement', campaign_addon_status: 'active', ...values })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: id,
        email: `lookup-${id}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
    tenants.push(id);
    return id;
  }

  /** Households with different addresses, each with one waiting job. Returns their ids, oldest job first. */
  async function addWaiting(tenantId: string, count: number, opened = false): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = rand();
      await db
        .insertInto('households')
        .values({
          id,
          tenant_id: tenantId,
          street_num: String(100 + i),
          street1: 'Main St',
          city: 'Ottawa',
          geocoding_status: 'pending',
          createdby_id: tenantId,
          updatedby_id: tenantId,
        })
        .execute();
      await db
        .insertInto('background_jobs')
        .values({
          tenant_id: tenantId,
          status: 'pending',
          payload: JSON.stringify({ type: 'geocode_household', household_id: id, tenant_id: tenantId, opened }),
          run_at: new Date(),
          priority: SPEC_CLAIM_PRIORITY,
          max_attempts: 3,
        })
        .execute();
      ids.push(id);
    }
    return ids;
  }

  const jobsOf = (tenantId: string): Promise<any[]> =>
    db.selectFrom('background_jobs').selectAll().where('tenant_id', '=', tenantId).orderBy('id').execute();

  const statusesOf = async (tenantId: string): Promise<string[]> => {
    const rows = await db
      .selectFrom('households')
      .select('geocoding_status')
      .where('tenant_id', '=', tenantId)
      .execute();
    return rows.map((r: { geocoding_status: string }) => r.geocoding_status);
  };

  const run = (tenantId: string, householdId: string): Promise<void> =>
    handleGeocodeHousehold({ type: 'geocode_household', household_id: householdId, tenant_id: tenantId }, db);

  const forgetGoogleState = async (): Promise<void> => {
    // Only the days these jobs use: geocode-limits.spec.ts counts on days from 2090 on, at the same time.
    await db
      .deleteFrom('rate_limits')
      .where('key', 'like', 'geocode:day:%')
      .where('window_start', '<=', nextGeocodeDayStart(new Date()))
      .execute();
    await db.deleteFrom('ops_heartbeats').where('name', '=', 'google_geocoding').execute();
  };

  beforeEach(async () => {
    tenants = [];
    vi.clearAllMocks();
    google.mockReset().mockImplementation(() => reply(FOUND));
    vi.stubGlobal('fetch', google);
    vi.stubEnv('NODE_ENV', 'development');
    env.googleMapsApiKey = 'not-a-real-key';
    await forgetGoogleState();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    env.googleMapsApiKey = saved.key;
    env.geocodeDailyBudget = saved.workspace;
    env.geocodeDailyBudgetAllWorkspaces = saved.all;
    await forgetGoogleState();
    for (const id of tenants) {
      await db.deleteFrom('background_jobs').where('tenant_id', '=', id).execute();
      await db.deleteFrom('geocode_cache').where('tenant_id', '=', id).execute();
      await db.deleteFrom('households').where('tenant_id', '=', id).execute();
      await db.deleteFrom('authusers').where('tenant_id', '=', id).execute();
      await db.deleteFrom('tenants').where('id', '=', id).execute();
    }
  });

  it('makes no request over the workspace limit and lets the rest wait for the next day', async () => {
    env.geocodeDailyBudget = 2;
    const tenantId = await addTenant();
    await addWaiting(tenantId, 4);

    // The third job is refused; that moves the fourth along with it.
    for (let i = 0; i < 3; i++) expect(await worker.processNextJob()).toBe(true);

    expect(google).toHaveBeenCalledTimes(2);
    expect((await statusesOf(tenantId)).sort()).toEqual(['pending', 'pending', 'success', 'success']);
    const nextDay = nextGeocodeDayStart(new Date()).getTime();
    const waiting = (await jobsOf(tenantId)).filter((job) => job.status === 'pending');
    expect(waiting).toHaveLength(2);
    for (const job of waiting) {
      expect(job.attempts).toBe(0);
      expect(new Date(job.run_at).getTime()).toBeGreaterThanOrEqual(nextDay);
      expect(new Date(job.run_at).getTime()).toBeLessThan(nextDay + DAY_MS);
    }
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('counts requests, not jobs: an address already looked up takes nothing from the limit', async () => {
    const tenantId = await addTenant();
    const [first] = await addWaiting(tenantId, 1);
    const [sameAddress] = await addWaiting(tenantId, 1);

    await run(tenantId, first ?? '');
    env.geocodeDailyBudget = 1;
    await run(tenantId, sameAddress ?? '');

    expect(google).toHaveBeenCalledTimes(1);
    expect(await statusesOf(tenantId)).toEqual(['success', 'success']);
  });

  it('gives every workspace its turn when the limit for all workspaces is used up', async () => {
    const big = await addTenant();
    const bigHouseholds = await addWaiting(big, 6);
    const small = await addTenant();
    await addWaiting(small, 1);
    env.geocodeDailyBudget = 3;
    const nextDay = nextGeocodeDayStart(new Date());
    await db
      .insertInto('rate_limits')
      .values({
        key: 'geocode:day:all',
        window_start: geocodeDayStart(new Date()),
        count: env.geocodeDailyBudgetAllWorkspaces,
      })
      .execute();

    await expect(run(big, bigHouseholds[0] ?? '')).rejects.toBeInstanceOf(JobPostponedError);

    expect(google).not.toHaveBeenCalled();
    const bigTimes = (await jobsOf(big)).map((job) => new Date(job.run_at).getTime());
    const smallTime = new Date((await jobsOf(small))[0].run_at).getTime();
    expect(smallTime).toBeGreaterThanOrEqual(nextDay.getTime());
    // The small workspace's only job is the newest of all, and still runs before the big one's second.
    expect(smallTime).toBeLessThan(bigTimes[1] ?? 0);
    // The big workspace gets its own limit per day: three on the next day, three on the day after.
    expect(bigTimes.map((time) => Math.floor((time - nextDay.getTime()) / DAY_MS))).toEqual([0, 0, 0, 1, 1, 1]);
  });

  it('looks up "Not geocoded" addresses once the workspace has the add-on, and queues each one once', async () => {
    const tenantId = await addTenant({ subscription_plan: 'grassroots', campaign_addon_status: null });
    const other = await addTenant({ subscription_plan: 'grassroots', campaign_addon_status: null });
    for (const id of [tenantId, other]) {
      await addWaiting(id, 2);
      await db.deleteFrom('background_jobs').where('tenant_id', '=', id).execute();
      await db.updateTable('households').set({ geocoding_status: 'skipped' }).where('tenant_id', '=', id).execute();
    }

    expect(await queueSkippedHouseholds(db, tenantId)).toBe(0);
    expect(await statusesOf(tenantId)).toEqual(['skipped', 'skipped']);

    // Movement alone looks up what somebody opens, so the change of plan starts nothing.
    await db.updateTable('tenants').set({ subscription_plan: 'movement' }).where('id', '=', tenantId).execute();
    expect(await queueSkippedHouseholds(db, tenantId)).toBe(0);
    expect(await statusesOf(tenantId)).toEqual(['skipped', 'skipped']);

    await db.updateTable('tenants').set({ campaign_addon_status: 'active' }).where('id', '=', tenantId).execute();
    expect(await queueSkippedHouseholds(db, tenantId)).toBe(2);
    expect(await queueSkippedHouseholds(db, tenantId)).toBe(0);
    expect(await jobsOf(tenantId)).toHaveLength(2);
    expect(await statusesOf(other)).toEqual(['skipped', 'skipped']);

    await db
      .updateTable('background_jobs')
      .set({ priority: SPEC_CLAIM_PRIORITY })
      .where('tenant_id', '=', tenantId)
      .execute();
    for (let i = 0; i < 2; i++) expect(await worker.processNextJob()).toBe(true);
    expect(await statusesOf(tenantId)).toEqual(['success', 'success']);
  });

  it('waits for the next month after the lookups of Movement, and goes on at once with the add-on', async () => {
    const tenantId = await addTenant({ subscription_plan: 'movement', campaign_addon_status: null });
    await addWaiting(tenantId, 3, true);
    const now = new Date();
    const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
    await db
      .updateTable('tenants')
      .set({ address_lookup_month: thisMonth, address_lookup_count: 499 })
      .where('id', '=', tenantId)
      .execute();

    for (let i = 0; i < 2; i++) expect(await worker.processNextJob()).toBe(true);
    expect(google).toHaveBeenCalledTimes(1);
    const waitingTimes = async (): Promise<number[]> =>
      (await jobsOf(tenantId)).filter((job) => job.status === 'pending').map((job) => new Date(job.run_at).getTime());
    const nextMonth = nextGeocodeMonthStart(now).getTime();
    expect((await waitingTimes()).map((time) => time >= nextMonth)).toEqual([true, true]);

    // Any other billing change leaves them where they are.
    await queueSkippedHouseholds(db, tenantId);
    expect((await waitingTimes()).map((time) => time >= nextMonth)).toEqual([true, true]);

    await db.updateTable('tenants').set({ campaign_addon_status: 'active' }).where('id', '=', tenantId).execute();
    await queueSkippedHouseholds(db, tenantId);
    for (let i = 0; i < 2; i++) expect(await worker.processNextJob()).toBe(true);
    expect(google).toHaveBeenCalledTimes(3);
    expect(await statusesOf(tenantId)).toEqual(['success', 'success', 'success']);
  });

  it('fills later days within the limit for all workspaces', async () => {
    const tenantId = await addTenant();
    await addWaiting(tenantId, 6);
    const nextDay = nextGeocodeDayStart(new Date());

    await moveGeocodeJobsToLaterDays(db, tenantId, 'all_workspaces', nextDay, { workspace: 100, allWorkspaces: 2 });

    const perDay = new Map<number, number>();
    for (const job of await jobsOf(tenantId)) {
      const day = Math.floor((new Date(job.run_at).getTime() - nextDay.getTime()) / DAY_MS);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    expect(perDay.size).toBeGreaterThanOrEqual(3);
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(2);
  });

  it("leaves other workspaces' lookups for today alone when one workspace is over its limit", async () => {
    const over = await addTenant();
    await addWaiting(over, 2);
    const other = await addTenant();
    await addWaiting(other, 1);

    await moveGeocodeJobsToLaterDays(db, over, 'workspace', nextGeocodeDayStart(new Date()));

    const now = Date.now();
    expect((await jobsOf(over)).every((job) => new Date(job.run_at).getTime() > now)).toBe(true);
    expect(new Date((await jobsOf(other))[0].run_at).getTime()).toBeLessThanOrEqual(now);
  });

  it('queues new addresses for the next day once the limit is used up', async () => {
    env.geocodeDailyBudget = 1;
    const tenantId = await addTenant();
    const [located, added] = await addWaiting(tenantId, 2);
    await run(tenantId, located ?? '');
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();

    await enqueueGeocodeJobs(db, tenantId, [added ?? '']);

    const [job] = await jobsOf(tenantId);
    expect(new Date(job.run_at)).toEqual(nextGeocodeDayStart(new Date()));
  });

  it('skips the lookup when the workspace has moved to a plan without geocoding', async () => {
    const tenantId = await addTenant({ subscription_plan: 'grassroots', campaign_addon_status: null });
    const [id] = await addWaiting(tenantId, 1);

    await run(tenantId, id ?? '');

    expect(google).not.toHaveBeenCalled();
    expect(await statusesOf(tenantId)).toEqual(['skipped']);
  });

  it('drops a lookup nobody asked for on Movement without the add-on, and makes the one somebody did', async () => {
    const tenantId = await addTenant({ subscription_plan: 'movement', campaign_addon_status: null });
    await addWaiting(tenantId, 1);
    await addWaiting(tenantId, 1, true);

    for (let i = 0; i < 2; i++) expect(await worker.processNextJob()).toBe(true);

    expect(google).toHaveBeenCalledTimes(1);
    expect((await statusesOf(tenantId)).sort()).toEqual(['skipped', 'success']);
  });

  it.each(['suspended_at', 'paused_at', 'deletion_scheduled_at'])('waits while %s is set', async (column) => {
    const tenantId = await addTenant({ [column]: new Date() });
    await addWaiting(tenantId, 2);
    const before = Date.now();

    expect(await worker.processNextJob()).toBe(true);

    expect(google).not.toHaveBeenCalled();
    expect(await statusesOf(tenantId)).toEqual(['pending', 'pending']);
    for (const job of await jobsOf(tenantId)) {
      expect(job.status).toBe('pending');
      expect(job.attempts).toBe(0);
      expect(new Date(job.run_at).getTime()).toBeGreaterThanOrEqual(before + DAY_MS);
    }
  });

  it('stops after one refused request, fails no household and reports it once', async () => {
    google.mockImplementation(() => reply({ status: 'REQUEST_DENIED', results: [], error_message: 'bad key' }));
    const tenantId = await addTenant();
    const ids = await addWaiting(tenantId, 3);
    const before = Date.now();

    expect(await worker.processNextJob()).toBe(true);
    for (const id of ids) await expect(run(tenantId, id)).rejects.toBeInstanceOf(JobPostponedError);

    expect(google).toHaveBeenCalledTimes(1);
    expect(await statusesOf(tenantId)).toEqual(['pending', 'pending', 'pending']);
    for (const job of await jobsOf(tenantId)) {
      expect(job.status).toBe('pending');
      expect(job.attempts).toBe(0);
      expect(new Date(job.run_at).getTime()).toBeGreaterThanOrEqual(before + 60 * MINUTE_MS);
    }
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it.each([
    ['a rate limit', () => reply({ status: 'OVER_QUERY_LIMIT', results: [] })],
    ['HTTP 429', () => reply({}, 429)],
    ['a server error', () => Promise.resolve(new Response('<html>', { status: 503 }))],
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
  ])('retries %s for hours, then marks the household failed', async (_label, failure) => {
    google.mockImplementation(failure);
    const tenantId = await addTenant();
    await addWaiting(tenantId, 1);

    const delaysInMinutes: number[] = [];
    for (let attempt = 1; attempt <= 5; attempt++) {
      const before = Date.now();
      expect(await worker.processNextJob()).toBe(true);
      const [job] = await jobsOf(tenantId);
      if (attempt === 5) {
        expect(job.status).toBe('failed');
        break;
      }
      expect(job.status).toBe('pending');
      expect(await statusesOf(tenantId)).toEqual(['pending']);
      delaysInMinutes.push(Math.round((new Date(job.run_at).getTime() - before) / MINUTE_MS));
      await db.updateTable('background_jobs').set({ run_at: new Date() }).where('id', '=', job.id).execute();
    }

    expect(delaysInMinutes).toEqual([5, 30, 120, 360]);
    expect(google).toHaveBeenCalledTimes(5);
    expect(await statusesOf(tenantId)).toEqual(['failed']);
    // Every request was counted, retries included.
    const counted = await db
      .selectFrom('rate_limits')
      .select('count')
      .where('key', '=', `geocode:day:tenant:${tenantId}`)
      .executeTakeFirst();
    expect(counted.count).toBe(5);
    // Five failures in a row: one report, and requests stop.
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect((await geocodeProviderStatus()).pausedUntil).not.toBeNull();
  });

  it('forgets earlier failures once Google answers', async () => {
    google.mockImplementationOnce(() => reply({}, 503));
    const tenantId = await addTenant();
    const [id] = await addWaiting(tenantId, 1);

    await expect(run(tenantId, id ?? '')).rejects.toThrow();
    expect((await geocodeProviderStatus()).hasProblem).toBe(true);
    await run(tenantId, id ?? '');

    expect((await geocodeProviderStatus()).hasProblem).toBe(false);
    expect(await statusesOf(tenantId)).toEqual(['success']);
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });

  it('marks the household failed when the worker died on the last attempt', async () => {
    const tenantId = await addTenant();
    await addWaiting(tenantId, 1);
    await db
      .updateTable('background_jobs')
      .set({ status: 'processing', attempts: 3, locked_at: new Date(Date.now() - 60 * MINUTE_MS), locked_by: 'gone' })
      .where('tenant_id', '=', tenantId)
      .execute();

    await worker.recoverStaleJobs();

    expect((await jobsOf(tenantId))[0].status).toBe('failed');
    expect(await statusesOf(tenantId)).toEqual(['failed']);
  });
});
