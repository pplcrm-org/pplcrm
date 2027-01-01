import { describe, it, expect } from 'vitest';
import { HELP_ARTICLES } from '../help/help-content';
import type { GatedFeature, PlanFeature } from './plans';
import {
  annualPriceForQuantity,
  bracketForQuantity,
  cadenceLabel,
  monthlyEquivalentUsd,
  ANNUAL_MONTHS_FREE,
  ANNUAL_PRICE_MULTIPLIER,
  bracketIndexForSubscribers,
  effectivePlanKey,
  emailCapForQuantity,
  getPlanDef,
  INBOX_PURGE_DELAY_DAYS,
  maxQuantity,
  planAllowsCompanyLookup,
  planAllowsFeature,
  DEMO_MODE_EFFECTIVE_PLAN,
  planDisplayName,
  priceForQuantity,
  priceLabelAt,
  subscriberCapForQuantity,
  CAMPAIGN_ADDON,
  campaignAddonIsOn,
  EXTRA_SEAT_MONTHLY_PRICE,
  extraSeatPriceLabel,
  isCampaignAddonFeature,
  isPlanOrAddonFeature,
  staffSeatLimit,
  workspaceAllowsFeature,
  GB,
  GATED_FEATURES,
  PLANS_BY_KEY,
  PURCHASABLE_PLAN_KEYS,
  startingPriceLabel,
  startingPriceUsd,
} from './plans';

describe('bracketIndexForSubscribers', () => {
  it('free: boundaries at the tier max', () => {
    expect(bracketIndexForSubscribers('free', 0)).toBe(1);
    expect(bracketIndexForSubscribers('free', 1_000)).toBe(1);
    expect(bracketIndexForSubscribers('free', 1_001)).toBeNull();
  });

  it('grassroots: bracket boundaries including the tier max', () => {
    expect(bracketIndexForSubscribers('grassroots', 0)).toBe(1);
    expect(bracketIndexForSubscribers('grassroots', 1_000)).toBe(1);
    expect(bracketIndexForSubscribers('grassroots', 1_001)).toBe(2);
    expect(bracketIndexForSubscribers('grassroots', 2_500)).toBe(2);
    expect(bracketIndexForSubscribers('grassroots', 2_501)).toBe(3);
    expect(bracketIndexForSubscribers('grassroots', 25_000)).toBe(7);
    expect(bracketIndexForSubscribers('grassroots', 25_001)).toBe(8);
    expect(bracketIndexForSubscribers('grassroots', 100_000)).toBe(10);
    expect(bracketIndexForSubscribers('grassroots', 100_001)).toBeNull();
  });

  it('movement: bracket boundaries including the piecewise step change at 25,000', () => {
    expect(bracketIndexForSubscribers('movement', 1_000)).toBe(1);
    expect(bracketIndexForSubscribers('movement', 25_000)).toBe(7);
    expect(bracketIndexForSubscribers('movement', 25_001)).toBe(8);
    expect(bracketIndexForSubscribers('movement', 200_000)).toBe(11);
    expect(bracketIndexForSubscribers('movement', 200_001)).toBeNull();
  });

  it('enterprise: has no bracket ladder, always null', () => {
    expect(bracketIndexForSubscribers('enterprise', 100)).toBeNull();
  });
});

describe('priceForQuantity', () => {
  it('grassroots spot checks, including the piecewise step change', () => {
    expect(priceForQuantity('grassroots', 1)).toBe(29);
    expect(priceForQuantity('grassroots', 2)).toBe(49);
    expect(priceForQuantity('grassroots', 7)).toBe(149); // last +$20 bracket
    expect(priceForQuantity('grassroots', 8)).toBe(239); // first +$90 bracket
    expect(priceForQuantity('grassroots', 10)).toBe(419);
  });

  it('movement spot checks, including the piecewise step change', () => {
    expect(priceForQuantity('movement', 1)).toBe(89);
    expect(priceForQuantity('movement', 7)).toBe(269); // last +$30 bracket
    expect(priceForQuantity('movement', 8)).toBe(399); // first +$130 bracket
    expect(priceForQuantity('movement', 10)).toBe(659);
    expect(priceForQuantity('movement', 11)).toBe(1_099);
  });
});

