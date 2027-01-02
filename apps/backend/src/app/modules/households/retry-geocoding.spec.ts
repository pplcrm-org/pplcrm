import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IAuthKeyPayload } from '@common';

import { env } from '../../../env';
import { fingerprintGeocodeRequest } from '../../lib/address-normalize';
import { BaseRepository } from '../../lib/base.repo';
import { lookupGeocodeCache, rememberGeocode } from '../../lib/gis/geocode-cache';
import { geocodeDayStart, nextGeocodeDayStart } from '../../lib/gis/geocode-limits';
import { DB_TEST_LOCKS, useExclusiveDbLock } from '../../lib/test-utils/exclusive-db-lock';
import { TurfsRepo } from '../canvassing/repositories/turfs.repo';
import { DeliveryRequestsRepo } from '../deliveries/repositories/delivery-requests.repo';
import { hashToken } from '../../lib/token-hash';
import { HouseholdsController } from './controller';
import { HouseholdsRouter } from './trpc.router';

/**
 * "Try again" on a failed address lookup. A made-up key switches the paid rules on; nothing here
 * runs a job, so nothing contacts Google.
 */
useExclusiveDbLock(DB_TEST_LOCKS.BACKGROUND_JOB_QUEUE);

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);
const ADDRESS = { street_num: '12', street1: 'Main St', city: 'Ottawa' };

