import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import type { BoundaryGeometryType } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { boundaryBBoxOf } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { handleMatchBoundaries } from '../../jobs/handlers/boundaries.handlers';
import { BaseRepository } from '../../lib/base.repo';
import { invalidateBoundarySetCache } from '../../lib/gis/boundary-store';
import { geocodeAndMapHousehold } from '../../lib/gis/geocoding';
import { BoundariesController } from '../boundaries/controller';
import { CampaignsController } from '../campaigns/controller';
import { HouseholdsController } from './controller';
import { ensureImportedBoundarySets, seatStatusForHousehold, writeImportedAreas } from '../../lib/gis/electoral-areas';
import { HouseholdsService } from './services/households.service';

/** The answer to "is this household in the campaign's own area?" after a map, an area or an address changed. */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

function box(minLng: number, minLat: number, maxLng: number, maxLat: number): BoundaryGeometryType {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [minLng, minLat],
        [maxLng, minLat],
        [maxLng, maxLat],
        [minLng, maxLat],
        [minLng, minLat],
      ],
    ],
  };
}

describe('seat status after changes', () => {
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let auth: IAuthKeyPayload;

  async function setOffice(values: Record<string, unknown>): Promise<void> {
    await db.updateTable('campaigns').set(values).where('id', '=', campaignId).execute();
  }

  async function makeSet(values: Record<string, unknown> = {}): Promise<string> {
    const row = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: `set-${rand()}`,
        label: 'Map',
        jurisdiction: 'other',
        role: 'seat_area',
        source: 'drawn',
        feature_count: 1,
        createdby_id: userId,
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function addFeature(
    setId: string,
    name: string,
    geometry: BoundaryGeometryType,
    code?: string,
  ): Promise<string> {
    const row = await db
      .insertInto('boundary_features')
      .values({
        tenant_id: tenantId,
        set_id: setId,
        name,
        code: code ?? null,
        geometry: JSON.stringify(geometry),
        bbox: JSON.stringify(boundaryBBoxOf(geometry)),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function makeHousehold(lat: number, lng: number, street_num = '1'): Promise<string> {
    const id = rand();
    await db
      .insertInto('households')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        street_num,
        street1: 'Test St',
        city: 'Testville',
        lat,
        lng,
        geocoding_status: 'success',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    return id;
  }

  async function represent(name: string, setId: string | null): Promise<void> {
    await db
      .insertInto('campaign_areas')
      .values({ tenant_id: tenantId, campaign_id: campaignId, name, set_id: setId, createdby_id: userId })
      .execute();
  }

  const match = (set_id: string | null, scope: 'all' | 'unmatched' = 'all'): Promise<void> =>
    handleMatchBoundaries({ type: 'match_boundaries', tenant_id: tenantId, set_id, scope, cursor: null }, db);

  const statusOf = (householdId: string) => seatStatusForHousehold(db, tenantId, householdId, campaignId);

  /** The same answer as the households list gives it. */
  async function gridStatusOf(householdId: string): Promise<unknown> {
    const { rows } = await new HouseholdsController().getAllWithPeopleCount(auth, { campaignId });
    return rows.find((row) => String(row['id']) === householdId)?.['seat_status'];
  }

  async function pendingMatchJobs(): Promise<{ set_id: string | null; scope: string }[]> {
    const { rows } = await sql<{ set_id: string | null; scope: string }>`
      select payload->>'set_id' as set_id, payload->>'scope' as scope from background_jobs
      where tenant_id = ${tenantId} and status = 'pending' and payload->>'type' = 'match_boundaries'
    `.execute(db);
    return rows;
  }

  const checkedAtOf = async (householdId: string): Promise<Date | null> =>
    (
      await db
        .selectFrom('households')
        .select('boundary_checked_at')
        .where('tenant_id', '=', tenantId)
        .where('id', '=', householdId)
        .executeTakeFirstOrThrow()
    ).boundary_checked_at;

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 'sess' };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Seat status', subscription_plan: 'movement' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `seat-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('campaigns')
      .values({
        id: campaignId,
        tenant_id: tenantId,
        admin_id: userId,
        name: 'Campaign',
        kind: 'office',
        jurisdiction: 'other',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    invalidateBoundarySetCache();
    for (const table of [
      'background_jobs',
      'user_activity',
      'household_districts',
      'campaign_areas',
      'boundary_features',
      'boundary_sets',
      'households',
      'campaigns',
      'authusers',
    ] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  describe('a household whose address changed', () => {
    it('is not reported as outside the map before the new address was looked up', async () => {
      const setId = await makeSet();
      await addFeature(setId, 'Milton', box(-76, 45, -75, 46));
      await represent('Milton', setId);
      const household = await makeHousehold(45.5, -75.5);
      await match(setId);
      // Control: the old address was inside the campaign's area.
      expect(await statusOf(household)).toBe('in');

      await new HouseholdsService().update({
        tenant_id: tenantId,
        id: household,
        row: { street_num: '900', street1: 'Other Road', city: 'Elsewhere', updatedby_id: userId },
      });
      const row = await db
        .selectFrom('households')
        .select(['lat', 'lng', 'geocoding_status'])
        .where('id', '=', household)
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();
      expect(row.lat).toBeNull();
      expect(row.geocoding_status).not.toBe('success');

      expect(await statusOf(household)).toBe('unknown');
    });

    it('is not reported as outside the map when the lookup finds nothing', async () => {
      const setId = await makeSet();
      await addFeature(setId, 'Milton', box(-76, 45, -75, 46));
      await represent('Milton', setId);
      const household = await makeHousehold(10, 10);
      await match(setId);
      expect(await statusOf(household)).toBe('outside');

      // An address without a street cannot be looked up, which is stored as a failed lookup.
      await db
        .updateTable('households')
        .set({ street_num: null, street1: null, city: null })
        .where('tenant_id', '=', tenantId)
        .where('id', '=', household)
        .execute();
      await geocodeAndMapHousehold(household, tenantId, db);
      expect(await statusOf(household)).toBe('unknown');
    });

    it('is answered at once when the address comes with its position', async () => {
      const setId = await makeSet();
      await addFeature(setId, 'Milton', box(-76, 45, -75, 46));
      await represent('Milton', setId);
      const household = await makeHousehold(45.5, -75.5);
      await match(setId);

      await new HouseholdsService().update({
        tenant_id: tenantId,
        id: household,
        row: { street_num: '900', street1: 'Other Road', city: 'Elsewhere', lat: 10, lng: 10, updatedby_id: userId },
      });
      expect(await statusOf(household)).toBe('outside');
    });
  });

  describe('a map whose file could not be read, next to a map that was edited', () => {
    it('is still tested later, and does not say "outside" meanwhile', async () => {
      // A published map with no readable file, which is the campaign's own map.
      const seatSet = await makeSet({ source: 'bundled', slug: 'not-readable', feature_count: 1 });
      await represent('Milton', seatSet);
      const wards = await makeSet({ role: 'subdivision', slug: 'wards' });
      await addFeature(wards, 'Ward 1', box(-76, 45, -75, 46));
      const household = await makeHousehold(45.5, -75.5);

      // Control: a pass over the unreadable map alone leaves the household unanswered.
      await match(seatSet);
      expect(await statusOf(household)).toBe('unknown');

      // The pass that follows an edit of the OTHER map.
      await match(wards);
      expect(await statusOf(household)).toBe('unknown');
    });

    it('needs no second pass when the household was already tested against the other maps', async () => {
      const seatSet = await makeSet({ slug: 'ridings' });
      await addFeature(seatSet, 'Milton', box(-76, 45, -75, 46));
      const household = await makeHousehold(45.5, -75.5);
      await match(seatSet);
      const first = await checkedAtOf(household);
      expect(first).not.toBeNull();

      const wards = await makeSet({ role: 'subdivision', slug: 'wards' });
      await addFeature(wards, 'Ward 1', box(-76, 45, -75, 46));
      await match(wards);
      expect((await checkedAtOf(household))?.getTime()).toBeGreaterThan(first?.getTime() ?? 0);
      expect(await pendingMatchJobs()).toEqual([]);
    });

    it('queues a pass over all maps when the pass of one map leaves households untested', async () => {
      const seatSet = await makeSet({ slug: 'ridings' });
      await addFeature(seatSet, 'Milton', box(-76, 45, -75, 46));
      const wards = await makeSet({ role: 'subdivision', slug: 'wards' });
      await addFeature(wards, 'Ward 1', box(-76, 45, -75, 46));
      const household = await makeHousehold(45.5, -75.5);

      await match(wards);
      expect(await checkedAtOf(household)).toBeNull();
      expect(await pendingMatchJobs()).toEqual([{ set_id: null, scope: 'unmatched' }]);
      await match(null, 'unmatched');
      expect(await checkedAtOf(household)).not.toBeNull();
    });

    it('gets its areas from the nightly pass when the job of that map alone never finished', async () => {
      const seatSet = await makeSet({ slug: 'ridings' });
      await addFeature(seatSet, 'Milton', box(-76, 45, -75, 46));
      const wards = await makeSet({ role: 'subdivision', slug: 'wards' });
      await addFeature(wards, 'Ward 1', box(-76, 45, -75, 46));
      const areasOf = async (id: string): Promise<string[]> => {
        const rows = await db
          .selectFrom('household_districts')
          .select('name')
          .where('tenant_id', '=', tenantId)
          .where('household_id', '=', id)
          .orderBy('name')
          .execute();
        return rows.map((row) => row.name);
      };

      const first = await makeHousehold(45.5, -75.5, '1');
      // Only the job of the ward map ran; the one of the riding map failed or its file was unreadable.
      await match(wards);
      const second = await makeHousehold(45.5, -75.5, '2');
      await match(null, 'unmatched');

      // Control: a household no pass has seen gets both areas.
      expect(await areasOf(second)).toEqual(['Milton', 'Ward 1']);
      expect(await areasOf(first)).toEqual(['Milton', 'Ward 1']);
    });
  });

  describe('a voter file that carries several district columns', () => {
    it('answers a state senate campaign from the state senate column', async () => {
      await setOffice({ jurisdiction: 'us_state', office_region: 'OH', chamber: 'upper' });
      const fields = ['state_house_district', 'state_senate_district', 'ward'];
      const household = await makeHousehold(40, -82);

      // Control: a file with only the senate column gives the right answer.
      const senateOnly = await ensureImportedBoundarySets(db, tenantId, userId, ['state_senate_district'], 'us_state');
      await writeImportedAreas(
        db,
        tenantId,
        [{ household_id: household, areas: { state_senate_district: 'SD-15' } }],
        senateOnly,
      );
      await represent('SD-15', null);
      expect(await statusOf(household)).toBe('in');

      const sets = await ensureImportedBoundarySets(db, tenantId, userId, fields, 'us_state');
      await writeImportedAreas(
        db,
        tenantId,
        [
          {
            household_id: household,
            areas: { state_house_district: 'HD-3', state_senate_district: 'SD-15', ward: 'Ward 7' },
          },
        ],
        sets,
      );
      expect(await statusOf(household)).toBe('in');
    });

    it('answers from the column of the office, whichever column was imported last', async () => {
      const importColumn = async (field: string, jurisdiction: string, name: string): Promise<void> => {
        const sets = await ensureImportedBoundarySets(db, tenantId, userId, [field], jurisdiction);
        await writeImportedAreas(db, tenantId, [{ household_id: household, areas: { [field]: name } }], sets);
      };
      const household = await makeHousehold(45.5, -75.5);

      // Canada: a riding column, then a ward column.
      await setOffice({ jurisdiction: 'ca_federal' });
      await importColumn('electoral_district', 'ca_federal', 'Milton');
      await importColumn('ward', 'ca_federal', 'Ward 7');
      await represent('Milton', null);
      expect(await statusOf(household)).toBe('in');

      // United States: the congressional column, then the general "legislative district" column.
      await setOffice({ jurisdiction: 'us_federal', office_region: 'OH' });
      await importColumn('congressional_district', 'us_federal', 'OH-12');
      await importColumn('legislative_district', 'us_federal', 'LD-4');
      await represent('OH-12', null);
      expect(await statusOf(household)).toBe('in');
    });
  });

  describe('an area renamed on the map', () => {
    it('stays the area the campaign represents', async () => {
      const setId = await makeSet();
      const featureId = await addFeature(setId, 'Ward 3', box(-76, 45, -75, 46));
      await represent('Ward 3', setId);
      const household = await makeHousehold(45.5, -75.5);
      await match(setId);
      expect(await statusOf(household)).toBe('in');

      await new BoundariesController().updateFeature(auth, featureId, { name: 'Ward 3 - Riverside' });
      await match(setId);
      expect(await statusOf(household)).toBe('in');
    });

    it('stays the area the campaign represents when its code changes too', async () => {
      const setId = await makeSet();
      const featureId = await addFeature(setId, 'Ward 3', box(-76, 45, -75, 46), 'W3');
      await new CampaignsController().updateCampaign(
        campaignId,
        { seat_areas: [{ name: 'Ward 3', set_id: setId, code: 'W3' }] },
        auth,
      );
      const household = await makeHousehold(45.5, -75.5);

      await new BoundariesController().updateFeature(auth, featureId, { code: '003' });
      await match(setId);
      expect(await statusOf(household)).toBe('in');
      await new BoundariesController().updateFeature(auth, featureId, { name: 'Riverside', code: '004' });
      await match(setId);
      expect(await statusOf(household)).toBe('in');
    });

    it('leaves the areas alone that a campaign typed, or that share the name under another code', async () => {
      const setId = await makeSet({ feature_count: 2 });
      const featureId = await addFeature(setId, 'Ward 3', box(-76, 45, -75, 46), 'NORTH');
      await addFeature(setId, 'Ward 3', box(-70, 45, -69, 46), 'SOUTH');
      const campaigns = new CampaignsController();
      const names = async () => (await campaigns.getCampaignAreas(auth, campaignId)).map((a) => a.name);

      await campaigns.updateCampaign(
        campaignId,
        { seat_areas: [{ name: 'Ward 3', set_id: setId, code: 'SOUTH' }] },
        auth,
      );
      await new BoundariesController().updateFeature(auth, featureId, { name: 'Northside' });
      expect(await names()).toEqual(['Ward 3']);

      await campaigns.updateCampaign(campaignId, { seat_areas: [{ name: 'Northside', set_id: null }] }, auth);
      await new BoundariesController().updateFeature(auth, featureId, { name: 'North' });
      expect(await names()).toEqual(['Northside']);
    });

    it('can take a name the campaign already represents', async () => {
      const setId = await makeSet({ feature_count: 2 });
      const featureId = await addFeature(setId, 'Ward 3', box(-76, 45, -75, 46), 'W3');
      await addFeature(setId, 'Riverside', box(-70, 45, -69, 46), 'R');
      const campaigns = new CampaignsController();
      await campaigns.updateCampaign(
        campaignId,
        {
          seat_areas: [
            { name: 'Ward 3', set_id: setId, code: 'W3' },
            { name: 'Riverside', set_id: setId, code: 'R' },
          ],
        },
        auth,
      );
      const first = await makeHousehold(45.5, -75.5, '1');
      const second = await makeHousehold(45.5, -69.5, '2');

      await new BoundariesController().updateFeature(auth, featureId, { name: 'Riverside' });
      await match(setId);
      expect((await campaigns.getCampaignAreas(auth, campaignId)).map((a) => a.name)).toEqual(['Riverside']);
      expect([await statusOf(first), await statusOf(second)]).toEqual(['in', 'in']);
    });
  });

  describe('two areas of the same name on one map', () => {
    it('counts only the one the campaign chose, on the record and in the list', async () => {
      await setOffice({ jurisdiction: 'us_federal', office_region: 'OH' });
      const setId = await makeSet({ jurisdiction: 'us_federal', slug: 'national', feature_count: 2 });
      await addFeature(setId, 'Congressional District 12', box(-83, 39, -81, 41), '3912');
      await addFeature(setId, 'Congressional District 12', box(-99, 31, -97, 33), '4812');

      const campaigns = new CampaignsController();
      const suggestions = await campaigns.getAreaSuggestions(auth, {
        jurisdiction: 'us_federal',
        office_region: 'OH',
        chamber: null,
      });
      expect(suggestions.map((s) => [s.name, s.code])).toEqual([
        ['Congressional District 12', '3912'],
        ['Congressional District 12', '4812'],
      ]);
      const chosen = suggestions.filter((s) => s.code === '3912');
      await campaigns.updateCampaign(
        campaignId,
        { seat_areas: chosen.map(({ name, code, set_id }) => ({ name, code, set_id })) },
        auth,
      );
      expect((await campaigns.getCampaignAreas(auth, campaignId)).map((a) => a.code)).toEqual(['3912']);

      const ohio = await makeHousehold(40, -82, '1');
      const texas = await makeHousehold(32, -98, '2');
      await match(setId);
      expect([await statusOf(ohio), await statusOf(texas)]).toEqual(['in', 'other']);
      expect([await gridStatusOf(ohio), await gridStatusOf(texas)]).toEqual(['in', 'other']);
    });

    it('compares a typed area by name alone', async () => {
      const setId = await makeSet({ feature_count: 2 });
      await addFeature(setId, 'Ward 1', box(-76, 45, -75, 46), 'A1');
      await addFeature(setId, 'Ward 1', box(-70, 45, -69, 46), 'B1');
      await represent('ward 1 ', null);
      const first = await makeHousehold(45.5, -75.5, '1');
      const second = await makeHousehold(45.5, -69.5, '2');
      await match(setId);
      expect([await statusOf(first), await statusOf(second)]).toEqual(['in', 'in']);
      expect([await gridStatusOf(first), await gridStatusOf(second)]).toEqual(['in', 'in']);
    });
  });
});