describe('annual pricing', () => {
  it('is exactly 10× monthly ("2 months free") at every bracket of both paid tiers', () => {
    expect(ANNUAL_PRICE_MULTIPLIER).toBe(12 - ANNUAL_MONTHS_FREE);
    for (const key of PURCHASABLE_PLAN_KEYS) {
      const pricing = PLANS_BY_KEY[key].pricing;
      if (!pricing) throw new Error(`expected pricing for ${key}`);
      pricing.brackets.forEach((bracket, i) => {
        expect(annualPriceForQuantity(key, i + 1)).toBe(bracket.price * 10);
      });
    }
  });

  it('annual spot checks: Grassroots $290/yr and Movement $890/yr at the first bracket', () => {
    expect(annualPriceForQuantity('grassroots', 1)).toBe(290);
    expect(annualPriceForQuantity('movement', 1)).toBe(890);
    expect(annualPriceForQuantity('movement', 11)).toBe(10_990);
  });

  it('monthlyEquivalentUsd rounds the annual total to the nearest whole dollar', () => {
    expect(monthlyEquivalentUsd(290)).toBe(24); // 24.17 → 24
    expect(monthlyEquivalentUsd(550)).toBe(46); // 45.83 → 46
    expect(monthlyEquivalentUsd(690)).toBe(58); // 57.50 → 58
    expect(monthlyEquivalentUsd(1810)).toBe(151); // 150.83 → 151
    expect(monthlyEquivalentUsd(0)).toBe(0);
  });
});

describe('cadenceLabel', () => {
  it('paid plans switch cadence with the billing interval', () => {
    expect(cadenceLabel(PLANS_BY_KEY.grassroots, 'month')).toBe('per month');
    expect(cadenceLabel(PLANS_BY_KEY.grassroots, 'year')).toBe('per month, billed annually');
    expect(cadenceLabel(PLANS_BY_KEY.movement, 'year')).toBe('per month, billed annually');
  });

  it('non-purchasable plans keep their static cadence on either interval', () => {
    expect(cadenceLabel(PLANS_BY_KEY.free, 'year')).toBe('forever');
    expect(cadenceLabel(PLANS_BY_KEY.enterprise, 'year')).toBe('contact us');
  });
});

describe('emailCapForQuantity', () => {
  it('is 6x the subscriber cap on Grassroots and 8x on Movement', () => {
    expect(emailCapForQuantity('grassroots', 1)).toBe(1_000 * 6);
    expect(emailCapForQuantity('movement', 6)).toBe(20_000 * 8);
  });

  it('is 2x the subscriber cap on free', () => {
    expect(emailCapForQuantity('free', 1)).toBe(1_000 * 2);
  });
});

describe('startingPriceLabel', () => {
  it('labels each displayed plan', () => {
    expect(startingPriceLabel(PLANS_BY_KEY.free)).toBe('$0');
    expect(startingPriceLabel(PLANS_BY_KEY.grassroots)).toBe('From $29');
    expect(startingPriceLabel(PLANS_BY_KEY.movement)).toBe('From $89');
    expect(startingPriceLabel(PLANS_BY_KEY.enterprise)).toBe('Custom');
  });

  it('shows the rounded monthly-equivalent of the annual price on the year interval', () => {
    expect(startingPriceLabel(PLANS_BY_KEY.grassroots, 'year')).toBe('From $24');
    expect(startingPriceLabel(PLANS_BY_KEY.movement, 'year')).toBe('From $74');
    expect(startingPriceLabel(PLANS_BY_KEY.free, 'year')).toBe('$0');
    expect(startingPriceLabel(PLANS_BY_KEY.enterprise, 'year')).toBe('Custom');
  });
});

describe('priceLabelAt', () => {
  it('returns the live price within the ladder', () => {
    expect(priceLabelAt(PLANS_BY_KEY.grassroots, 10_000)).toBe('$89');
    expect(priceLabelAt(PLANS_BY_KEY.movement, 100_000)).toBe('$659');
    expect(priceLabelAt(PLANS_BY_KEY.movement, 200_000)).toBe('$1,099');
  });

  it('returns "Contact us" past the tier max', () => {
    expect(priceLabelAt(PLANS_BY_KEY.grassroots, 100_001)).toBe('Contact us');
    expect(priceLabelAt(PLANS_BY_KEY.movement, 200_001)).toBe('Contact us');
  });

  it('returns "Custom" for enterprise regardless of count', () => {
    expect(priceLabelAt(PLANS_BY_KEY.enterprise, 5)).toBe('Custom');
  });

  it('year interval shows the rounded monthly-equivalent of the annual price', () => {
    expect(priceLabelAt(PLANS_BY_KEY.grassroots, 10_000, 'year')).toBe('$74'); // $890/yr
    expect(priceLabelAt(PLANS_BY_KEY.grassroots, 5_000, 'year')).toBe('$58'); // $690/yr
    expect(priceLabelAt(PLANS_BY_KEY.movement, 100_000, 'year')).toBe('$549'); // $5,650/yr
    expect(priceLabelAt(PLANS_BY_KEY.grassroots, 100_001, 'year')).toBe('Contact us');
  });
});

