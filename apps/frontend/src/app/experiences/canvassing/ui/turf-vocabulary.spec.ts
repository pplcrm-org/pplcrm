import { describe, expect, it } from 'vitest';

import {
  TURF_WALKED_FINISHED_PCT,
  TURF_WALKED_LEGEND,
  TURF_WALKED_OVER_HALF_PCT,
  TURF_WALKED_VARIANT,
  cutResultMessage,
  poolRefreshResultMessage,
  refreshResultMessage,
  turfUniverseLine,
  turfWalkedBucket,
  turfWalkedPct,
} from './turf-vocabulary';

describe('turfUniverseLine', () => {
  // Item 312 of the browser test: an outing has a doors-per-outing number and no list, like a turf cut from everyone.
  it('says that the doors of a delivery outing come from the approved requests', () => {
    expect(turfUniverseLine(null, 25, 'delivery')).toBe('Cut from the approved requests');
  });

  it('still tells a list, everyone and a turf built by hand apart', () => {
    expect(turfUniverseLine('Ward 12', 25, 'canvass')).toBe('Cut from Ward 12');
    expect(turfUniverseLine(null, 25, 'gotv')).toBe('Cut from Everyone — the whole workspace');
    expect(turfUniverseLine(null, null, 'canvass')).toBe('Built by hand, not from a list');
  });
});

/**
 * How far a turf has been walked decides how the coverage map shades it, and once a campaign is
 * large enough that shading is the whole map — no individual doors are drawn at all. So this is not
 * decoration: it is the only thing on screen saying where the campaign has and has not been.
 *
 * Kept out of the page component so it can be checked without a map, a browser or a tRPC mock.
 */
describe('turfWalkedPct', () => {
  it('counts every door that was knocked at all, answered or not', () => {
    // 100 doors, 40 never tried: 60 were knocked, whether or not anyone came to the door.
    expect(turfWalkedPct(100, 40)).toBe(60);
  });

  it('reads an untouched turf as nothing walked', () => {
    expect(turfWalkedPct(100, 100)).toBe(0);
  });

  it('reads a fully walked turf as everything walked', () => {
    expect(turfWalkedPct(100, 0)).toBe(100);
  });

  it('answers zero for a turf with no doors rather than dividing by zero', () => {
    expect(turfWalkedPct(0, 0)).toBe(0);
  });

  it('never reports more than everything, however the counts arrive', () => {
    // A negative not-yet count should not be able to produce "120% knocked".
    expect(turfWalkedPct(100, -20)).toBe(100);
    expect(turfWalkedPct(100, 140)).toBe(0);
  });
});

describe('turfWalkedBucket', () => {
  it('separates a turf nobody has started from one barely started', () => {
    expect(turfWalkedBucket(0)).toBe('not_started');
    expect(turfWalkedBucket(1)).toBe('started');
  });

  it('changes step exactly at the percentages the legend states', () => {
    expect(turfWalkedBucket(TURF_WALKED_OVER_HALF_PCT - 1)).toBe('started');
    expect(turfWalkedBucket(TURF_WALKED_OVER_HALF_PCT)).toBe('over_half');
    expect(turfWalkedBucket(TURF_WALKED_FINISHED_PCT - 1)).toBe('over_half');
    expect(turfWalkedBucket(TURF_WALKED_FINISHED_PCT)).toBe('finished');
    expect(turfWalkedBucket(100)).toBe('finished');
  });
});

describe('the shading legend', () => {
  it('names every step the map can draw, so nothing on screen is unexplained', () => {
    const legendBuckets = TURF_WALKED_LEGEND.map((entry) => entry.bucket).sort();
    expect(legendBuckets).toEqual(Object.keys(TURF_WALKED_VARIANT).sort());
  });

  it('gives each step its own colour, so two steps cannot be confused for one', () => {
    const colours = Object.values(TURF_WALKED_VARIANT);
    expect(new Set(colours).size).toBe(colours.length);
  });
});

describe('what a cut and a refresh say afterwards', () => {
  it('mentions the doors a cut left out, only when there are any', () => {
    expect(cutResultMessage({ created: 1, already_in_turf: 0 })).toBe('Cut 1 turf.');
    expect(cutResultMessage({ created: 3, already_in_turf: 1240 })).toBe(
      'Cut 3 turfs. 1,240 doors were left out because they are already in a turf.',
    );
    expect(cutResultMessage({ created: 3, already_in_turf: 1 })).toContain('1 door was left out because it is');
  });

  it('does not call a turf a match for its list while matching doors are in no turf', () => {
    const nothing = { added: 0, removed: 0, boundary_map_missing: false };
    expect(refreshResultMessage('Ward 4', { ...nothing, left_out: 0 })).toContain('already matches');
    for (const message of [
      refreshResultMessage('Ward 4', { ...nothing, left_out: 30 }),
      poolRefreshResultMessage({ ...nothing, left_out: 30 }),
    ]) {
      expect(message).not.toContain('already matches');
      expect(message).toContain('30 more matching doors are in no turf');
      expect(message).toContain('Cut turfs again to cover them.');
    }
    expect(refreshResultMessage('Ward 4', { ...nothing, added: 2, left_out: 1 })).toMatch(
      /2 doors added\..*1 more matching door is in no turf/,
    );
  });

  // regress-1
  it('says that a refresh took waiting requests for doors already on the outing', () => {
    const nothing = { added: 0, removed: 0, boundary_map_missing: false, left_out: 0 };
    expect(poolRefreshResultMessage({ ...nothing, requests_joined: 0 })).toContain('Nothing changed');
    expect(poolRefreshResultMessage({ ...nothing, requests_joined: 1 })).toBe(
      'Refreshed from the request pool: 1 waiting request joined doors already on this outing. ' +
        'Deliveries already recorded were kept.',
    );
    expect(poolRefreshResultMessage({ ...nothing, boundary_map_missing: true, requests_joined: 2 })).toContain(
      '2 waiting requests joined doors already on this outing.',
    );
  });
});
