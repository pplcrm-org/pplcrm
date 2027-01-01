import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import type {
  BoundaryBBoxType,
  BoundaryGeometryType,
} from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import {
  BOUNDARY_MAX_FEATURES_PER_SET,
  boundaryBBoxOf,
  isBoundaryGeometry,
} from '../../../../../../libs/common/src/lib/schemas/boundaries.schema';
import { logger } from '../../logger';
import { WorkSlots } from '../work-slots';
import type { BoundaryAreaName, LoadedBoundaryFeature } from './boundary-store';
import {
  cachedOutline,
  compareAreas,
  featureContainsPoint,
  loadPublishedFeatures,
  outsideBBox,
  rememberOutline,
} from './boundary-store';

/**
 * Which areas of a workspace's maps contain a point, with an amount of memory that does not depend on
 * how many maps the workspace has or how large they are.
 *
 * An uploaded or drawn map is never held as a whole. Postgres first names the areas whose bounding box
 * reaches the points; that list has no outlines in it. The outlines are then read in groups of a
 * limited size, tested, and released before the next group. A published map is one shared copy in
 * memory (boundary-store.ts).
 */

type Db = Kysely<Models> | Transaction<Models>;

/** One boundary map, without its areas. */
export interface BoundarySetRef {
  id: string;
  slug: string;
  source: string;
  feature_count: number | null;
}

export interface MapPoint {
  lat: number;
  lng: number;
}

/** What one map says about one point. */
export interface AreasAtPoint {
  /** The first area that contains the point, in the fixed order of `compareAreas`. */
  first: BoundaryAreaName | null;
  /** How many areas contain it. Stops at 1 when only the first was asked for. */
  count: number;
}

/** A stored area without its outline. */
export interface StoredArea extends BoundaryAreaName {
  id: string;
  setId: string;
  /** Null when the stored box is missing or malformed. Such an area is always tested. */
  bbox: BoundaryBBoxType | null;
  /** Length of the outline as JSON. 0 when the stored value is no outline. */
  bytes: number;
  /** The time of the row's last change, in the database's full precision. */
  version: string;
}

/** Most outline data read from Postgres at once. One area may be larger; it is then read alone. */
const OUTLINE_GROUP_MAX_BYTES = 2 * 1024 * 1024;

/** How long a test of many points may keep the process from doing anything else. */
const MAX_BLOCK_MS = 25;

/** Points tested between two looks at the clock. */
const POINTS_PER_CLOCK_CHECK = 100;

/**
 * For work that goes through a whole map: the match job, the validation and the list of outlines. They
 * run two at a time in this process, so their number does not multiply the memory. Do not take a slot
 * inside a transaction (see WorkSlots).
 */
export const mapReadSlots = new WorkSlots(2);