describe('getPlanDef legacy alias resolution', () => {
  it('resolves the retired representative key to movement, case-insensitively', () => {
    expect(getPlanDef('Representative')?.key).toBe('movement');
    expect(getPlanDef('representative')?.key).toBe('movement');
  });

  it('resolves the renamed starter key to free, case-insensitively', () => {
    expect(getPlanDef('starter')?.key).toBe('free');
    expect(getPlanDef('STARTER')?.key).toBe('free');
  });

  it('still resolves current keys directly', () => {
    expect(getPlanDef('movement')?.key).toBe('movement');
    expect(getPlanDef('grassroots')?.key).toBe('grassroots');
  });
});

const ALL_FEATURES = Object.keys(GATED_FEATURES) as GatedFeature[];
const PLAN_FEATURES = ALL_FEATURES.filter(
  (feature): feature is PlanFeature => !isCampaignAddonFeature(feature) && !isPlanOrAddonFeature(feature),
);

describe('the Campaign add-on', () => {
  const allows = (plan: string, campaignAddon: boolean, feature: GatedFeature): boolean =>
    workspaceAllowsFeature({ plan, demoModeAt: null, campaignAddon }, feature);

  it('opens the field tools on either paid plan, and only there', () => {
    const fieldTools = ALL_FEATURES.filter(isCampaignAddonFeature);
    expect(fieldTools.sort()).toEqual(['canvassing', 'companions', 'deliveries']);
    for (const feature of fieldTools) {
      expect(['free', 'grassroots', 'movement'].map((plan) => allows(plan, true, feature))).toEqual([
        false,
        true,
        true,
      ]);
      expect(['free', 'grassroots', 'movement'].map((plan) => allows(plan, false, feature))).toEqual([
        false,
        false,
        false,
      ]);
      expect(allows('enterprise', false, feature)).toBe(true);
    }
  });

  it('opens boundary maps on Grassroots, which Movement includes by itself', () => {
    const plans = ['free', 'grassroots', 'movement', 'enterprise'];
    expect(plans.map((plan) => allows(plan, false, 'boundaryMaps'))).toEqual([false, false, true, true]);
    expect(plans.map((plan) => allows(plan, true, 'boundaryMaps'))).toEqual([false, true, true, true]);
  });

  it('opens nothing else', () => {
    expect(allows('grassroots', true, 'inbox')).toBe(false);
  });

  it('is on while Stripe retries a payment, and off once it has ended', () => {
    expect(['active', 'trialing', 'past_due'].map(campaignAddonIsOn)).toEqual([true, true, true]);
    expect(['canceled', 'unpaid', 'incomplete', null, undefined].map(campaignAddonIsOn)).toEqual(Array(5).fill(false));
  });
});

describe('staffSeatLimit', () => {
  const limit = (plan: string | null, campaignAddon = false, extraSeats = 0) =>
    staffSeatLimit(plan, { campaignAddon, extraSeats });

  it('adds the seats of the add-on and the bought ones to those of the plan', () => {
    expect(limit('grassroots')).toBe(3);
    expect(limit('grassroots', true)).toBe(3 + CAMPAIGN_ADDON.seats);
    expect(limit('movement')).toBe(5);
    expect(limit('movement', true, 2)).toBe(12);
    expect(limit('enterprise')).toBeNull();
  });

  it('ignores both where they cannot be bought', () => {
    expect(limit('grassroots', false, 4)).toBe(3);
    expect(limit('free', true, 4)).toBe(PLANS_BY_KEY.free.seats);
    expect(limit(null, true, 4)).toBe(PLANS_BY_KEY.free.seats);
  });

  it('prices extra seats like the plan: ten months for a year', () => {
    expect(extraSeatPriceLabel(1, 'month')).toBe(`$${EXTRA_SEAT_MONTHLY_PRICE} a month`);
    expect(extraSeatPriceLabel(3, 'year')).toBe('$600 a year');
  });
});

