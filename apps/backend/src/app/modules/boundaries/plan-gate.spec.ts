import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PUBLISHED_BOUNDARY_ENTRIES } from '../../../../../../libs/common/src/lib/boundaries/catalog';
import type { BoundaryGeometryType } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { env } from '../../../env';
import { handleMatchBoundaries } from '../../jobs/handlers/boundaries.handlers';
import { BaseRepository } from '../../lib/base.repo';
import { matchHouseholdBoundaries } from '../../lib/gis/boundary-match';
import { hashToken } from '../../lib/token-hash';
import { startCampaignAddon } from '../billing/campaign-addon';
import { BillingController } from '../billing/controller';
import { HouseholdRepo } from '../households/repositories/households.repo';
import { HouseholdsService } from '../households/services/households.service';
import { BoundariesRouter } from './trpc.router';

/**
 * Boundary maps come with the Movement plan and with the Campaign add-on (GATED_FEATURES.boundaryMaps).
 * Without them a workspace keeps the maps and the answers it has, and nothing new is matched.
 */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100_000_000) + 10_000_000);
type Context = Parameters<typeof BoundariesRouter.createCaller>[0];
const HOUR_MS = 60 * 60 * 1000;

/** The refusal names both ways to get maps. */
const REFUSED = {
  code: 'FORBIDDEN',
  message: expect.stringMatching(/^Boundary maps need the Movement plan or the Campaign add-on\./),
};
const WITHOUT_MAPS = [
  ['Free', { subscription_plan: 'free' }],
  ['Grassroots', { subscription_plan: 'grassroots' }],
  ['Free with an add-on that was not ended yet', { subscription_plan: 'free', campaign_addon_status: 'active' }],
] as const;
const WITH_MAPS = [
  ['Movement', { subscription_plan: 'movement' }],
  ['Grassroots with the Campaign add-on', { subscription_plan: 'grassroots', campaign_addon_status: 'active' }],
  ['Enterprise', { subscription_plan: 'enterprise' }],
  ['Free with its demo data', { subscription_plan: 'free', demo_mode_at: new Date() }],
] as const;

/** A square of one degree whose lower left corner is the given point. */
const square = (lng: number, lat: number): BoundaryGeometryType => ({
  type: 'Polygon',
  coordinates: [
    [
      [lng, lat],
      [lng + 1, lat],
      [lng + 1, lat + 1],
      [lng, lat + 1],
      [lng, lat],
    ],
  ],
});
const IN_WARD_1 = { lat: 45.5, lng: -75.5 };
const IN_WARD_2 = { lat: 45.5, lng: -73.5 };

