import type { KyselyPlugin } from 'kysely';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { BoundaryGeometryType } from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import {
  boundaryBBoxOf,
  boundaryGeometrySchema,
} from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { BaseRepository } from '../base.repo';
import type { MapPoint } from './boundary-areas';
import { findAreasAt, findBoundarySets, listAreaNames } from './boundary-areas';
import { matchPointsToSets } from './boundary-match';
import { featureContainsPoint, invalidateBoundarySetCache } from './boundary-store';

const db = BaseRepository.dbInstance;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

type Ring = [number, number][];
type Outline = BoundaryGeometryType;

const box = (minLng: number, minLat: number, maxLng: number, maxLat: number): Ring => [
  [minLng, minLat],
  [maxLng, minLat],
  [maxLng, maxLat],
  [minLng, maxLat],
  [minLng, minLat],
];
const polygon = (...rings: Ring[]): Outline => ({ type: 'Polygon', coordinates: rings });

/** Fixed sequence of numbers from 0 to 1, so that a failure can be repeated. */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

describe('finding the areas at a point', () => {
  const tenantId = rand();
  const userId = rand();

  async function makeSet(source = 'drawn', count = 0): Promise<string> {
    const row = await db
      .insertInto('boundary_sets')
      .values({
        tenant_id: tenantId,
        slug: `set-${rand()}`,
        label: 'Map',
        jurisdiction: 'other',
        role: 'subdivision',
        source,
        feature_count: count,
        createdby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  async function addArea(
    setId: string,
    name: string,
    geometry: unknown,
    other: { code?: string | null; bbox?: unknown } = {},
  ): Promise<string> {
    const row = await db
      .insertInto('boundary_features')
      .values({
        tenant_id: tenantId,
        set_id: setId,
        name,
        code: other.code ?? null,
        geometry: JSON.stringify(geometry),
        bbox: JSON.stringify(other.bbox === undefined ? boundaryBBoxOf(geometry as Outline) : other.bbox),
        createdby_id: userId,
        updatedby_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
  }

  /**
   * The rule itself, without any selection beforehand: every area of the map, in the order of name and
   * then code, each tested against the point.
   */
  async function areasByRule(setId: string, point: MapPoint) {
    const rows = await db
      .selectFrom('boundary_features')
      .select(['name', 'code', 'geometry'])
      .where('tenant_id', '=', tenantId)
      .where('set_id', '=', setId)
      .execute();
    const areas = rows.flatMap(({ name, code, geometry }) => {
      const parsed = boundaryGeometrySchema.safeParse(geometry);
      return parsed.success ? [{ name, code, geometry: parsed.data, bbox: boundaryBBoxOf(parsed.data) }] : [];
    });
    const key = (area: { name: string; code: string | null }) => [area.name, area.code ?? ''] as const;
    areas.sort((a, b) => {
      const [aName, aCode] = key(a);
      const [bName, bCode] = key(b);
      if (aName !== bName) return aName < bName ? -1 : 1;
      return aCode === bCode ? 0 : aCode < bCode ? -1 : 1;
    });
    const hits = areas.filter((area) => featureContainsPoint(point.lat, point.lng, area));
    return { first: hits[0] ? { name: hits[0].name, code: hits[0].code } : null, count: hits.length };
  }

  beforeAll(async () => {
    await db.insertInto('tenants').values({ id: tenantId, name: 'Areas at a point' }).execute();
    await db
      .insertInto('authusers')
      .values({
        id: userId,
        tenant_id: tenantId,
        email: `areas-at-${userId}@example.com`,
        password: 'password',
        first_name: 'Test',
        last_name: 'User',
        verified: true,
        createdby_id: userId,
        updatedby_id: userId,
      })
      .execute();
  });

  beforeEach(() => invalidateBoundarySetCache());

  afterAll(async () => {
    for (const table of ['boundary_features', 'boundary_sets', 'authusers'] as const) {
      await db.deleteFrom(table).where('tenant_id', '=', tenantId).execute();
    }
    await db.deleteFrom('tenants').where('id', '=', tenantId).execute();
  });

  it('gives the same answer as testing every area of every map, for any point', async () => {
    const next = numbers(20261231);
    const between = (min: number, max: number) => min + next() * (max - min);
    const star = (lng: number, lat: number, size: number): Ring => {
      const corners = 5 + Math.floor(next() * 12);
      const ring = Array.from({ length: corners }, (_, i): [number, number] => {
        const angle = (i / corners) * 2 * Math.PI;
        const reach = size * between(0.4, 1);
        return [lng + reach * Math.cos(angle), lat + reach * Math.sin(angle)];
      });
      return [...ring, ring[0] ?? [lng, lat]];
    };

    // Names out of order, repeated, and with letters that sort differently by code unit and by byte.
    const names = ['Ward 10', 'Ward 9', 'ward 9', 'Éloi', 'Zone', 'Zone', '\u{1F3D9} Centre', '\uFB01eld'];
    const setIds: string[] = [];
    const outlines: Outline[] = [];
    for (let map = 0; map < 4; map++) {
      const setId = await makeSet();
      setIds.push(setId);
      for (let i = 0; i < 40; i++) {
        const [lng, lat, size] = [between(-77, -75), between(44, 46), between(0.1, 0.8)];
        const inner = star(lng, lat, size * 0.3);
        const outline: Outline =
          i % 4 === 0
            ? polygon(star(lng, lat, size), inner)
            : i % 4 === 1
              ? { type: 'MultiPolygon', coordinates: [[star(lng, lat, size)], [star(lng + 1, lat, size), inner]] }
              : i % 4 === 2
                ? polygon(box(lng, lat, lng + size, lat + size))
                : polygon(star(lng, lat, size));
        outlines.push(outline);
        const code = i % 3 === 0 ? null : String(Math.floor(next() * 5));
        // One area in ten has a stored box that cannot be used.
        const bbox = i % 10 === 5 ? [null, [1, 2], { a: 1 }, [1, 2, 3, 'x']][map] : undefined;
        await addArea(setId, names[Math.floor(next() * names.length)] ?? 'X', outline, { code, bbox });
      }
      await addArea(setId, 'A broken outline', { type: 'Polygon', coordinates: [[[0, 0]]] }, { bbox: [-90, 0, 0, 90] });
      await addArea(setId, 'No outline', { type: 'Point', coordinates: [-76, 45] }, { bbox: [-90, 0, 0, 90] });
    }

    const points: MapPoint[] = Array.from({ length: 200 }, () => ({ lng: between(-78, -74), lat: between(43, 47) }));
    for (const outline of outlines) {
      // The corners and the sides of the bounding box, and a corner of the outline itself.
      const [minLng, minLat, maxLng, maxLat] = boundaryBBoxOf(outline);
      const middle = { lng: (minLng + maxLng) / 2, lat: (minLat + maxLat) / 2 };
      points.push({ lng: minLng, lat: minLat }, { lng: maxLng, lat: maxLat }, middle);
      points.push({ lng: minLng, lat: middle.lat }, { lng: maxLng, lat: middle.lat });
      points.push({ lng: middle.lng, lat: minLat }, { lng: middle.lng, lat: maxLat });
      const ring = outline.type === 'Polygon' ? outline.coordinates[0] : outline.coordinates[1]?.[0];
      if (ring?.[0]) points.push({ lng: ring[0][0], lat: ring[0][1] });
    }

    const sets = await findBoundarySets(db, tenantId, setIds);
    const allCounts = await findAreasAt(db, tenantId, sets, points, 'all');
    const together = await matchPointsToSets(db, tenantId, points, setIds);
    expect([...together.setIds].sort()).toEqual([...setIds].sort());

    let inside = 0;
    let overlapping = 0;
    for (const [i, point] of points.entries()) {
      const byRule = await Promise.all(setIds.map((setId) => areasByRule(setId, point)));
      const names = setIds.flatMap((set_id, map) => (byRule[map]?.first ? [{ set_id, ...byRule[map].first }] : []));
      const bySet = (a: { set_id: string }, b: { set_id: string }) =>
        setIds.indexOf(a.set_id) - setIds.indexOf(b.set_id);
      expect([...(together.matches[i] ?? [])].sort(bySet)).toEqual(names);
      expect(setIds.map((id) => allCounts.get(id)?.[i])).toEqual(byRule);
      // One address at a time, as an address that is saved or looked up is matched.
      if (i % 25 === 0) {
        const alone = await matchPointsToSets(db, tenantId, [point], setIds);
        expect([...(alone.matches[0] ?? [])].sort(bySet)).toEqual(names);
      }
      inside += byRule.filter(({ count }) => count === 1).length;
      overlapping += byRule.filter(({ count }) => count > 1).length;
    }
    // The points do test both: one area, and a choice between several.
    expect(inside).toBeGreaterThan(200);
    expect(overlapping).toBeGreaterThan(200);
  }, 60_000);

  describe('a map that could not be consulted', () => {
    const inside = { lat: 45.5, lng: -75.5 };
    const elsewhere = { lat: 10, lng: 10 };
    const consulted = async (setIds: string[], point: MapPoint) =>
      (await matchPointsToSets(db, tenantId, [point], setIds)).setIds;

    it('is one whose areas all have an outline that cannot be used', async () => {
      const noOutline = await makeSet();
      await addArea(noOutline, 'Ward 1', { type: 'Point', coordinates: [-75.5, 45.5] }, { bbox: [-76, 45, -75, 46] });
      const broken = await makeSet();
      await addArea(broken, 'Ward 1', { type: 'Polygon', coordinates: [[[0, 0]]] }, { bbox: [-76, 45, -75, 46] });
      const good = await makeSet();
      await addArea(good, 'Ward 1', polygon(box(-76, 45, -75, 46)));

      expect(await consulted([noOutline, broken, good], inside)).toEqual([good]);
      expect(await consulted([noOutline, good], elsewhere)).toEqual([good]);
    });

    it('is not one that has a usable area somewhere else, nor one without any area', async () => {
      const mixed = await makeSet();
      await addArea(mixed, 'Ward 1', { type: 'Polygon', coordinates: [[[0, 0]]] }, { bbox: [-76, 45, -75, 46] });
      await addArea(mixed, 'Ward 2', polygon(box(-71, 45, -70, 46)));
      const empty = await makeSet();
      expect(await consulted([mixed, empty], inside)).toEqual([mixed, empty]);
    });
  });

  it('uses a changed outline at once', async () => {
    const setId = await makeSet();
    const areaId = await addArea(setId, 'Ward 1', polygon(box(-76, 45, -75, 46)));
    const point = { lat: 45.5, lng: -75.5 };
    const found = async () => (await matchPointsToSets(db, tenantId, [point], [setId])).matches[0]?.length;
    expect(await found()).toBe(1);

    // Another process changes the outline and keeps the box, so only the outline says what is inside.
    await db
      .updateTable('boundary_features')
      .set({ geometry: JSON.stringify(polygon(box(-76, 45, -75, 45.1))) })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', areaId)
      .execute();
    expect(await found()).toBe(0);
  });

  it('lists what the areas are called in the order in which they are tested', async () => {
    const setId = await makeSet('upload');
    const outline = polygon(box(-76, 45, -75, 46));
    for (const [name, code] of [
      ['Ward 9', '2'],
      ['Ward 10', null],
      ['Ward 9', '1'],
    ] as const) {
      await addArea(setId, name, outline, { code });
    }
    const [set] = await findBoundarySets(db, tenantId, [setId]);
    expect(set && (await listAreaNames(db, tenantId, set))).toEqual([
      { name: 'Ward 10', code: null },
      { name: 'Ward 9', code: '1' },
      { name: 'Ward 9', code: '2' },
    ]);
  });

  describe('how much of a map is in memory', () => {
    /** Records how many characters of outline each query returned. */
    function outlineMeter() {
      const reads: number[] = [];
      const plugin: KyselyPlugin = {
        transformQuery: ({ node }) => node,
        transformResult: ({ result }) => {
          const outlines = result.rows.filter((row) => row['geometry'] !== undefined);
          if (outlines.length > 0) {
            reads.push(outlines.reduce((sum, row) => sum + JSON.stringify(row['geometry']).length, 0));
          }
          return Promise.resolve(result);
        },
      };
      return { db: db.withPlugin(plugin), reads };
    }

    /** A square with `points` points on its lower side. */
    const dense = (lng: number, points: number): Outline =>
      polygon([
        ...Array.from({ length: points }, (_, i): [number, number] => [Number((lng + i / points).toFixed(6)), 45]),
        [lng + 1, 46],
        [lng, 46],
        [lng, 45],
      ]);
    const MB = 1024 * 1024;

    it('reads only the areas whose box contains the address', async () => {
      const setId = await makeSet('upload', 3);
      for (const [i, lng] of [-76, -74, -72].entries()) await addArea(setId, `Ward ${i}`, dense(lng, 2_000));
      const meter = outlineMeter();
      const { matches } = await matchPointsToSets(meter.db, tenantId, [{ lat: 45.5, lng: -73.5 }], [setId]);
      expect(matches[0]?.map((match) => match.name)).toEqual(['Ward 1']);
      expect(meter.reads).toEqual([JSON.stringify(dense(-74, 2_000)).length]);
    });

    it('reads a large map in parts of at most 2 MB, and an area above that alone', async () => {
      const setId = await makeSet('upload', 9);
      const sizes = await sql<{ bytes: number }>`
        SELECT octet_length(${JSON.stringify(dense(-76, 40_000))}) AS bytes
      `.execute(db);
      const areaBytes = sizes.rows[0]?.bytes ?? 0;
      expect(areaBytes).toBeGreaterThan(0.5 * MB);
      expect(areaBytes).toBeLessThan(0.7 * MB);
      for (let i = 0; i < 8; i++) await addArea(setId, `Ward ${i}`, dense(-76 + i, 40_000));
      await addArea(setId, 'Ward 3b', dense(-76, 150_000));

      const points = Array.from({ length: 8 }, (_, i) => ({ lat: 45.5, lng: -75.5 + i }));
      const meter = outlineMeter();
      const sets = await findBoundarySets(meter.db, tenantId, [setId]);
      const answers = await findAreasAt(meter.db, tenantId, sets, points, 'all');
      expect(answers.get(setId)?.map(({ count }) => count)).toEqual([2, 1, 1, 1, 1, 1, 1, 1]);

      const large = meter.reads.filter((bytes) => bytes > 2 * MB);
      expect(large).toEqual([JSON.stringify(dense(-76, 150_000)).length]);
      expect(meter.reads.length).toBeGreaterThanOrEqual(4);
      expect(meter.reads.length).toBeLessThanOrEqual(6);
    }, 30_000);
  });
});
