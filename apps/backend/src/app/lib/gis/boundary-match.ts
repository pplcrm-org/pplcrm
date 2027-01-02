import type { Kysely } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { chunk } from '../chunk';
import { hasPlanFeature } from '../plan-gate';
import type { MapPoint } from './boundary-areas';
import { findAreasAt, findBoundarySets } from './boundary-areas';
import { enqueueBoundaryMatch } from './boundary-jobs';

/**
 * Boundary matching — deciding which named areas cover one address.
 *
 * THE GOVERNING DISTINCTION, and the reason this file and `geocode-queue.ts` are treated so
 * differently: matching calls no outside service and geocoding does. Turning an address into coordinates
 * is billed per request by Google. Deciding which polygons contain a coordinate is pure CPU. Both need the
 * Movement plan or the Campaign add-on, but only geocoding is metered and spread across days. A workspace that
 * has maps may re-run the match every time one is drawn, redrawn, uploaded or deleted.
 */

/**
 * Rows of `household_districts` written by one INSERT. Postgres refuses a statement with more than
 * 65,535 bound values and every row binds 7, so one page of the matching job (500 households, each
 * in up to 50 maps: 25,000 rows, 175,000 values) cannot go in one statement. 1,000 rows bind 7,000.
 */
export const DISTRICT_INSERT_ROWS = 1_000;

/** One area, of one layer, that covers the point. */
export interface BoundaryMatch {
  set_id: string;
  name: string;
  code: string | null;
  /** The position is approximate and another area, or none, is close by. Left out when it is certain. */
  unconfirmed?: boolean;
}

/** A point to match. An approximate one may be up to {@link APPROXIMATE_ERROR_KM} from the address. */
export interface PointToMatch extends MapPoint {
  approximate?: boolean;
}

/**
 * How far an approximate position is trusted. Of 80 addresses in rural Ottawa, nine in ten of the positions
 * of Statistics Canada were within about 1.1 km of the city's own. In towns they are far closer.
 */
const APPROXIMATE_ERROR_KM = 1;
/** Points looked at around an approximate position: two circles of eight. */
const CHECK_CIRCLES_KM = [APPROXIMATE_ERROR_KM / 2, APPROXIMATE_ERROR_KM];
const CHECK_DIRECTIONS = 8;
const KM_PER_DEGREE = 111.2;

/** One household's matches, for the batch form of {@link applyHouseholdMatches}. */
export interface HouseholdBoundaryMatches {
  householdId: string;
  matches: BoundaryMatch[];
}

/**
 * Which boundary sets a household is matched against.
 *
 * Every layer the workspace holds that has polygons — one it uploaded, one it drew, or one it added
 * from the published catalog. All three are things somebody in the workspace chose deliberately, and
 * a map that was chosen and then quietly not used would be the worst of both: the admin sees it in
 * the list and no household ever falls into it.
 *
 * Layers whose source is `import` are excluded, and that exclusion is load-bearing rather than an
 * optimisation. An imported layer holds no polygons at all — its area names arrived already assigned
 * per household in a CSV — so there is nothing to match against, and because
 * {@link applyHouseholdMatchesBatch} only clears rows for the layers it examined, leaving imports
 * out is what stops a re-match erasing area names a person imported.
 *
 * ## Why this is no longer derived from the campaigns
 *
 * It used to be. A layer was required only when an active campaign's jurisdiction, region and
 * chamber agreed with it, so that an Arizona campaign did not pay to match against 49 other states'
 * maps. That derivation only ever governed `bundled` layers, and it made sense while a bundled layer
 * was imagined as something the product attached on the workspace's behalf.
 *
 * Published maps are not attached on anyone's behalf. An admin picks one from the catalog, one row
 * is written, and the question "is this map relevant to us?" was answered by the person who added
 * it. Scoping is therefore done at the moment of adding rather than on every match pass, which is
 * both simpler and the reason an Arizona workspace never holds another state's map to begin with.
 * A workspace is capped at 50 layers of at most 5,000 areas each, so the ceiling is bounded either
 * way.
 *
 * ## Without the plan or the add-on: none
 *
 * Every automatic match asks this function first, so this is where the plan is checked. A workspace that
 * has no boundary maps in its plan (`GATED_FEATURES.boundaryMaps`) is matched against nothing, without an
 * error, and the answers it already has stay. {@link queueMatchAfterBillingChange} catches up later.
 */
export async function requiredSetIdsForTenant(db: Kysely<Models>, tenantId: string): Promise<string[]> {
  if (!(await hasPlanFeature(db, tenantId, 'boundaryMaps'))) return [];
  const sets = await db
    .selectFrom('boundary_sets')
    .select(['id'])
    .where('tenant_id', '=', tenantId)
    .where('source', '<>', 'import')
    .execute();

  return sets.map((set) => String(set.id)).sort();
}