describe('boundary maps and the plan of the workspace', () => {
  let tenantId: string;
  let ownerId: string;
  let caller: ReturnType<typeof BoundariesRouter.createCaller>;

  const setPlan = (row: {
    subscription_plan: string;
    campaign_addon_status?: string | null;
    demo_mode_at?: Date | null;
  }) =>
    db
      .updateTable('tenants')
      .set({ campaign_addon_status: null, demo_mode_at: null, ...row })
      .where('id', '=', tenantId)
      .execute();
  const addMap = () =>
    caller.createDrawn({ label: 'Wards', jurisdiction: 'ca_municipal', region: 'ON', role: 'seat_area' });
  const mapNames = async (): Promise<string[]> => (await caller.list()).map((set) => set.label).sort();

  /** A map with two wards and a home in each, already matched. */
  async function twoWards() {
    await setPlan({ subscription_plan: 'movement' });
    const setId = String((await addMap()).id);
    const ward1 = await caller.addFeature({ set_id: setId, name: 'Ward 1', geometry: square(-76, 45) });
    const ward2 = await caller.addFeature({ set_id: setId, name: 'Ward 2', geometry: square(-74, 45) });
    const homes = [await addHome(IN_WARD_1), await addHome(IN_WARD_2)] as const;
    await runMatchJobs();
    expect(await Promise.all(homes.map(areasOf))).toEqual([['Ward 1'], ['Ward 2']]);
    return { setId, ward1: ward1.id, ward2: ward2.id, homes };
  }

  const addHome = async (at: { lat: number; lng: number }): Promise<string> => {
    const row = await db
      .insertInto('households')
      .values({
        tenant_id: tenantId,
        street_num: rand(),
        street1: 'Elm St',
        city: 'Ottawa',
        ...at,
        geocoding_status: 'success',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  };
  const areasOf = async (householdId: string): Promise<string[]> =>
    (
      await db
        .selectFrom('household_districts')
        .select('name')
        .where('tenant_id', '=', tenantId)
        .where('household_id', '=', householdId)
        .execute()
    ).map((row) => row.name);

  const matchJobs = () =>
    db
      .selectFrom('background_jobs')
      .select(['id', 'payload'])
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'pending')
      .execute();
  /** Does what the waiting match jobs ask for. Returns how many there were. */
  async function runMatchJobs(): Promise<number> {
    const jobs = await matchJobs();
    await db.deleteFrom('background_jobs').where('tenant_id', '=', tenantId).execute();
    for (const { payload } of jobs) {
      await handleMatchBoundaries(payload as Parameters<typeof handleMatchBoundaries>[0], db);
    }
    return jobs.length;
  }

  beforeEach(async () => {
    tenantId = rand();
    ownerId = rand();
    const token = `maps-plan-${rand()}`;
    await db.insertInto('tenants').values({ id: tenantId, name: 'Maps plan', subscription_plan: 'free' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: ownerId,
        tenant_id: tenantId,
        email: `maps-plan-${ownerId}@example.com`,
        password: 'password',
        first_name: 'Olive',
        last_name: 'Owner',
        verified: true,
        role: 'owner',
        createdby_id: ownerId,
        updatedby_id: ownerId,
      })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        session_id: hashToken(token),
        user_id: ownerId,
        tenant_id: tenantId,
        ip_address: '127.0.0.1',
        status: 'active',
        expires_at: new Date(Date.now() + HOUR_MS),
      })
      .execute();
    caller = BoundariesRouter.createCaller({
      auth: { tenant_id: tenantId, user_id: ownerId, session_id: token },
      res: { status: () => undefined },
    } as unknown as Context);
  });

  afterEach(async () => {
    for (const table of [
      'background_jobs',
      'household_districts',
      'boundary_features',
      'boundary_sets',
      'households',
      'settings',
      'user_activity',
      'sessions',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('changing maps', () => {
    it.each(WITHOUT_MAPS)('is refused on %s, and changes nothing', async (_label, plan) => {
      const { setId, ward1 } = await twoWards();
      await setPlan(plan);

      await expect(addMap()).rejects.toMatchObject(REFUSED);
      await expect(
        caller.addPublished({ catalog_slug: PUBLISHED_BOUNDARY_ENTRIES[0]?.slug ?? '' }),
      ).rejects.toMatchObject(REFUSED);
      await expect(
        caller.upload({
          label: 'Precincts',
          jurisdiction: 'ca_municipal',
          role: 'subdivision',
          file_id: '1',
          name_property: 'NAME',
        }),
      ).rejects.toMatchObject(REFUSED);
      await expect(
        caller.addFeature({ set_id: setId, name: 'Ward 3', geometry: square(-72, 45) }),
      ).rejects.toMatchObject(REFUSED);
      await expect(caller.updateFeature({ id: ward1, data: { name: 'Renamed' } })).rejects.toMatchObject(REFUSED);
      await expect(caller.rematch({ setId })).rejects.toMatchObject(REFUSED);

      expect(await mapNames()).toEqual(['Wards']);
      expect((await caller.features({ setId })).features.map((area) => area.name).sort()).toEqual(['Ward 1', 'Ward 2']);
      expect(await matchJobs()).toEqual([]);
    });

    it.each(WITH_MAPS)('is possible on %s', async (_label, plan) => {
      await setPlan(plan);
      const setId = String((await addMap()).id);
      const ward = await caller.addFeature({ set_id: setId, name: 'Ward 1', geometry: square(-76, 45) });
      expect((await caller.updateFeature({ id: ward.id, data: { name: 'Ward A' } })).name).toBe('Ward A');
      expect(await caller.rematch({ setId })).toEqual({ queued: true });
      // Refused for what they ask for, and not for the plan.
      await expect(caller.addPublished({ catalog_slug: 'no-such-map' })).rejects.not.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(
        caller.upload({
          label: 'Precincts',
          jurisdiction: 'ca_municipal',
          role: 'subdivision',
          file_id: '1',
          name_property: 'NAME',
        }),
      ).rejects.not.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('leaves looking, checking and deleting open after a downgrade', async () => {
      const { setId } = await twoWards();
      await setPlan({ subscription_plan: 'grassroots' });
      expect(await mapNames()).toEqual(['Wards']);
      expect((await caller.features({ setId })).features).toHaveLength(2);
      expect(await caller.validate({ setId })).toMatchObject({ examined: 2, unmatched: 0 });
      expect(await caller.deleteSet({ setId })).toBe(true);
      expect(await mapNames()).toEqual([]);
    });

    it('takes a deleted area away from its own homes only, although nothing is matched any more', async () => {
      const { setId, ward1, homes } = await twoWards();
      await setPlan({ subscription_plan: 'free' });
      expect(await caller.deleteFeature({ id: ward1 })).toBe(true);
      await runMatchJobs();
      expect(await Promise.all(homes.map(areasOf))).toEqual([[], ['Ward 2']]);
      expect((await caller.features({ setId })).features.map((area) => area.name)).toEqual(['Ward 2']);
    });

    it('keeps the answers of a deleted area while another area has the same name', async () => {
      const { setId, ward1, homes } = await twoWards();
      await caller.addFeature({ set_id: setId, name: 'Ward 1', geometry: square(-76, 47) });
      await setPlan({ subscription_plan: 'free' });
      await caller.deleteFeature({ id: ward1 });
      expect(await areasOf(homes[0])).toEqual(['Ward 1']);
    });
  });

  describe('matching addresses', () => {
    it.each(WITHOUT_MAPS)('does nothing on %s, without an error, and keeps the answers there are', async (_l, plan) => {
      const { setId, homes } = await twoWards();
      const fresh = await addHome(IN_WARD_1);
      await setPlan(plan);

      expect(await matchHouseholdBoundaries(db, tenantId, fresh, IN_WARD_1.lat, IN_WARD_1.lng)).toEqual([]);
      for (const set_id of [null, setId]) {
        await handleMatchBoundaries(
          { type: 'match_boundaries', tenant_id: tenantId, set_id, scope: 'all', cursor: null },
          db,
        );
      }
      const [added] = await new HouseholdRepo().addMany({
        rows: [
          {
            tenant_id: tenantId,
            street1: 'Oak St',
            city: 'Ottawa',
            ...IN_WARD_1,
            createdby_id: ownerId,
            updatedby_id: ownerId,
          },
        ],
      });

      expect(await areasOf(fresh)).toEqual([]);
      expect(await areasOf(String(added?.id))).toEqual([]);
      expect(await Promise.all(homes.map(areasOf))).toEqual([['Ward 1'], ['Ward 2']]);
    });

    it.each(WITH_MAPS)('works on %s', async (_label, plan) => {
      await twoWards();
      const fresh = await addHome(IN_WARD_1);
      await setPlan(plan);
      await matchHouseholdBoundaries(db, tenantId, fresh, IN_WARD_1.lat, IN_WARD_1.lng);
      expect(await areasOf(fresh)).toEqual(['Ward 1']);
    });

    it('drops the area of the old position when a home moves, and leaves the other home alone', async () => {
      const { homes } = await twoWards();
      await setPlan({ subscription_plan: 'grassroots' });
      await new HouseholdsService().update({
        tenant_id: tenantId,
        id: homes[0],
        row: { street1: 'Oak St', ...IN_WARD_2 },
      });
      expect(await Promise.all(homes.map(areasOf))).toEqual([[], ['Ward 2']]);
    });
  });

  describe('after a purchase', () => {
    const mockAllowed = env.allowMockPayments;
    const allowMock = (value: boolean): void => {
      (env as { allowMockPayments: boolean }).allowMockPayments = value;
    };
    beforeEach(() => allowMock(true));
    afterEach(() => allowMock(mockAllowed));

    const buy = {
      'the Movement plan': () => new BillingController().activateMockPlan({ tenant_id: tenantId }, 'movement', 1),
      'the Campaign add-on': () => startCampaignAddon(tenantId),
    };

    it.each(Object.entries(buy))('of %s, matches what was skipped before', async (_label, purchase) => {
      const { homes } = await twoWards();
      await setPlan({ subscription_plan: 'grassroots' });
      await db
        .updateTable('tenants')
        .set({ subscription_status: 'active', stripe_subscription_id: `sub_${rand()}` })
        .where('id', '=', tenantId)
        .execute();
      const skipped = await addHome(IN_WARD_2);
      await matchHouseholdBoundaries(db, tenantId, skipped, IN_WARD_2.lat, IN_WARD_2.lng);
      expect(await areasOf(skipped)).toEqual([]);

      await purchase();

      expect(await runMatchJobs()).toBe(1);
      expect(await areasOf(skipped)).toEqual(['Ward 2']);
      expect(await Promise.all(homes.map(areasOf))).toEqual([['Ward 1'], ['Ward 2']]);
    });

    it('queues nothing for a plan without maps, and nothing for a workspace that has no map', async () => {
      await twoWards();
      const billing = new BillingController();
      await billing.activateMockPlan({ tenant_id: tenantId }, 'grassroots', 1);
      expect(await matchJobs()).toEqual([]);
      await db.deleteFrom('boundary_sets').where('tenant_id', '=', tenantId).execute();
      await billing.activateMockPlan({ tenant_id: tenantId }, 'movement', 1);
      expect(await matchJobs()).toEqual([]);
    });
  });
});