/** The maps among `setIds` that this workspace has and that hold outlines. Imported maps have only names. */
export async function findBoundarySets(db: Db, tenantId: string, setIds: readonly string[]): Promise<BoundarySetRef[]> {
  const ids = [...new Set(setIds.map(String).filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await db
    .selectFrom('boundary_sets')
    .select(['id', 'slug', 'source', 'feature_count'])
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', ids)
    .where('source', '<>', 'import')
    .orderBy('id')
    .execute();
  return rows.map((row) => ({ ...row, id: String(row.id) }));
}

/**
 * Test points against maps. The result has one entry per map that could be consulted, with one answer
 * per point.
 *
 * A map that could not be read is LEFT OUT, not answered with "no area": a published map whose file is
 * missing or wrong, or a stored map none of whose outlines can be used. The caller must leave the
 * answers it already has for that map alone.
 *
 * With `want: 'first'` a point is not tested further once an area contains it.
 */
export async function findAreasAt(
  db: Db,
  tenantId: string,
  sets: readonly BoundarySetRef[],
  points: readonly MapPoint[],
  want: 'first' | 'all',
): Promise<Map<string, AreasAtPoint[]>> {
  const answers = new Map<string, AreasAtPoint[]>();
  if (points.length === 0) return answers;
  const test = new PointTest(points, want);

  for (const set of sets) {
    if (set.source !== 'bundled') continue;
    const features = await loadPublishedFeatures(set.slug);
    if (features === null) continue;
    const found = test.newAnswers();
    for (const feature of features) await test.testArea(feature, found);
    answers.set(set.id, found);
  }

  const stored = sets.filter((set) => set.source !== 'bundled' && set.source !== 'import');
  for (const batch of batchByAreaCount(stored)) {
    const ids = batch.map((set) => set.id);
    const found = new Map(ids.map((id) => [id, test.newAnswers()]));
    const { usable, unusableAreaIds } = await testStoredAreas(db, tenantId, ids, test, found);
    const undecided = ids.filter((id) => !usable.has(id));
    const unusableSets = await setsWithoutUsableArea(db, tenantId, undecided, unusableAreaIds);
    for (const [id, result] of found) {
      if (!unusableSets.has(id)) answers.set(id, result);
    }
  }
  return answers;
}

/** Test the areas of stored maps, group by group. Says which maps had an outline that could be used. */
async function testStoredAreas(
  db: Db,
  tenantId: string,
  setIds: readonly string[],
  test: PointTest,
  found: ReadonlyMap<string, AreasAtPoint[]>,
): Promise<{ usable: Set<string>; unusableAreaIds: string[] }> {
  const usable = new Set<string>();
  const unusableAreaIds: string[] = [];

  const testGroup = async (group: readonly StoredArea[]): Promise<void> => {
    const outlines = await readOutlines(db, tenantId, group);
    for (const area of group) {
      const geometry = outlines.get(area.id);
      if (geometry === undefined) continue; // Deleted since the list was read.
      if (geometry === null) {
        unusableAreaIds.push(area.id);
        continue;
      }
      usable.add(area.setId);
      const answers = found.get(area.setId);
      const feature = { ...area, geometry, bbox: area.bbox ?? boundaryBBoxOf(geometry) };
      if (answers) await test.testArea(feature, answers);
    }
  };

  let group: StoredArea[] = [];
  let groupBytes = 0;
  for (const area of await listAreasNear(db, tenantId, setIds, test.extent)) {
    const answers = found.get(area.setId);
    if (!answers || !(await test.reaches(area.bbox, answers))) continue;
    if (group.length > 0 && groupBytes + area.bytes > OUTLINE_GROUP_MAX_BYTES) {
      await testGroup(group);
      group = [];
      groupBytes = 0;
    }
    group.push(area);
    groupBytes += area.bytes;
  }
  if (group.length > 0) await testGroup(group);
  return { usable, unusableAreaIds };
}

/** Points, and the loop that tests them against one area after another without blocking the process. */
class PointTest {
  /** The smallest box around all points. */
  public readonly extent: BoundaryBBoxType;
  private turnStarted = performance.now();

  constructor(
    private readonly points: readonly MapPoint[],
    private readonly want: 'first' | 'all',
  ) {
    const extent: BoundaryBBoxType = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { lat, lng } of points) {
      extent[0] = Math.min(extent[0], lng);
      extent[1] = Math.min(extent[1], lat);
      extent[2] = Math.max(extent[2], lng);
      extent[3] = Math.max(extent[3], lat);
    }
    this.extent = extent;
  }

  public newAnswers(): AreasAtPoint[] {
    return this.points.map(() => ({ first: null, count: 0 }));
  }

  /** True when the box contains a point that this area could still change the answer of. */
  public async reaches(bbox: BoundaryBBoxType | null, answers: readonly AreasAtPoint[]): Promise<boolean> {
    await this.letOthersRun();
    if (bbox === null) return true;
    return this.points.some(
      ({ lat, lng }, i) => !(this.want === 'first' && answers[i]?.first) && !outsideBBox(lng, lat, bbox),
    );
  }

  /** Add one area to the answers of the points it contains. Call it in the order of `compareAreas`. */
  public async testArea(area: LoadedBoundaryFeature, answers: readonly AreasAtPoint[]): Promise<void> {
    for (const [i, { lat, lng }] of this.points.entries()) {
      if (i % POINTS_PER_CLOCK_CHECK === 0) await this.letOthersRun();
      const answer = answers[i];
      if (!answer || (this.want === 'first' && answer.first)) continue;
      if (!featureContainsPoint(lat, lng, area)) continue;
      answer.first ??= { name: area.name, code: area.code };
      answer.count++;
    }
  }

  private async letOthersRun(): Promise<void> {
    if (performance.now() - this.turnStarted < MAX_BLOCK_MS) return;
    await new Promise((resolve) => setImmediate(resolve));
    this.turnStarted = performance.now();
  }
}

/** Maps together in one query while they have at most as many areas as one map may have. */
function batchByAreaCount(sets: readonly BoundarySetRef[]): BoundarySetRef[][] {
  const batches: BoundarySetRef[][] = [];
  let areas = Infinity;
  for (const set of sets) {
    const count = set.feature_count ?? BOUNDARY_MAX_FEATURES_PER_SET;
    if (areas + count > BOUNDARY_MAX_FEATURES_PER_SET) {
      batches.push([]);
      areas = 0;
    }
    batches.at(-1)?.push(set);
    areas += count;
  }
  return batches;
}

const STORED_AREA_COLUMNS = ['id', 'set_id', 'name', 'code', 'bbox', 'geometry_bytes'] as const;

/** Four numbers. Anything else in the column is not trusted to leave an area out. */
const HAS_BBOX = sql<boolean>`(jsonb_typeof(bbox->0) = 'number' AND jsonb_typeof(bbox->1) = 'number'
  AND jsonb_typeof(bbox->2) = 'number' AND jsonb_typeof(bbox->3) = 'number' AND bbox->4 IS NULL)`;

/** The areas of these maps whose box touches `extent`, each map's in the order of `compareAreas`. */
async function listAreasNear(
  db: Db,
  tenantId: string,
  setIds: readonly string[],
  extent: BoundaryBBoxType,
): Promise<StoredArea[]> {
  const [minLng, minLat, maxLng, maxLat] = extent;
  const rows = await db
    .selectFrom('boundary_features')
    .select([...STORED_AREA_COLUMNS, sql<string>`updated_at::text`.as('version')])
    .where('tenant_id', '=', tenantId)
    .where('set_id', 'in', setIds)
    .where(
      sql<boolean>`CASE WHEN ${HAS_BBOX} THEN
        (bbox->>0)::float8 <= ${maxLng}::float8 AND (bbox->>1)::float8 <= ${maxLat}::float8
        AND (bbox->>2)::float8 >= ${minLng}::float8 AND (bbox->>3)::float8 >= ${minLat}::float8
      ELSE true END`,
    )
    .execute();
  return rows.map(toStoredArea).sort(compareAreas);
}

/** Every area of one stored map without its outline, in the order of `compareAreas`. */
export async function listStoredAreas(db: Db, tenantId: string, setId: string): Promise<StoredArea[]> {
  const rows = await db
    .selectFrom('boundary_features')
    .select([...STORED_AREA_COLUMNS, sql<string>`updated_at::text`.as('version')])
    .where('tenant_id', '=', tenantId)
    .where('set_id', '=', setId)
    .execute();
  return rows.map(toStoredArea).sort(compareAreas);
}

function toStoredArea(row: {
  id: string;
  set_id: string;
  name: string;
  code: string | null;
  bbox: unknown;
  geometry_bytes: number;
  version: string;
}): StoredArea {
  return {
    id: String(row.id),
    setId: String(row.set_id),
    name: row.name,
    code: row.code,
    bbox: readBBox(row.bbox),
    bytes: row.geometry_bytes,
    version: row.version,
  };
}

function readBBox(value: unknown): BoundaryBBoxType | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [minLng, minLat, maxLng, maxLat]: unknown[] = value;
  const isNumber = (n: unknown): n is number => typeof n === 'number';
  return isNumber(minLng) && isNumber(minLat) && isNumber(maxLng) && isNumber(maxLat)
    ? [minLng, minLat, maxLng, maxLat]
    : null;
}

