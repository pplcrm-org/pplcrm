import { describe, expect, it } from 'vitest';

import { PLANS_BY_KEY, workspaceAllowsFeature } from '@common';

import { needRows } from './separate-tools-content';

describe('what each job costs with pplCRM and with separate tools', () => {
  it('charges pplCRM by subscribers and the other tools by contacts', () => {
    const rows = needRows(7_000, 40_000);
    expect(rows.map((row) => [row.pplcrm, row.toolsPrice, row.toolsPriceSubscribersOnly])).toEqual([
      [89, 410, 135],
      [179, 500, 225],
      [188, 709, 434],
      [278, 799, 524],
    ]);
  });

  it('has no price where the plan ends', () => {
    expect(needRows(50_000, 50_000).every((row) => row.pplcrm !== null)).toBe(true);
  });

  it('names a plan for each job that includes it', () => {
    const has = (plan: string, campaignAddon: boolean, feature: 'inbox' | 'canvassing' | 'automations') =>
      workspaceAllowsFeature({ plan, demoModeAt: null, campaignAddon }, feature);
    expect(needRows(1_000, 2_500).map((row) => row.plan)).toEqual([
      'Grassroots',
      'Movement',
      'Grassroots + Campaign add-on',
      'Movement + Campaign add-on',
    ]);
    expect(has('grassroots', false, 'automations')).toBe(true);
    expect(has('movement', false, 'inbox')).toBe(true);
    expect(has('grassroots', true, 'canvassing')).toBe(true);
    expect(PLANS_BY_KEY.movement.seats).toBeGreaterThanOrEqual(3);
  });
});