/**
 * Match the addresses that were saved, or whose map changed, while the workspace had no boundary maps in its
 * plan. Safe to call after any billing change: without maps, or without the plan for them, it queues nothing.
 */
export async function queueMatchAfterBillingChange(db: Kysely<Models>, tenantId: string): Promise<void> {
  const setIds = await requiredSetIdsForTenant(db, tenantId);
  if (setIds.length > 0) await enqueueBoundaryMatch(db, tenantId, null, 'unmatched');
}

/** What the maps say about some points. */
export interface PointsMatch {
  /**
   * The maps that were consulted. A map whose outlines could not be read is missing here: it has no
   * answer, so the answers already stored for it must be left alone.
   */
  setIds: string[];
  /** For each point, the areas it is in. */
  matches: BoundaryMatch[][];
}

/**
 * Match points against the given boundary sets. No paid service, and an amount of memory that does not
 * depend on the number or the size of the maps (see ./boundary-areas).
 *
 * At most one area per layer, because a household is in one ward and one precinct and one
 * congressional district — but in as many layers as the workspace holds.
 *
 * When hand-drawn areas overlap, the first area in the layer's fixed sort order wins. That is a
 * choice, not an accident: see `compareAreas` in ./boundary-store. The overlap itself is
 * reported through the validation counts rather than hidden.
 */
export async function matchPointsToSets(
  db: Kysely<Models>,
  tenantId: string,
  points: readonly PointToMatch[],
  setIds: readonly string[],
): Promise<PointsMatch> {
  const sets = await findBoundarySets(db, tenantId, setIds);
  // The points themselves first, then the ones around each approximate point.
  const all: MapPoint[] = [...points];
  const around = points.map((point) => {
    const from = all.length;
    if (point.approximate) all.push(...pointsAround(point));
    return { from, to: all.length };
  });
  const answers = await findAreasAt(db, tenantId, sets, all, 'first');
  const matches = points.map((_, i) =>
    [...answers].flatMap(([set_id, answer]) => {
      const area = answer[i]?.first;
      if (!area) return [];
      const nearby = answer.slice(around[i]?.from, around[i]?.to);
      const unconfirmed = nearby.some(({ first }) => first?.name !== area.name || first.code !== area.code);
      return [{ set_id, name: area.name, code: area.code, ...(unconfirmed ? { unconfirmed } : {}) }];
    }),
  );
  return { setIds: [...answers.keys()], matches };
}

function pointsAround({ lat, lng }: MapPoint): MapPoint[] {
  return CHECK_CIRCLES_KM.flatMap((km) =>
    Array.from({ length: CHECK_DIRECTIONS }, (_, direction) => {
      const angle = (2 * Math.PI * direction) / CHECK_DIRECTIONS;
      return {
        lat: lat + (km * Math.cos(angle)) / KM_PER_DEGREE,
        lng: lng + (km * Math.sin(angle)) / (KM_PER_DEGREE * Math.cos((lat * Math.PI) / 180)),
      };
    }),
  );
}

/**
 * Replace several households' `household_districts` rows in one transaction.
 *
 * WHAT "REPLACE" DELIBERATELY DOES NOT TOUCH, and why each exclusion exists:
 *
 *  - Rows belonging to a layer whose source is `import`. Those names came off a purchased voter
 *    file's own columns, with no polygon anywhere and no geocoding call — nothing here can
 *    recompute them, so deleting them would destroy data this code has no way to restore.
 *  - Rows belonging to layers outside `replacedSetIds`, when the caller names a subset. A job that
 *    re-matches one redrawn ward map must not wipe the household's congressional district on the
 *    way past — and a pass that matched only the required layers must not wipe an archived
 *    campaign's layer it never looked at. Omit `replacedSetIds` only when the answer really is
 *    "this household is in no geometry-derived area at all": `markGeocodingFailed` does, because an
 *    unplaceable address invalidates every row derived from its coordinates.
 */