/**
 * The outlines of the given areas, from memory where possible. Null for an outline that cannot be used;
 * no entry for an area that is no longer there. The caller limits how much it asks for at once.
 */
export async function readOutlines(
  db: Db,
  tenantId: string,
  areas: readonly Pick<StoredArea, 'id' | 'version'>[],
): Promise<Map<string, BoundaryGeometryType | null>> {
  const outlines = new Map<string, BoundaryGeometryType | null>();
  const missing: string[] = [];
  for (const { id, version } of areas) {
    const known = cachedOutline(id, version);
    if (known) outlines.set(id, known);
    else missing.push(id);
  }
  if (missing.length === 0) return outlines;

  const rows = await db
    .selectFrom('boundary_features')
    .select(['id', 'geometry', sql<string>`updated_at::text`.as('version')])
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', missing)
    .execute();
  for (const row of rows) {
    const id = String(row.id);
    const geometry: unknown = row.geometry;
    if (!isBoundaryGeometry(geometry)) {
      logger.warn({ featureId: id }, 'Boundary feature has unreadable geometry and was skipped');
      outlines.set(id, null);
      continue;
    }
    rememberOutline(id, row.version, geometry);
    outlines.set(id, geometry);
  }
  return outlines;
}

/**
 * The maps among `setIds` that have areas, but none with an outline that can be used. Such a map could
 * not be consulted. A map without areas is not one of them: "no area" is its answer.
 */
