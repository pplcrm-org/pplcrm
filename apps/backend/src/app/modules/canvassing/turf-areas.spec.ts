import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { IAuthKeyPayload } from '@common';
import { BaseRepository } from '../../lib/base.repo';
import { BoundariesController } from '../boundaries/controller';
import { ensureImportedBoundarySets } from '../../lib/gis/electoral-areas';
import { CanvassingController } from './controller';
import { resolveTurfBoundary } from './lib/turf-boundary';

/** Which map turfs are cut against, and which doors count as being in the same area of it. */
const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('turfs and the areas of a map', () => {
  const canvassing = new CanvassingController();
  let tenantId: string;
  let userId: string;
  let campaignId: string;
  let listId: string;
  let auth: IAuthKeyPayload;

  async function makeSet(values: Record<string, unknown>): Promise<string> {
    const row = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: `set-${rand()}`,
        label: 'Map',
        jurisdiction: 'other',
        role: 'seat_area',
        source: 'upload',
        feature_count: 2,
        createdby_id: userId,
        ...values,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function addDoor(lat: number, lng: number, area: { setId: string; name: string; code?: string } | null) {
    const id = rand();
    await db
      .insertInto('households')
      .values({
        id,
        tenant_id: tenantId,
        campaign_id: campaignId,
        street_num: id.slice(0, 3),
        street1: 'Main St',
        city: 'Springfield',
        lat,
        lng,
        geocoding_status: 'success',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    if (area) {
      await db
        .insertInto('household_districts')
        .values({ tenant_id: tenantId, household_id: id, set_id: area.setId, name: area.name, code: area.code ?? null })
        .execute();
    }
    await db
      .insertInto('map_lists_households')
      .values({ tenant_id: tenantId, list_id: listId, household_id: id, createdby_id: userId, updatedby_id: userId })
      .execute();
    return id;
  }

  /** For every turf, the codes (or names) of the areas its doors are in, on the given map. */
  async function areasPerTurf(setId: string, column: 'name' | 'code'): Promise<string[][]> {
    const rows = await db
      .selectFrom('turf_households as th')
      .innerJoin('household_districts as hd', 'hd.household_id', 'th.household_id')
      .select(['th.turf_id', `hd.${column} as area`])
      .where('th.tenant_id', '=', tenantId)
      .where('hd.tenant_id', '=', tenantId)
      .where('hd.set_id', '=', setId)
      .distinct()
      .execute();
    const byTurf = new Map<string, string[]>();
    for (const row of rows)
      byTurf.set(String(row.turf_id), [...(byTurf.get(String(row.turf_id)) ?? []), String(row.area)]);
    return [...byTurf.values()].map((areas) => areas.sort());
  }

  beforeEach(async () => {
    tenantId = rand();
    userId = rand();
    campaignId = rand();
    listId = rand();
    auth = { tenant_id: tenantId, user_id: userId, name: 'Test User', session_id: 'sess', role: 'owner' };
    await db
      .insertInto('tenants')
      .values({ id: tenantId, name: 'Turf areas', subscription_plan: 'movement', campaign_addon_status: 'active' })
      .execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `turf-areas-${userId}@example.com`,
        password: 'x',
        first_name: 'T',
        last_name: 'U',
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
        name: 'C',
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
    await db
      .insertInto('lists')
      .values({
        id: listId,
        tenant_id: tenantId,
        campaign_id: campaignId,
        name: 'Universe',
        object: 'households',
        is_dynamic: false,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  afterEach(async () => {
    for (const table of [
      'background_jobs',
      'user_activity',
      'delivery_requests',
      'turf_households',
      'turfs',
      'map_lists_households',
      'lists',
      'household_districts',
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

  const cut = (doors_per_turf: number) =>
    canvassing.cutTurfs(auth, { list_id: listId, doors_per_turf, campaign_id: campaignId });

  it('turfs cut against a ward map stay inside one ward', async () => {
    const wards = await makeSet({ label: 'Wards' });
    for (let i = 0; i < 5; i++) {
      await addDoor(45 + i * 0.001, -75.001, { setId: wards, name: 'Ward 1' });
      await addDoor(45 + i * 0.001, -74.999, { setId: wards, name: 'Ward 2' });
    }
    await cut(10);
    expect(await areasPerTurf(wards, 'name')).toHaveLength(2);
    expect((await areasPerTurf(wards, 'name')).every((areas) => areas.length === 1)).toBe(true);
  });

  it('keeps cutting against the ward map after an empty precinct map was created', async () => {
    const wards = await makeSet({ label: 'Wards' });
    for (let i = 0; i < 5; i++) {
      await addDoor(45 + i * 0.001, -75.001, { setId: wards, name: 'Ward 1' });
      await addDoor(45 + i * 0.001, -74.999, { setId: wards, name: 'Ward 2' });
    }
    // "Draw a new map" creates the map first; nobody has drawn an area in it yet.
    const precincts = await new BoundariesController().createDrawnSet(auth, {
      label: 'Precincts',
      jurisdiction: 'other',
      role: 'subdivision',
    });
    expect(precincts.feature_count).toBe(0);

    await cut(10);
    expect((await areasPerTurf(wards, 'name')).every((areas) => areas.length === 1)).toBe(true);
  });

  it('does not put the doors of two different precincts with the same name into one turf', async () => {
    const precincts = await makeSet({ label: 'Precincts', role: 'subdivision' });
    for (let i = 0; i < 5; i++) {
      await addDoor(40 + i * 0.001, -83, { setId: precincts, name: 'Precinct 1', code: 'ADAMS-1' });
      await addDoor(41.5 + i * 0.001, -81, { setId: precincts, name: 'Precinct 1', code: 'WAYNE-1' });
    }
    await cut(10);
    expect((await areasPerTurf(precincts, 'code')).every((areas) => areas.length === 1)).toBe(true);
  });

  it('does not promise that turfs follow a map when no door has an area on it', async () => {
    const precincts = await makeSet({ label: 'Precincts', role: 'subdivision' });
    await addDoor(45, -75, null);
    const preview = () => canvassing.previewCut(auth, { list_id: listId, doors_per_turf: 10, campaign_id: campaignId });
    expect((await preview()).bounded).toBe(false);

    await addDoor(45.001, -75, { setId: precincts, name: 'Precinct 1' });
    expect((await preview()).bounded).toBe(true);
  });

  it('cuts against the imported precinct names, whose map has no outlines', async () => {
    await makeSet({ label: 'Wards' });
    const precincts = await makeSet({
      label: 'Precincts',
      role: 'subdivision',
      source: 'import',
      feature_count: null,
    });
    for (let i = 0; i < 5; i++) {
      await addDoor(45 + i * 0.001, -75.001, { setId: precincts, name: 'P1' });
      await addDoor(45 + i * 0.001, -74.999, { setId: precincts, name: 'P2' });
    }
    await cut(10);
    expect(await areasPerTurf(precincts, 'name')).toHaveLength(2);
  });

  it('follows an imported ward column when the workspace has no map of the campaign’s own office', async () => {
    await db
      .updateTable('campaigns')
      .set({ jurisdiction: 'ca_federal' })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', campaignId)
      .execute();
    const sets = await ensureImportedBoundarySets(db, tenantId, userId, ['ward'], 'ca_federal');
    const wards = sets.get('ward') ?? '';
    for (let i = 0; i < 5; i++) {
      await addDoor(45 + i * 0.001, -75.001, { setId: wards, name: 'Ward 1' });
      await addDoor(45 + i * 0.001, -74.999, { setId: wards, name: 'Ward 2' });
    }
    await cut(10);
    expect((await areasPerTurf(wards, 'name')).map((areas) => areas.length)).toEqual([1, 1]);
    expect((await resolveTurfBoundary(db, { tenant_id: tenantId, campaign_id: campaignId })).label).toBe('Ward');
  });

  it('refreshes a turf only with doors of its own area when another area has the same name', async () => {
    const precincts = await makeSet({ label: 'Precincts', role: 'subdivision' });
    await addDoor(40, -83, { setId: precincts, name: 'Precinct 1', code: 'ADAMS-1' });
    await cut(10);
    const turf = await db.selectFrom('turfs').select('id').where('tenant_id', '=', tenantId).executeTakeFirstOrThrow();

    const own = await addDoor(40.001, -83, { setId: precincts, name: 'Precinct 1', code: 'ADAMS-1' });
    const other = await addDoor(41.5, -81, { setId: precincts, name: 'Precinct 1', code: 'WAYNE-1' });
    expect(await canvassing.refreshFromList(auth, String(turf.id))).toMatchObject({ added: 1 });
    const doors = await db
      .selectFrom('turf_households')
      .select('household_id')
      .where('tenant_id', '=', tenantId)
      .execute();
    const ids = doors.map((d) => String(d.household_id));
    expect(ids).toContain(own);
    expect(ids).not.toContain(other);
  });

  it('refreshes a delivery outing only with requests of its own area when another area has the same name', async () => {
    const precincts = await makeSet({ label: 'Precincts', role: 'subdivision' });
    const request = async (householdId: string): Promise<void> => {
      await db
        .insertInto('delivery_requests')
        .values({
          tenant_id: tenantId,
          campaign_id: campaignId,
          household_id: householdId,
          source: 'manual',
          status: 'approved',
          createdby_id: userId,
          updatedby_id: userId,
        })
        .execute();
    };
    await request(await addDoor(40, -83, { setId: precincts, name: 'Precinct 1', code: 'ADAMS-1' }));
    await canvassing.cutTurfs(auth, { mode: 'delivery', doors_per_turf: 10, campaign_id: campaignId });
    const turf = await db.selectFrom('turfs').select('id').where('tenant_id', '=', tenantId).executeTakeFirstOrThrow();

    // The only request still waiting belongs to the other area.
    await request(await addDoor(41.5, -81, { setId: precincts, name: 'Precinct 1', code: 'WAYNE-1' }));
    expect(await canvassing.refreshFromList(auth, String(turf.id))).toMatchObject({ added: 0 });

    await request(await addDoor(40.001, -83, { setId: precincts, name: 'Precinct 1', code: 'ADAMS-1' }));
    expect(await canvassing.refreshFromList(auth, String(turf.id))).toMatchObject({ added: 1 });
  });

  it('renames only the turfs of the renamed area when another area has the same name', async () => {
    const boundaries = new BoundariesController();
    const precincts = await makeSet({ label: 'Precincts', role: 'subdivision', feature_count: 0 });
    const outline = (x: number) => ({
      type: 'Polygon' as const,
      coordinates: [
        [
          [x, 40],
          [x + 1, 40],
          [x + 1, 41],
          [x, 41],
          [x, 40],
        ] as [number, number][],
      ],
    });
    const add = (code: string, x: number) =>
      boundaries.addFeature(auth, { set_id: precincts, name: 'Precinct 1', code, geometry: outline(x) });
    const adams = await add('ADAMS-1', -83);
    await add('WAYNE-1', -81);
    await addDoor(40.5, -82.5, { setId: precincts, name: 'Precinct 1', code: 'ADAMS-1' });
    await addDoor(40.5, -80.5, { setId: precincts, name: 'Precinct 1', code: 'WAYNE-1' });
    await cut(10);

    await boundaries.updateFeature(auth, adams.id, { name: 'Adams 1' });
    const turfs = await db.selectFrom('turfs').select('boundary_name').where('tenant_id', '=', tenantId).execute();
    expect(turfs.map((t) => t.boundary_name).sort()).toEqual(['Adams 1', 'Precinct 1']);
  });
});
