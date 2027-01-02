import { describe, expect, it } from 'vitest';

import {
  addressLookupsPerMonth,
  effectivePlanKeyForFeature,
  looksUpEveryAddress,
  workspaceAllowsFeature,
  workspaceAllowsGeocoding,
} from './plans';

/** Each address lookup is billed to us, so a workspace that does not pay for them must not start one. */
describe('what a plan pays for', () => {
  it.each([
    ['movement', true, 10_500],
    ['grassroots', true, 10_000],
    ['movement', false, 500],
    ['grassroots', false, 0],
    ['free', true, 0],
    ['enterprise', false, 10_000],
    ['a plan that no longer exists', true, 0],
    [null, true, 0],
  ])('on the plan %s with the Campaign add-on %s: %s address lookups a month', (plan, campaignAddon, lookups) => {
    const access = { plan, demoModeAt: null, campaignAddon };
    expect(addressLookupsPerMonth(access)).toBe(lookups);
    expect(workspaceAllowsGeocoding(access)).toBe(lookups > 0);
    // A map is of no use for addresses without a position, so both come with the same plans.
    expect(workspaceAllowsFeature(access, 'boundaryMaps')).toBe(lookups > 0);
  });

  it.each([
    ['movement', true, null, true],
    ['grassroots', true, null, true],
    ['enterprise', false, null, true],
    ['free', false, new Date('2026-08-01T00:00:00Z'), true],
    ['movement', false, null, false],
    ['grassroots', false, null, false],
    ['free', true, null, false],
  ])(
    'on %s with the add-on %s, demo since %s: looks up every address is %s',
    (plan, campaignAddon, demoModeAt, all) => {
      expect(looksUpEveryAddress({ plan, demoModeAt, campaignAddon })).toBe(all);
    },
  );

  it('opens every feature in demo mode except the API, which stays with the plan that is paid', () => {
    const demo = new Date('2026-08-01T00:00:00Z');
    expect(effectivePlanKeyForFeature('free', demo, 'canvassing')).not.toBe('free');
    expect(effectivePlanKeyForFeature('free', demo, 'api')).toBe('free');
    expect(effectivePlanKeyForFeature('grassroots', demo, 'api')).toBe('grassroots');
    expect(effectivePlanKeyForFeature('free', null, 'canvassing')).toBe('free');
  });
});