async function setsWithoutUsableArea(
  db: Db,
  tenantId: string,
  setIds: readonly string[],
  unusableAreaIds: readonly string[],
): Promise<Set<string>> {
  if (setIds.length === 0) return new Set();
  const rows = await db
    .selectFrom('boundary_sets')
    .select('boundary_sets.id')
    .where('boundary_sets.tenant_id', '=', tenantId)
    .where('boundary_sets.id', 'in', setIds)
    .where(({ exists, not, selectFrom }) => {
      const areas = selectFrom('boundary_features')
        .select('boundary_features.id')
        .where('boundary_features.tenant_id', '=', tenantId)
        .whereRef('boundary_features.set_id', '=', 'boundary_sets.id');
      const usable = areas.where('boundary_features.geometry_bytes', '>', 0);
      const known = unusableAreaIds.length ? usable.where('boundary_features.id', 'not in', unusableAreaIds) : usable;
      return exists(areas).and(not(exists(known)));
    })
    .execute();
  for (const row of rows) {
    logger.error(
      { setId: String(row.id) },
      'A boundary set has areas but none carried a usable geometry — treating the set as unconsultable',
    );
  }
  return new Set(rows.map((row) => String(row.id)));
}

/**
 * What the areas of one map are called, in the order of `compareAreas`, without reading a stored
 * outline. Null when the map could not be read.
 */
export async function listAreaNames(db: Db, tenantId: string, set: BoundarySetRef): Promise<BoundaryAreaName[] | null> {
  if (set.source === 'bundled') {
    const features = await loadPublishedFeatures(set.slug);
    return features && features.map(({ name, code }) => ({ name, code }));
  }
  const rows = await db
    .selectFrom('boundary_features')
    .select(['name', 'code'])
    .where('tenant_id', '=', tenantId)
    .where('set_id', '=', set.id)
    .where('geometry_bytes', '>', 0)
    .execute();
  return rows.sort(compareAreas);
}
