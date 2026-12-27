import { describe, expect, it } from 'vitest';

import { effectivePlanKeyForFeature, planAllowsGeocoding } from './plans';

/** Each address lookup is billed to us, so a plan that does not pay for them must not start one. */
describe('what a plan pays for', () => {
  it.each([
    ['movement', true],
    ['enterprise', true],
    ['grassroots', false],
    ['free', false],
    ['a plan that no longer exists', false],
    [null, false],
  ])('looks up addresses on the plan %s: %s', (plan, allowed) => {
    expect(planAllowsGeocoding(plan)).toBe(allowed);
  });

  it('opens every feature in demo mode except the API, which stays with the plan that is paid', () => {
    const demo = new Date('2026-08-01T00:00:00Z');
    expect(effectivePlanKeyForFeature('free', demo, 'canvassing')).not.toBe('free');
    expect(effectivePlanKeyForFeature('free', demo, 'api')).toBe('free');
    expect(effectivePlanKeyForFeature('grassroots', demo, 'api')).toBe('grassroots');
    expect(effectivePlanKeyForFeature('free', null, 'canvassing')).toBe('free');
  });
});