describe('planAllowsFeature', () => {
  it('gates Grassroots-tier features off the free plan', () => {
    expect(planAllowsFeature('free', 'forms')).toBe(false);
    expect(planAllowsFeature('grassroots', 'forms')).toBe(true);
    expect(planAllowsFeature('movement', 'lists')).toBe(true);
  });

  it('gates the shared inbox off free and grassroots', () => {
    expect(planAllowsFeature('free', 'inbox')).toBe(false);
    expect(planAllowsFeature('grassroots', 'inbox')).toBe(false);
    expect(planAllowsFeature('movement', 'inbox')).toBe(true);
    expect(planAllowsFeature('enterprise', 'inbox')).toBe(true);
  });

  it('treats unknown/missing plan values as free (fail closed)', () => {
    expect(planAllowsFeature(null, 'forms')).toBe(false);
    expect(planAllowsFeature('mystery-tier', 'forms')).toBe(false);
  });

  it('resolves legacy aliases before gating', () => {
    expect(planAllowsFeature('representative', 'inbox')).toBe(true); // retired key → movement
    expect(planAllowsFeature('starter', 'forms')).toBe(false); // renamed key → free
  });

  it('is self-consistent: every gated feature unlocks at its own minPlan and not on free', () => {
    for (const feature of PLAN_FEATURES) {
      const { minPlan } = GATED_FEATURES[feature];
      expect(planAllowsFeature(minPlan, feature)).toBe(true);
      expect(planAllowsFeature('free', feature)).toBe(false); // nothing gated is free-tier
    }
  });
});

describe('effectivePlanKey', () => {
  it('resolves a demo workspace to the demo gating tier regardless of the stored plan', () => {
    expect(effectivePlanKey('free', new Date())).toBe(DEMO_MODE_EFFECTIVE_PLAN);
    expect(effectivePlanKey(null, new Date())).toBe(DEMO_MODE_EFFECTIVE_PLAN);
    expect(effectivePlanKey('grassroots', '2026-08-10T00:00:00Z')).toBe(DEMO_MODE_EFFECTIVE_PLAN);
  });

  it('the demo gating tier unlocks every gated feature — that is the point of the override', () => {
    for (const feature of Object.keys(GATED_FEATURES) as GatedFeature[]) {
      if (feature === 'api') continue; // DEMO_EXCLUDED_FEATURES
      expect(workspaceAllowsFeature({ plan: 'free', demoModeAt: new Date(), campaignAddon: false }, feature)).toBe(
        true,
      );
    }
  });

  it('falls back to the stored plan outside demo mode, failing closed on unknown values', () => {
    expect(effectivePlanKey('movement', null)).toBe('movement');
    expect(effectivePlanKey('grassroots', undefined)).toBe('grassroots');
    expect(effectivePlanKey('mystery-tier', null)).toBe('free');
    expect(effectivePlanKey(null, null)).toBe('free');
  });

  it('resolves legacy aliases the same way getPlanDef does', () => {
    expect(effectivePlanKey('starter', null)).toBe('free');
    expect(effectivePlanKey('representative', null)).toBe('movement');
  });
});

// G5-11: the billing page prints these labels unchanged, and nothing in the product backs a number.
describe('plan labels', () => {
  it('state no number of integrations', () => {
    const labels = [...Object.values(PLANS_BY_KEY).flatMap((plan) => plan.features), ...CAMPAIGN_ADDON.features];
    expect(labels.filter((label) => /\d.*integration/i.test(label))).toEqual([]);
  });
});

describe('getPlanDef / planDisplayName edge cases', () => {
  it('returns undefined for missing or unknown plan values', () => {
    expect(getPlanDef(null)).toBeUndefined();
    expect(getPlanDef(undefined)).toBeUndefined();
    expect(getPlanDef('')).toBeUndefined();
    expect(getPlanDef('mystery-tier')).toBeUndefined();
  });

  it('planDisplayName uses the definition name, echoes unknown values, and defaults to Free', () => {
    expect(planDisplayName('grassroots')).toBe(PLANS_BY_KEY.grassroots.name);
    expect(planDisplayName('mystery-tier')).toBe('mystery-tier');
    expect(planDisplayName(null)).toBe('Free');
  });
});

