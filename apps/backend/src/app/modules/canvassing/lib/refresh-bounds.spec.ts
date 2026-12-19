import { describe, expect, it } from 'vitest';

import { cutTurfs, type DoorPoint } from './cutting-engine';
import { selectDoorsForRefresh, type RefreshBoundsInput } from './refresh-bounds';

/** About 111 metres of latitude. */
const STEP = 0.001;
const door = (id: string, steps: number): DoorPoint => ({
  household_id: id,
  lat: 41.85 + steps * STEP,
  lng: -87.69,
  boundaryName: null,
});
const at = (steps: number) => ({ lat: 41.85 + steps * STEP, lng: -87.69 });

const select = (over: Partial<RefreshBoundsInput>) =>
  selectDoorsForRefresh({
    candidates: [],
    turfDoors: [at(-1), at(1)],
    remainingCount: 2,
    storedCentre: null,
    targetDoors: 40,
    travel: 'walk',
    hasArea: false,
    ...over,
  });

describe('selectDoorsForRefresh', () => {
  it('takes nearby doors for a turf with no area and leaves the far ones', () => {
    const res = select({ candidates: [door('far', 200), door('near', 3), door('nearer', 2)] });
    expect(res).toEqual({ household_ids: ['nearer', 'near'], leftOut: 1 });
  });

  it('reaches as far as the turf already does, and farther by car', () => {
    const candidates = [door('a', 9)];
    expect(select({ candidates }).household_ids).toEqual([]);
    expect(select({ candidates, turfDoors: [at(-10), at(10)] }).household_ids).toEqual(['a']);
    expect(select({ candidates, travel: 'drive' }).household_ids).toEqual(['a']);
  });

  it('does not measure distance for a turf with a named area', () => {
    expect(select({ candidates: [door('far', 200)], hasArea: true }).household_ids).toEqual(['far']);
  });

  it('stops at one and a half times the size the turf was cut for, nearest doors first', () => {
    const candidates = Array.from({ length: 100 }, (_unused, i) => door(`d${i}`, 100 - i));
    const res = select({ candidates, hasArea: true, targetDoors: 10, remainingCount: 8 });
    expect(res.household_ids).toEqual(['d99', 'd98', 'd97', 'd96', 'd95', 'd94', 'd93']);
    expect(res.leftOut).toBe(93);
  });

  it('never lets a refreshed turf outgrow the largest one the cutter makes', () => {
    for (const target of [5, 7, 10, 41]) {
      const sizes = Array.from({ length: target * 4 }, (_unused, n) => {
        const doors = Array.from({ length: n + 1 }, (_u, i) => door(String(i), i));
        return Math.max(...cutTurfs(doors, target).turfs.map((t) => t.households.length));
      });
      expect(Math.max(...sizes)).toBeLessThanOrEqual(Math.floor(target * 1.5));
    }
  });

  it('adds nothing to a turf that is already too large, or has no target', () => {
    const candidates = [door('a', 0)];
    expect(select({ candidates, targetDoors: 10, remainingCount: 400 })).toEqual({ household_ids: [], leftOut: 1 });
    expect(select({ candidates, targetDoors: null })).toEqual({ household_ids: [], leftOut: 1 });
  });

  it('measures from the stored centre once every door has left, and takes none without one', () => {
    const empty = { candidates: [door('near', 1), door('far', 200)], turfDoors: [], remainingCount: 0 };
    expect(select({ ...empty, storedCentre: at(0) })).toEqual({ household_ids: ['near'], leftOut: 1 });
    expect(select(empty)).toEqual({ household_ids: [], leftOut: 2 });
  });
});