describe('households.retryGeocoding and lookUpOpened', () => {
  const controller = new HouseholdsController();
  const saved = { key: env.googleMapsApiKey, workspace: env.geocodeDailyBudget };
  let tenants: string[];

  async function addTenant(plan = 'movement', addon = plan === 'movement'): Promise<IAuthKeyPayload> {
    const id = rand();
    await db
      .insertInto('tenants')
      .values({
        id,
        name: 'Retry Lookup',
        subscription_plan: plan,
        campaign_addon_status: addon ? 'active' : null,
      })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id,
        tenant_id: id,
        email: `retry-${id}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        role: 'user',
        verified: true,
        createdby_id: id,
        updatedby_id: id,
      })
      .execute();
    tenants.push(id);
    return { tenant_id: id, user_id: id, session_id: 's', name: 'Test', role: 'user' } as IAuthKeyPayload;
  }

  async function addHousehold(auth: IAuthKeyPayload, values: Record<string, unknown> = {}): Promise<string> {
    const id = rand();
    await db
      .insertInto('households')
      .values({
        id,
        tenant_id: auth.tenant_id,
        ...ADDRESS,
        geocoding_status: 'failed',
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
        ...values,
      })
      .execute();
    return id;
  }

  const jobsOf = (auth: IAuthKeyPayload) =>
    db
      .selectFrom('background_jobs')
      .select(['status', 'run_at', 'payload'])
      .where('tenant_id', '=', auth.tenant_id)
      .execute();

  async function statusOf(auth: IAuthKeyPayload, id: string): Promise<string | null | undefined> {
    const row = await db
      .selectFrom('households')
      .select('geocoding_status')
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.geocoding_status;
  }

  async function useUpDailyLimit(auth: IAuthKeyPayload): Promise<void> {
    env.geocodeDailyBudget = 1;
    await db
      .insertInto('rate_limits')
      .values({ key: `geocode:day:tenant:${auth.tenant_id}`, window_start: geocodeDayStart(new Date()), count: 1 })
      .execute();
  }

  beforeEach(() => {
    tenants = [];
    vi.stubEnv('NODE_ENV', 'development');
    env.googleMapsApiKey = 'not-a-real-key';
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    env.googleMapsApiKey = saved.key;
    env.geocodeDailyBudget = saved.workspace;
    for (const id of tenants) {
      await db.deleteFrom('rate_limits').where('key', '=', `geocode:day:tenant:${id}`).execute();
      await db.deleteFrom('background_jobs').where('tenant_id', '=', id).execute();
      await db.deleteFrom('geocode_cache').where('tenant_id', '=', id).execute();
      await db.deleteFrom('delivery_requests').where('tenant_id', '=', id).execute();
      await db.deleteFrom('households').where('tenant_id', '=', id).execute();
      await db.deleteFrom('campaigns').where('tenant_id', '=', id).execute();
      await db.deleteFrom('sessions').where('tenant_id', '=', id).execute();
      await db.deleteFrom('authusers').where('tenant_id', '=', id).execute();
      await db.deleteFrom('tenants').where('id', '=', id).execute();
    }
  });

  it('queues one lookup, shows it as waiting and forgets the remembered failure', async () => {
    const auth = await addTenant();
    const id = await addHousehold(auth);
    const fp = fingerprintGeocodeRequest(ADDRESS) ?? '';
    await rememberGeocode(db, auth.tenant_id, fp, null);

    const result = await controller.retryGeocoding(id, auth);

    expect(result).toEqual({ geocoding_status: 'pending', geocoding_over_limit: false });
    expect(await statusOf(auth, id)).toBe('pending');
    expect(await lookupGeocodeCache(db, auth.tenant_id, fp)).toBeNull();
    const jobs = await jobsOf(auth);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toMatchObject({ type: 'geocode_household', household_id: id });
  });

  it('queues one job when pressed twice at the same moment', async () => {
    const auth = await addTenant();
    const id = await addHousehold(auth);

    await Promise.all([controller.retryGeocoding(id, auth), controller.retryGeocoding(id, auth)]);
    await controller.retryGeocoding(id, auth);

    expect(await jobsOf(auth)).toHaveLength(1);
  });

  it('adds no second job when one is already waiting', async () => {
    const auth = await addTenant();
    const id = await addHousehold(auth);
    await controller.retryGeocoding(id, auth);
    await db
      .updateTable('households')
      .set({ geocoding_status: 'failed' })
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', id)
      .execute();

    await controller.retryGeocoding(id, auth);

    expect(await jobsOf(auth)).toHaveLength(1);
    expect(await statusOf(auth, id)).toBe('pending');
  });

  it('says that the daily limit is used up, and still tries the free address files at once', async () => {
    const auth = await addTenant();
    const id = await addHousehold(auth);
    await useUpDailyLimit(auth);

    const result = await controller.retryGeocoding(id, auth);

    expect(result).toEqual({ geocoding_status: 'pending', geocoding_over_limit: true });
    const [job] = await jobsOf(auth);
    expect(new Date(job?.run_at ?? 0).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('queues nothing on a plan without address lookups', async () => {
    const auth = await addTenant('grassroots');
    const id = await addHousehold(auth);

    expect(await controller.retryGeocoding(id, auth)).toEqual({
      geocoding_status: 'skipped',
      geocoding_over_limit: false,
    });
    expect(await jobsOf(auth)).toHaveLength(0);
  });

  it('refuses an incomplete address and leaves it marked as failed', async () => {
    const auth = await addTenant();
    const id = await addHousehold(auth, { street1: null });

    await expect(controller.retryGeocoding(id, auth)).rejects.toThrow('This address is incomplete');
    expect(await statusOf(auth, id)).toBe('failed');
    expect(await jobsOf(auth)).toHaveLength(0);
  });

  it('does not reach a household of another workspace', async () => {
    const owner = await addTenant();
    const id = await addHousehold(owner);
    const other = await addTenant();

    await expect(controller.retryGeocoding(id, other)).rejects.toThrow(
      'We couldn’t find that household. It may have been deleted or merged.',
    );
    expect(await statusOf(owner, id)).toBe('failed');
    expect(await jobsOf(owner)).toHaveLength(0);
  });

  it('lets an Editor try again and refuses a Viewer', async () => {
    const auth = await addTenant();
    const id = await addHousehold(auth);
    const token = `retry-${rand()}`;
    await db
      .insertInto('sessions')
      .values({
        id: rand(),
        session_id: hashToken(token),
        user_id: auth.user_id,
        tenant_id: auth.tenant_id,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      })
      .execute();
    const setRole = (role: string) =>
      db
        .updateTable('authusers')
        .set({ role })
        .where('tenant_id', '=', auth.tenant_id)
        .where('id', '=', auth.user_id)
        .execute();
    const caller = HouseholdsRouter.createCaller({ auth: { ...auth, session_id: token } } as never);

    await setRole('viewer');
    await expect(caller.retryGeocoding(id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller.lookUpOpened(id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await jobsOf(auth)).toHaveLength(0);

    await setRole('user');
    await expect(caller.retryGeocoding(id)).resolves.toMatchObject({ geocoding_status: 'pending' });
    expect(await jobsOf(auth)).toHaveLength(1);
  });

  it('looks an opened household up once on Movement without the add-on, also when two people open it', async () => {
    const auth = await addTenant('movement', false);
    const id = await addHousehold(auth, { geocoding_status: 'skipped' });

    const answers = await Promise.all([controller.lookUpOpened(id, auth), controller.lookUpOpened(id, auth)]);

    expect(answers).toEqual(Array(2).fill({ geocoding_status: 'pending', geocoding_over_limit: false }));
    const jobs = await jobsOf(auth);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toMatchObject({ type: 'geocode_household', household_id: id, opened: true });
  });

  it('takes over a lookup that was queued before the add-on ended', async () => {
    const auth = await addTenant('movement', false);
    const id = await addHousehold(auth, { geocoding_status: 'pending' });
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: auth.tenant_id,
        payload: JSON.stringify({ type: 'geocode_household', household_id: id, tenant_id: auth.tenant_id }),
        run_at: new Date(Date.now() + 86_400_000),
      })
      .execute();

    await controller.lookUpOpened(id, auth);

    const jobs = await jobsOf(auth);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.payload).toMatchObject({ opened: true });
    expect(new Date(jobs[0]?.run_at ?? 0).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('says so when the lookups are used up', async () => {
    const auth = await addTenant('movement', false);
    const id = await addHousehold(auth, { geocoding_status: 'skipped' });
    await useUpDailyLimit(auth);

    expect(await controller.lookUpOpened(id, auth)).toEqual({
      geocoding_status: 'pending',
      geocoding_over_limit: true,
    });
  });

  it.each([
    ['grassroots', false, 'skipped'],
    ['movement', true, 'skipped'],
    ['movement', false, 'success'],
    ['movement', false, 'failed'],
  ])('opening a household on %s (add-on %s) with status %s queues nothing', async (plan, addon, status) => {
    const auth = await addTenant(plan, addon);
    const id = await addHousehold(auth, { geocoding_status: status });

    expect(await controller.lookUpOpened(id, auth)).toEqual({ geocoding_status: status, geocoding_over_limit: false });
    expect(await jobsOf(auth)).toHaveLength(0);
  });

  it('looks for the door of an approximate household once: not again while it waits, or when Google has none', async () => {
    const auth = await addTenant('movement', false);
    const id = await addHousehold(auth, { geocoding_status: 'success', type: 'approximate', lat: 45, lng: -75 });
    const approximateAgain = () =>
      db
        .updateTable('households')
        .set({ geocoding_status: 'success' })
        .where('tenant_id', '=', auth.tenant_id)
        .where('id', '=', id)
        .execute();

    expect(await controller.lookUpOpened(id, auth)).toMatchObject({ geocoding_status: 'pending' });
    await approximateAgain();
    expect(await controller.lookUpOpened(id, auth)).toMatchObject({ geocoding_status: 'success' });
    expect(await jobsOf(auth)).toHaveLength(1);

    await db.deleteFrom('background_jobs').where('tenant_id', '=', auth.tenant_id).execute();
    await rememberGeocode(db, auth.tenant_id, fingerprintGeocodeRequest(ADDRESS) ?? '', null);
    expect(await controller.lookUpOpened(id, auth)).toMatchObject({ geocoding_status: 'success' });
    expect(await jobsOf(auth)).toHaveLength(0);
  });

  it('keeps an approximate household out of turfs and delivery routes', async () => {
    const auth = await addTenant();
    const exact = await addHousehold(auth, { geocoding_status: 'success', type: 'ROOFTOP', lat: 45, lng: -75 });
    const unnamed = await addHousehold(auth, { geocoding_status: 'success', type: null, lat: 45, lng: -75 });
    const near = await addHousehold(auth, { geocoding_status: 'success', type: 'approximate', lat: 45, lng: -75 });
    const ids = [exact, unnamed, near];
    const campaign_id = rand();
    const who = { tenant_id: auth.tenant_id, createdby_id: auth.user_id, updatedby_id: auth.user_id };
    await db
      .insertInto('campaigns')
      .values({ id: campaign_id, admin_id: auth.user_id, name: 'C', ...who })
      .execute();
    await db
      .insertInto('delivery_requests')
      .values(ids.map((household_id) => ({ campaign_id, household_id, status: 'approved' as const, ...who })))
      .execute();

    const turfs = new TurfsRepo();
    expect((await turfs.getLocatedHouseholdIds(auth.tenant_id)).sort()).toEqual([exact, unnamed].sort());
    const doors = await turfs.getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: ids,
      boundary_set_id: null,
    });
    expect(doors.filter((door) => door.lat === null).map((door) => door.household_id)).toEqual([near]);
    const requests = new DeliveryRequestsRepo();
    expect(await requests.getReadyCount(auth.tenant_id)).toBe(2);
    expect(await requests.getIneligibleBuckets(auth.tenant_id)).toMatchObject({ geocode_failed: 1 });
  });

  it('looks up a failed address again on Movement without the add-on', async () => {
    const auth = await addTenant('movement', false);
    const id = await addHousehold(auth);

    await controller.retryGeocoding(id, auth);

    expect((await jobsOf(auth))[0]?.payload).toMatchObject({ household_id: id, opened: true });
  });

  it('does not look up an opened household of another workspace', async () => {
    const owner = await addTenant('movement', false);
    const id = await addHousehold(owner, { geocoding_status: 'skipped' });
    const other = await addTenant('movement', false);

    await expect(controller.lookUpOpened(id, other)).rejects.toThrow('We couldn’t find that household.');
    expect(await statusOf(owner, id)).toBe('skipped');
    expect(await jobsOf(owner)).toHaveLength(0);
  });

  it('tells the deliveries list which addresses wait for the daily limit', async () => {
    const auth = await addTenant();
    const campaign_id = rand();
    const who = { tenant_id: auth.tenant_id, createdby_id: auth.user_id, updatedby_id: auth.user_id };
    await db
      .insertInto('campaigns')
      .values({ id: campaign_id, admin_id: auth.user_id, name: 'C', ...who })
      .execute();
    for (const geocoding_status of ['pending', 'failed']) {
      const household_id = await addHousehold(auth, { geocoding_status });
      await db
        .insertInto('delivery_requests')
        .values({ campaign_id, household_id, status: 'new', source: 'manual', ...who })
        .execute();
    }
    const repo = new DeliveryRequestsRepo();
    const overLimit = async (): Promise<Record<string, boolean>> => {
      const { rows } = await repo.getAllWithCounts({ tenant_id: auth.tenant_id });
      return Object.fromEntries(rows.map((r) => [r.geocoding_status, r.geocoding_over_limit]));
    };

    expect(await overLimit()).toEqual({ pending: false, failed: false });
    await useUpDailyLimit(auth);
    expect(await overLimit()).toEqual({ pending: true, failed: false });
  });
});