describe('quantity ladder helpers', () => {
  it('maxQuantity equals the bracket count for laddered plans and Infinity for enterprise', () => {
    for (const key of PURCHASABLE_PLAN_KEYS) {
      const pricing = PLANS_BY_KEY[key].pricing;
      if (!pricing) throw new Error(`expected pricing for purchasable plan ${key}`);
      expect(maxQuantity(key)).toBe(pricing.brackets.length);
    }
    expect(maxQuantity('enterprise')).toBe(Infinity);
  });

  it('bracketForQuantity clamps out-of-range quantities into the ladder', () => {
    const pricing = PLANS_BY_KEY.grassroots.pricing;
    if (!pricing) throw new Error('expected grassroots pricing');
    const first = pricing.brackets[0];
    const last = pricing.brackets[pricing.brackets.length - 1];

    expect(bracketForQuantity('grassroots', 0)).toEqual(first);
    expect(bracketForQuantity('grassroots', -5)).toEqual(first);
    expect(bracketForQuantity('grassroots', pricing.brackets.length + 99)).toEqual(last);
  });

  it('bracketForQuantity throws for the ladderless enterprise plan', () => {
    expect(() => bracketForQuantity('enterprise', 1)).toThrow(/no pricing ladder/);
  });

  it('subscriberCapForQuantity matches the bracket upTo across every purchasable quantity', () => {
    for (const key of PURCHASABLE_PLAN_KEYS) {
      const pricing = PLANS_BY_KEY[key].pricing;
      if (!pricing) throw new Error(`expected pricing for ${key}`);
      pricing.brackets.forEach((bracket, i) => {
        expect(subscriberCapForQuantity(key, i + 1)).toBe(bracket.upTo);
        expect(priceForQuantity(key, i + 1)).toBe(bracket.price);
      });
    }
  });
});

describe('startingPriceUsd', () => {
  it('is 0 for free, the first bracket price for paid tiers, and null for enterprise', () => {
    expect(startingPriceUsd(PLANS_BY_KEY.free)).toBe(0);
    for (const key of PURCHASABLE_PLAN_KEYS) {
      const pricing = PLANS_BY_KEY[key].pricing;
      if (!pricing) throw new Error(`expected pricing for ${key}`);
      expect(startingPriceUsd(PLANS_BY_KEY[key])).toBe(pricing.brackets[0]?.price);
    }
    expect(startingPriceUsd(PLANS_BY_KEY.enterprise)).toBeNull();
  });

  it('agrees with startingPriceLabel for every plan', () => {
    for (const plan of Object.values(PLANS_BY_KEY)) {
      const usd = startingPriceUsd(plan);
      const label = startingPriceLabel(plan);
      if (usd === null) expect(label).toBe('Custom');
      else if (usd === 0) expect(label).toBe('$0');
      else expect(label).toBe(`From $${usd}`);
    }
  });
});

describe('planAllowsCompanyLookup', () => {
  it('includes paid Google company lookups from Movement up, and fails closed on unknown plans', () => {
    expect(planAllowsCompanyLookup('free')).toBe(false);
    expect(planAllowsCompanyLookup('grassroots')).toBe(false);
    expect(planAllowsCompanyLookup('movement')).toBe(true);
    expect(planAllowsCompanyLookup('enterprise')).toBe(true);
    expect(planAllowsCompanyLookup(null)).toBe(false);
    expect(planAllowsCompanyLookup('mystery-tier')).toBe(false);
  });
});

describe('the limits that are enforced', () => {
  it('are the ones the plan cards state', () => {
    for (const key of ['free', 'grassroots', 'movement'] as const) {
      const plan = PLANS_BY_KEY[key];
      const bullets = plan.features.join('\n');
      expect(bullets, key).toContain(`${Number(plan.storageBytes) / GB} GB`);
      expect(bullets, key).toMatch(new RegExp(`\\b${plan.seats} staff seats`));
    }
    expect(PLANS_BY_KEY.movement.features.join('\n')).toContain(
      `${PLANS_BY_KEY.movement.addressLookups} address lookups a month`,
    );
    const addon = CAMPAIGN_ADDON.features.join('\n');
    expect(addon).toContain(`${CAMPAIGN_ADDON.seats} more staff seats`);
    expect(addon).toContain(CAMPAIGN_ADDON.addressLookups.toLocaleString('en-US'));
  });

  it('keep synced mail after a downgrade for as long as the Help Center states', () => {
    expect(JSON.stringify(HELP_ARTICLES)).toContain(`deletion ${INBOX_PURGE_DELAY_DAYS} days after the downgrade`);
  });
});