export async function applyHouseholdMatchesBatch(
  db: Kysely<Models>,
  tenantId: string,
  entries: readonly HouseholdBoundaryMatches[],
  replacedSetIds?: readonly string[],
): Promise<void> {
  if (entries.length === 0) return;
  const householdIds = entries.map((entry) => entry.householdId);
  const scopedSetIds = replacedSetIds ? [...new Set(replacedSetIds.map(String))] : null;
  if (scopedSetIds !== null && scopedSetIds.length === 0) return;

  // Diff, not blanket replace (REVIEW6 T2-5): the old shape deleted and re-inserted every row in
  // scope on every pass, so an afternoon of map drawing at workspace scale rewrote the whole
  // `household_districts` table — the table every grid and smart list reads — many times over in
  // dead tuples. Now the delete removes only pairs this pass no longer produces, and the upsert's
  // WHERE clause turns a re-insert of an unchanged answer into a no-op instead of a row rewrite.
  await db.transaction().execute(async (trx) => {
    const rows = entries.flatMap((entry) =>
      entry.matches.map((match) => ({
        tenant_id: tenantId,
        household_id: entry.householdId,
        set_id: match.set_id,
        name: match.name,
        code: match.code,
        unconfirmed: match.unconfirmed ?? false,
        matched_at: new Date(),
      })),
    );

    let vanished = trx
      .deleteFrom('household_districts')
      .where('tenant_id', '=', tenantId)
      .where('household_id', 'in', householdIds)
      .where('set_id', 'in', (eb) =>
        eb
          .selectFrom('boundary_sets')
          .select('id')
          .where('tenant_id', '=', tenantId)
          .where('source', '<>', 'import')
          .$if(scopedSetIds !== null, (qb) => qb.where('id', 'in', scopedSetIds ?? [])),
      );
    if (rows.length > 0) {
      // The kept pairs go as two arrays, so two bound values whatever the number of rows. One bound
      // value per id would reach the 65,535 limit of a statement at about 32,000 rows.
      const keptHouseholds = rows.map((row) => row.household_id);
      const keptSets = rows.map((row) => row.set_id);
      vanished = vanished.where(
        sql<boolean>`(household_id, set_id) NOT IN (
          SELECT * FROM unnest(${keptHouseholds}::bigint[], ${keptSets}::bigint[])
        )`,
      );
    }
    await vanished.execute();

    if (rows.length === 0) return;

    // The conflict branch is now the common case — a surviving row conflicts on every pass — and
    // its WHERE makes an unchanged row a no-op. `matched_at` therefore records when the ANSWER
    // last changed, not when the row was last examined; nothing reads it for freshness (the sweep's
    // freshness marker is households.boundary_checked_at).
    // In parts, in this transaction: see DISTRICT_INSERT_ROWS.
    for (const part of chunk(rows, DISTRICT_INSERT_ROWS)) {
      await trx
        .insertInto('household_districts')
        .values(part)
        .onConflict((oc) =>
          oc
            .columns(['household_id', 'set_id'])
            .doUpdateSet({
              name: (eb) => eb.ref('excluded.name'),
              code: (eb) => eb.ref('excluded.code'),
              unconfirmed: (eb) => eb.ref('excluded.unconfirmed'),
              matched_at: (eb) => eb.ref('excluded.matched_at'),
            })
            .where(
              sql<boolean>`household_districts.name IS DISTINCT FROM excluded.name
                OR household_districts.code IS DISTINCT FROM excluded.code
                OR household_districts.unconfirmed IS DISTINCT FROM excluded.unconfirmed`,
            ),
        )
        .execute();
    }
  });
}

/** Replace one household's `household_districts` rows. Delete then insert, one transaction. */
export async function applyHouseholdMatches(
  db: Kysely<Models>,
  tenantId: string,
  householdId: string,
  matches: BoundaryMatch[],
): Promise<void> {
  await applyHouseholdMatchesBatch(db, tenantId, [{ householdId, matches }]);
}

/**
 * Match one household that already has coordinates, and store the result.
 *
 * Called straight after a successful geocode, and when an address edit brings its position. It makes no external call, so
 * it is safe to run on the request path once coordinates exist.
 */
export async function matchHouseholdBoundaries(
  db: Kysely<Models>,
  tenantId: string,
  householdId: string,
  lat: number,
  lng: number,
  approximate = false,
): Promise<BoundaryMatch[]> {
  const setIds = await requiredSetIdsForTenant(db, tenantId);
  if (setIds.length === 0) return [];

  // Replace only the layers this call actually consulted, exactly as the batch job does: "we could not
  // open that map" is not the same answer as "that map places this household nowhere", and storing the
  // second in place of the first would erase a household's riding because of a storage hiccup.
  const consulted = await matchPointsToSets(db, tenantId, [{ lat, lng, approximate }], setIds);
  if (consulted.setIds.length === 0) return [];

  const matches = consulted.matches[0] ?? [];
  await applyHouseholdMatchesBatch(db, tenantId, [{ householdId, matches }], consulted.setIds);
  // Tested against every map, so "in none of its areas" is now an answer. Not when a map could not be
  // read, and not when the household was given another position in the meantime.
  if (consulted.setIds.length === setIds.length) {
    await db
      .updateTable('households')
      .set({ boundary_checked_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', householdId)
      .where('lat', '=', lat)
      .where('lng', '=', lng)
      .execute();
  }
  return matches;
}

/**
 * Narrow a stored coordinate column to a usable number.
 *
 * `households.lat` / `lng` are `double precision` and nullable, and the pg driver returns some
 * numeric types as strings, so every read of them goes through here rather than through a bare
 * `Number()` that would turn a null into 0 and place the household off the coast of Africa.
 */
export function asCoordinate(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
