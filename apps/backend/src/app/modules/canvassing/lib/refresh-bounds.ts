import { haversineMeters } from '../../../../../../../libs/common/src';
import type { DoorPoint } from './cutting-engine';

/**
 * How much a turf may grow when it is refreshed from its list or request pool.
 *
 * A refresh means "keep this outing up to date", not "cut the universe again". The doors a turf may
 * take are the ones in its own area, but an area says nothing about size: two thousand new addresses
 * can land in one polling division, and a turf cut with no boundary map has no area at all, so every
 * unassigned household in the workspace used to match it. Two limits make a refreshed turf one the
 * cutter itself could have produced:
 *
 * - **Size**, for every turf: at most 1.5 times the doors-per-turf number it was cut with. The cutter
 *   rounds (doors / target) to the nearest whole number of turfs, so 1.5 times the target is the
 *   largest turf it ever makes.
 * - **Distance**, only for a turf with no named area: no farther from the turf's centre than its own
 *   farthest door, or {@link MIN_REACH_M} when the turf is more compact than that. A turf with no
 *   located door and no stored centre has nowhere to measure from, so it takes none.
 *
 * Doors left out stay unassigned, and the next cut of the same list puts them into turfs.
 */

/** The largest turf the cutter makes, as a multiple of its target. */
const MAX_TARGET_MULTIPLE = 1.5;

/** The reach every unbounded turf has, however tightly its doors sit: a few minutes' travel. */
const MIN_REACH_M = { walk: 500, drive: 5_000 } as const;

interface Point {
  lat: number;
  lng: number;
}

export interface RefreshBoundsInput {
  /** Doors that match the turf and are in no turf yet. */
  candidates: readonly DoorPoint[];
  /** Located doors that stay on the turf. */
  turfDoors: readonly Point[];
  /** All doors that stay on the turf, located or not. */
  remainingCount: number;
  /** The centre stored when the turf was cut, used when no located door is left. */
  storedCentre: Point | null;
  targetDoors: number | null;
  travel: keyof typeof MIN_REACH_M;
  /** True when the turf has a named area, which already limits where its doors can be. */
  hasArea: boolean;
}

export interface RefreshSelection {
  /** The doors to add, nearest to the turf's centre first. */
  household_ids: string[];
  /** How many matching, unassigned doors the limits kept out. */
  leftOut: number;
}

export function selectDoorsForRefresh(input: RefreshBoundsInput): RefreshSelection {
  const centre = centreOf(input.turfDoors) ?? input.storedCentre;
  const located = input.candidates.flatMap((d) =>
    d.lat != null && d.lng != null
      ? [{ id: d.household_id, metres: centre ? haversineMeters(centre, { lat: d.lat, lng: d.lng }) : null }]
      : [],
  );

  const reach = input.hasArea ? Infinity : reachOf(input.turfDoors, centre, input.travel);
  const within = located
    .filter((d) => (d.metres ?? 0) <= reach)
    .sort((a, b) => (a.metres ?? 0) - (b.metres ?? 0) || a.id.localeCompare(b.id));

  // A turf with no target (made by hand, not cut) may be refreshed but not enlarged.
  const maxDoors =
    input.targetDoors == null ? input.remainingCount : Math.floor(input.targetDoors * MAX_TARGET_MULTIPLE);
  const household_ids = within.slice(0, Math.max(0, maxDoors - input.remainingCount)).map((d) => d.id);
  return { household_ids, leftOut: located.length - household_ids.length };
}

function centreOf(points: readonly Point[]): Point | null {
  if (points.length === 0) return null;
  const sum = points.reduce((acc, p) => ({ lat: acc.lat + p.lat, lng: acc.lng + p.lng }), { lat: 0, lng: 0 });
  return { lat: sum.lat / points.length, lng: sum.lng / points.length };
}

/** How far from its centre an unbounded turf may take a door; below zero means nowhere. */
function reachOf(doors: readonly Point[], centre: Point | null, travel: keyof typeof MIN_REACH_M): number {
  if (centre == null) return -1;
  return doors.reduce<number>((max, d) => Math.max(max, haversineMeters(centre, d)), MIN_REACH_M[travel]);
}
