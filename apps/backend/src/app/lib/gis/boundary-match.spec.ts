import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { BoundaryGeometryType } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { boundaryBBoxOf } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { BaseRepository } from '../../lib/base.repo';
import {
  applyHouseholdMatches,
  applyHouseholdMatchesBatch,
  matchHouseholdBoundaries,
  matchPointsToSets,
  requiredSetIdsForTenant,
} from './boundary-match';
import { invalidateBoundarySetCache } from './boundary-store';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reaches the shared Kysely handle
const db = (BaseRepository as any)._db;

const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

/** The areas of the given maps that contain one point. */
async function matchPointToSets(tenantId: string, lat: number, lng: number, setIds: string[]) {
  return (await matchPointsToSets(db, tenantId, [{ lat, lng }], setIds)).matches[0] ?? [];
}

/** An axis-aligned box, as a GeoJSON Polygon. */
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

describe('boundary matching', () => {
  let tenantId: string;
  let userId: string;

  async function makeSet(input: {
    slug: string;
    label: string;
    jurisdiction: string;
    role: string;
    source?: string;
    chamber?: string | null;
    region?: string | null;
    vintage?: string | null;
  }): Promise<string> {
    const row = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: input.slug,
        label: input.label,
        jurisdiction: input.jurisdiction,
        role: input.role,
        chamber: input.chamber ?? null,
        region: input.region ?? null,
        vintage: input.vintage ?? null,
        source: input.source ?? 'drawn',
        feature_count: 0,
        createdby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function addFeature(setId: string, name: string, geometry: BoundaryGeometryType, code?: string): Promise<void> {
    await db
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
      .execute();
  }

  async function makeHousehold(lat: number, lng: number): Promise<string> {
    const id = rand();
    await db
      .insertInto('households')
      .values({
        id,
        tenant_id: tenantId,
        street_num: '1',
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

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Boundary Test Tenant', subscription_plan: 'movement' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `boundary-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    invalidateBoundarySetCache();
    await db.deleteFrom('household_districts').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('boundary_features').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('boundary_sets').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('households').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('campaigns').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('authusers').where('tenant_id', '=', tenantId).execute();
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('holds every level of government at once — the defect this rework exists to fix', async () => {
    // One address in Ohio sits inside a congressional district AND a state senate district AND a
    // state house district AND a precinct. The three text columns this replaced could hold three
    // answers, so each geocoding pass overwrote the previous campaign's geography.
    const cd = await makeSet({ slug: 'us-cd', label: 'Congressional', jurisdiction: 'us_federal', role: 'seat_area' });
    const sldu = await makeSet({
      slug: 'us-sldu',
      label: 'State senate',
      jurisdiction: 'us_state',
      role: 'seat_area',
      chamber: 'upper',
    });
    const sldl = await makeSet({
      slug: 'us-sldl',
      label: 'State house',
      jurisdiction: 'us_state',
      role: 'seat_area',
      chamber: 'lower',
    });
    const precincts = await makeSet({
      slug: 'us-vtd',
      label: 'Precincts',
      jurisdiction: 'us_state',
      role: 'subdivision',
    });

    const wide = box(-84, 39, -82, 41);
    await addFeature(cd, 'OH-3', wide);
    await addFeature(sldu, 'SD-16', wide);
    await addFeature(sldl, 'HD-24', wide);
    await addFeature(precincts, 'Precinct 12', box(-83.1, 39.9, -82.9, 40.1));

    const householdId = await makeHousehold(40, -83);
    const matches = await matchPointToSets(tenantId, 40, -83, [cd, sldu, sldl, precincts]);
    expect(matches).toHaveLength(4);

    await applyHouseholdMatches(db, tenantId, householdId, matches);
    const stored = await db
      .selectFrom('household_districts')
      .select(['set_id', 'name'])
      .where('tenant_id', '=', tenantId)
      .where('household_id', '=', householdId)
      .execute();
    expect(stored.map((r: { name: string }) => r.name).sort()).toEqual(['HD-24', 'OH-3', 'Precinct 12', 'SD-16']);
  });

  it('holds a ward and a precinct at once — the Massachusetts case', async () => {
    // In Massachusetts cities a ward CONTAINS precincts and both are voting subdivisions; the ward
    // elects nobody. Two sets with the same role, one household in both.
    const wards = await makeSet({ slug: 'ma-wards', label: 'Wards', jurisdiction: 'us_local', role: 'subdivision' });
    const precincts = await makeSet({
      slug: 'ma-precincts',
      label: 'Precincts',
      jurisdiction: 'us_local',
      role: 'subdivision',
    });
    await addFeature(wards, 'Ward 5', box(-71.1, 42.3, -71.0, 42.4));
    await addFeature(precincts, 'Ward 5 Precinct 2', box(-71.06, 42.34, -71.04, 42.36));

    const householdId = await makeHousehold(42.35, -71.05);
    const matches = await matchPointToSets(tenantId, 42.35, -71.05, [wards, precincts]);
    await applyHouseholdMatches(db, tenantId, householdId, matches);

    const stored = await db
      .selectFrom('household_districts')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where('household_id', '=', householdId)
      .execute();
    expect(stored.map((r: { name: string }) => r.name).sort()).toEqual(['Ward 5', 'Ward 5 Precinct 2']);
  });

  it('holds two vintages of the same layer at once — the redistricting case', async () => {
    const oldMap = await makeSet({
      slug: 'ca-fed-2013',
      label: 'Ridings (2013)',
      jurisdiction: 'ca_federal',
      role: 'seat_area',
      vintage: '2013 representation order',
    });
    const newMap = await makeSet({
      slug: 'ca-fed-2023',
      label: 'Ridings (2023)',
      jurisdiction: 'ca_federal',
      role: 'seat_area',
      vintage: '2023 representation order',
    });
    await addFeature(oldMap, 'Ottawa Centre (old)', box(-76, 45, -75, 46));
    await addFeature(newMap, 'Ottawa Centre (new)', box(-76, 45, -75, 46));

    const householdId = await makeHousehold(45.4, -75.7);
    const matches = await matchPointToSets(tenantId, 45.4, -75.7, [oldMap, newMap]);
    await applyHouseholdMatches(db, tenantId, householdId, matches);

    const stored = await db
      .selectFrom('household_districts')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where('household_id', '=', householdId)
      .execute();
    expect(stored).toHaveLength(2);
  });

  it('resolves an overlap the same way on every run', async () => {
    const setId = await makeSet({ slug: 'drawn', label: 'Neighbourhoods', jurisdiction: 'other', role: 'subdivision' });
    // Deliberately overlapping, inserted in an order that does not match their names.
    await addFeature(setId, 'Zulu', box(-75.8, 45.3, -75.6, 45.5));
    await addFeature(setId, 'Alpha', box(-75.75, 45.35, -75.55, 45.55));

    const first = await matchPointToSets(tenantId, 45.4, -75.7, [setId]);
    invalidateBoundarySetCache();
    const second = await matchPointToSets(tenantId, 45.4, -75.7, [setId]);

    expect(first).toHaveLength(1);
    expect(first[0]?.name).toBe('Alpha');
    expect(second[0]?.name).toBe('Alpha');
  });

  it('returns nothing for a point outside every area', async () => {
    const setId = await makeSet({ slug: 'small', label: 'Small', jurisdiction: 'other', role: 'subdivision' });
    await addFeature(setId, 'Inner', box(-75.8, 45.3, -75.6, 45.5));

    expect(await matchPointToSets(tenantId, 10, 10, [setId])).toEqual([]);
  });

  it('marks the area of an approximate position unconfirmed close to a border, until the position is exact', async () => {
    const setId = await makeSet({ slug: 'border', label: 'Border', jurisdiction: 'other', role: 'seat_area' });
    await addFeature(setId, 'West', box(-76, 45, -75.5, 46));
    await addFeature(setId, 'East', box(-75.5, 45, -75, 46));
    const householdId = await makeHousehold(45.5, -75.505);
    const stored = async () =>
      (
        await db
          .selectFrom('household_districts')
          .select(['name', 'unconfirmed'])
          .where('tenant_id', '=', tenantId)
          .where('household_id', '=', householdId)
          .execute()
      )[0];

    // About 400 m from the border, and then about 1.6 km.
    await matchHouseholdBoundaries(db, tenantId, householdId, 45.5, -75.505, true);
    expect(await stored()).toEqual({ name: 'West', unconfirmed: true });
    await matchHouseholdBoundaries(db, tenantId, householdId, 45.5, -75.52, true);
    expect(await stored()).toEqual({ name: 'West', unconfirmed: false });
    await matchHouseholdBoundaries(db, tenantId, householdId, 45.5, -75.505, true);
    await matchHouseholdBoundaries(db, tenantId, householdId, 45.5, -75.505);
    expect(await stored()).toEqual({ name: 'West', unconfirmed: false });
  });

  it('leaves imported districts alone when geometry-derived areas are replaced', async () => {
    const drawn = await makeSet({ slug: 'drawn-2', label: 'Drawn', jurisdiction: 'other', role: 'subdivision' });
    const imported = await makeSet({
      slug: 'imported',
      label: 'From the voter file',
      jurisdiction: 'us_federal',
      role: 'seat_area',
      source: 'import',
    });
    await addFeature(drawn, 'Zone A', box(-75.8, 45.3, -75.6, 45.5));

    const householdId = await makeHousehold(45.4, -75.7);
    await db
      .insertInto('household_districts')
      .values({ tenant_id: tenantId, household_id: householdId, set_id: imported, name: 'OH-3', code: null })
      .execute();

    const matches = await matchPointToSets(tenantId, 45.4, -75.7, [drawn]);
    await applyHouseholdMatches(db, tenantId, householdId, matches);

    const stored = await db
      .selectFrom('household_districts')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where('household_id', '=', householdId)
      .execute();
    expect(stored.map((r: { name: string }) => r.name).sort()).toEqual(['OH-3', 'Zone A']);
  });

  it('keeps rows in a published layer whose file could not be read when a re-match runs', async () => {
    // The distinction this pins is the difference between two answers that look identical in the
    // database and are not: "that map places this household in none of its areas" (a real result a
    // re-match may store) and "that map could not be opened at all" (not a result). The second must
    // leave the household's existing area alone. Treating it as the first would erase every
    // household's riding across the workspace because one download failed.
    //
    // The published layer here names a slug the catalog does not publish, which is exactly the
    // state a missing file, a failed download or a checksum mismatch produces.
    const drawn = await makeSet({ slug: 'drawn-4', label: 'Drawn', jurisdiction: 'other', role: 'subdivision' });
    const unreadable = await makeSet({
      slug: 'az-cd-not-in-catalog',
      label: 'Arizona congressional',
      jurisdiction: 'us_federal',
      role: 'seat_area',
      region: 'AZ',
      source: 'bundled',
    });
    await addFeature(drawn, 'Zone A', box(-75.8, 45.3, -75.6, 45.5));

    const householdId = await makeHousehold(45.4, -75.7);
    await db
      .insertInto('household_districts')
      .values({ tenant_id: tenantId, household_id: householdId, set_id: unreadable, name: 'AZ-1', code: null })
      .execute();

    const matches = await matchHouseholdBoundaries(db, tenantId, householdId, 45.4, -75.7);
    expect(matches.map((m) => m.name)).toEqual(['Zone A']);

    const stored = await db
      .selectFrom('household_districts')
      .select('name')
      .where('tenant_id', '=', tenantId)
      .where('household_id', '=', householdId)
      .execute();
    expect(stored.map((r: { name: string }) => r.name).sort()).toEqual(['AZ-1', 'Zone A']);
  });

  it('matches areas whose positions carry a third elevation element', async () => {
    // QGIS and KML exports write [lng, lat, 0]; RFC 7946 allows the third element. The stored
    // geometry must parse on load and match on indices 0 and 1 alone.
    const setId = await makeSet({ slug: 'elevated', label: 'Elevated', jurisdiction: 'other', role: 'subdivision' });
    await addFeature(setId, 'Zone 3D', {
      type: 'Polygon',
      coordinates: [
        [
          [-75.8, 45.3, 0],
          [-75.6, 45.3, 0],
          [-75.6, 45.5, 0],
          [-75.8, 45.5, 0],
          [-75.8, 45.3, 0],
        ],
      ],
    });

    const matches = await matchPointToSets(tenantId, 45.4, -75.7, [setId]);
    expect(matches.map((m) => m.name)).toEqual(['Zone 3D']);
  });

  it('does not consult imported sets, because they have no polygons', async () => {
    const imported = await makeSet({
      slug: 'imported-2',
      label: 'From the voter file',
      jurisdiction: 'us_federal',
      role: 'seat_area',
      source: 'import',
    });
    expect(await matchPointsToSets(db, tenantId, [{ lat: 40, lng: -83 }], [imported])).toEqual({
      setIds: [],
      matches: [[]],
    });
  });

  it('requires every map the workspace holds that has polygons, whatever its campaigns contest', async () => {
    // All three of these were chosen by somebody in the workspace: one drawn here, two added from
    // the published catalog. A map that was chosen and then silently not matched would show up in
    // the boundaries list while never placing a single household.
    const drawn = await makeSet({ slug: 'drawn-3', label: 'Drawn', jurisdiction: 'other', role: 'subdivision' });
    const ohio = await makeSet({
      slug: 'oh-cd',
      label: 'Ohio congressional',
      jurisdiction: 'us_federal',
      role: 'seat_area',
      region: 'OH',
      source: 'bundled',
    });
    // Added for a neighbouring race, and no active campaign names Arizona. It is still matched:
    // scoping happens when somebody picks a map from the catalog, not on every match pass.
    const arizona = await makeSet({
      slug: 'az-cd',
      label: 'Arizona congressional',
      jurisdiction: 'us_federal',
      role: 'seat_area',
      region: 'AZ',
      source: 'bundled',
    });

    await db
      .insertInto('campaigns')
      .values({
        tenant_id: tenantId,
        name: 'Ohio 3rd',
        admin_id: userId,
        kind: 'election',
        status: 'active',
        jurisdiction: 'us_federal',
        office_region: 'OH',
        seat_type: 'district',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();

    const required = await requiredSetIdsForTenant(db, tenantId);
    expect(required).toContain(drawn);
    expect(required).toContain(ohio);
    expect(required).toContain(arizona);
  });

  it('never requires an imported layer, so a re-match cannot erase imported area names', async () => {
    const imported = await makeSet({
      slug: 'imported-required',
      label: 'From the voter file',
      jurisdiction: 'us_federal',
      role: 'seat_area',
      source: 'import',
    });
    expect(await requiredSetIdsForTenant(db, tenantId)).not.toContain(imported);
  });

  // Q14. Postgres refuses a statement with more than 65,535 bound values. One page of the matching
  // job is 500 households, and a workspace may hold 50 maps over the same households.
  it('stores a page whose rows need more bound values than one statement allows, and replaces it', async () => {
    const MAPS = 50;
    const HOUSEHOLDS = 230; // 11,500 rows of 6 values: 69,000 in one INSERT
    const setIds: string[] = [];
    for (let i = 0; i < MAPS; i++) {
      setIds.push(await makeSet({ slug: `many-${i}`, label: `Map ${i}`, jurisdiction: 'other', role: 'subdivision' }));
    }
    // The database gives the ids: of this many random ones, one may be taken by another spec.
    const households = await db
      .insertInto('households')
      .values(
        Array.from({ length: HOUSEHOLDS }, () => ({
          tenant_id: tenantId,
          street_num: '1',
          street1: 'Test St',
          city: 'Testville',
          createdby_id: userId,
          updatedby_id: userId,
        })),
      )
      .returning('id')
      .execute();
    const householdIds = households.map(({ id }: { id: string }) => String(id));
    const stored = async (): Promise<{ name: string; count: number }[]> => {
      const rows = await db
        .selectFrom('household_districts')
        .select(['name'])
        .select((eb: any) => eb.fn.countAll().as('count'))
        .where('tenant_id', '=', tenantId)
        .groupBy('name')
        .orderBy('name')
        .execute();
      return rows.map((row: { name: string; count: string }) => ({ name: row.name, count: Number(row.count) }));
    };
    const page = (sets: readonly string[], name: string) =>
      householdIds.map((householdId) => ({
        householdId,
        matches: sets.map((set_id) => ({ set_id, name, code: null })),
      }));

    await applyHouseholdMatchesBatch(db, tenantId, page(setIds, 'Area 1'), setIds);
    expect(await stored()).toEqual([{ name: 'Area 1', count: MAPS * HOUSEHOLDS }]);

    // The next pass finds the households in the first 40 maps only, in an area with another name.
    await applyHouseholdMatchesBatch(db, tenantId, page(setIds.slice(0, 40), 'Area 2'), setIds);
    expect(await stored()).toEqual([{ name: 'Area 2', count: 40 * HOUSEHOLDS }]);
  });
});
