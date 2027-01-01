import { describe, expect, it } from 'vitest';

import { PLANS_BY_KEY, workspaceAllowsFeature } from '@common';

import {
  MAX_PUBLISHED_CONTACTS,
  ecanvasserPrice,
  helpScoutStandardPrice,
  mailchimpStandardPrice,
} from '../compare/vendor-prices';
import { fitsFree, ownCosts, planFor, planPrice, separateToolCosts, sumOf } from './price-math';
import type { CostQuestion, Needs } from './price-math';

const NEWSLETTERS: Needs = { newsletters: true, inbox: false, campaign: false };
const INBOX: Needs = { ...NEWSLETTERS, inbox: true };
const CAMPAIGN: Needs = { ...NEWSLETTERS, campaign: true };
const EVERYTHING: Needs = { newsletters: true, inbox: true, campaign: true };

/** The example of the original brief: every contact in Mailchimp, and campaign tools all year. */
const ask = (needs: Needs, changes: Partial<CostQuestion> = {}): CostQuestion => ({
  contacts: 10_000,
  subscribers: 2_500,
  interval: 'month',
  needs,
  campaignMonths: 12,
  inboxUsers: 3,
  mailchimpContacts: 'everyone',
  ...changes,
});

function costs(question: CostQuestion, column: 'perMonth' | 'perYear' = 'perMonth'): (number | null)[] {
  const own = ownCosts(question);
  return [own && sumOf(own, column), sumOf(separateToolCosts(question), column)];
}
function savings(question: CostQuestion): number | null {
  const [own, tools] = costs(question, 'perYear');
  return own == null || tools == null ? null : tools - own;
}

describe('the price of a plan', () => {
  it.each([
    [0, 29],
    [1_000, 29],
    [1_001, 49],
    [2_500, 49],
    [2_501, 69],
    [100_000, 419],
  ])('for %i subscribers on Grassroots is $%i, as at checkout', (subscribers, price) => {
    expect(planPrice('grassroots', subscribers, 'month')?.perMonth).toBe(price);
  });

  it('ends where the plan ends', () => {
    expect(planPrice('grassroots', 100_001, 'month')).toBeNull();
    expect(planFor(100_000, false)).toBe('grassroots');
    expect(planFor(100_001, false)).toBe('movement');
    expect(planFor(200_000, true)).toBe('movement');
    expect(planFor(200_001, false)).toBeNull();
    expect(ownCosts(ask(NEWSLETTERS, { subscribers: 200_001 }))).toBeNull();
  });

  it('is ten months for a year paid up front', () => {
    expect(planPrice('grassroots', 2_500, 'month')?.perYear).toBe(588);
    expect(planPrice('grassroots', 2_500, 'year')?.perYear).toBe(490);
  });

  it('knows on both sides of its limits whether a list fits on Free', () => {
    expect(fitsFree(10_000, 1_000)).toBe(true);
    expect(fitsFree(10_001, 1_000)).toBe(false);
    expect(fitsFree(10_000, 1_001)).toBe(false);
    expect(fitsFree(0, 0)).toBe(true);
  });
});

describe('what a campaign adds', () => {
  it('is the add-on for its months, on top of a year of the plan', () => {
    const lines = ownCosts(ask(CAMPAIGN, { campaignMonths: 3 })) ?? [];
    expect(lines.map((line) => [line.name, line.months, line.perYear])).toEqual([
      ['Grassroots', 12, 588],
      ['Campaign add-on', 3, 297],
    ]);
    expect(sumOf(lines, 'perYear')).toBe(885);
  });

  it('costs the same when the plan is billed yearly', () => {
    const lines = ownCosts(ask(CAMPAIGN, { campaignMonths: 3, interval: 'year' })) ?? [];
    expect(lines.map((line) => line.perYear)).toEqual([490, 297]);
  });

  it.each([1, 12])('counts Ecanvasser for the same %i months', (campaignMonths) => {
    const canvassing = separateToolCosts(ask(CAMPAIGN, { campaignMonths })).at(-1);
    expect(canvassing?.perYear).toBe(199 * campaignMonths);
  });
});

describe('extra staff in the shared inbox', () => {
  const extra = (changes: Partial<CostQuestion>, needs = INBOX): number | undefined =>
    ownCosts(ask(needs, changes))?.find((line) => line.name.includes('extra staff'))?.perYear ?? undefined;

  it('are charged past the five that Movement includes', () => {
    expect(extra({ inboxUsers: 5 })).toBeUndefined();
    expect(extra({ inboxUsers: 6 })).toBe(240);
    expect(extra({ inboxUsers: 6, interval: 'year' })).toBe(200);
  });

  it('are covered by the add-on only when it stays all year', () => {
    expect(extra({ inboxUsers: 10 }, EVERYTHING)).toBeUndefined();
    expect(extra({ inboxUsers: 11 }, EVERYTHING)).toBe(240);
    expect(extra({ inboxUsers: 10, campaignMonths: 3 }, EVERYTHING)).toBe(5 * 240);
  });
});

describe('the savings against separate tools', () => {
  it('are the ones in the example', () => {
    const needs = [NEWSLETTERS, INBOX, CAMPAIGN, EVERYTHING];
    expect(needs.map((need) => [...costs(ask(need)), savings(ask(need))])).toEqual([
      [49, 135, 1_032],
      [119, 225, 1_272],
      [148, 334, 2_232],
      [218, 424, 2_472],
    ]);
  });

  it('are smaller when only the subscribers are in Mailchimp', () => {
    expect(savings(ask(NEWSLETTERS, { mailchimpContacts: 'subscribers' }))).toBe((60 - 49) * 12);
    // Ecanvasser still needs every contact.
    expect(separateToolCosts(ask(CAMPAIGN, { mailchimpContacts: 'subscribers' })).map((line) => line.perMonth)).toEqual(
      [60, 199],
    );
  });

  it('are negative when the other tools are cheaper', () => {
    expect(savings(ask(NEWSLETTERS, { subscribers: 500, mailchimpContacts: 'subscribers' }))).toBe((20 - 29) * 12);
  });

  it('use the annual prices that other companies publish, where those cost less', () => {
    const perYear = (campaignMonths: number): (number | null)[] =>
      separateToolCosts(ask(EVERYTHING, { interval: 'year', campaignMonths })).map((line) => line.perYear);
    // Mailchimp has none, Help Scout is $25 a user, and a year of Ecanvasser costs ten months.
    expect(perYear(10)).toEqual([135 * 12, 25 * 3 * 12, 1_990]);
    expect(perYear(11).map((amount) => Math.round(amount ?? 0))).toEqual([1_620, 900, 1_990]);
    expect(perYear(9).at(-1)).toBe(199 * 9);
  });

  it('count only the tools that are needed', () => {
    const inboxOnly = { newsletters: false, inbox: true, campaign: false };
    expect(separateToolCosts(ask(inboxOnly)).map((line) => line.name)).toEqual(['Help Scout Standard, 3 users']);
    const nothing = { newsletters: false, inbox: false, campaign: false };
    expect(costs(ask(nothing))).toEqual([0, 0]);
  });

  it('are unknown where a company publishes no price', () => {
    expect(savings(ask(CAMPAIGN, { contacts: 100_000 }))).not.toBeNull();
    expect(savings(ask(CAMPAIGN, { contacts: 100_001 }))).toBeNull();
    // A need without that company keeps its savings.
    expect(savings(ask(INBOX, { contacts: 2_000_000, mailchimpContacts: 'subscribers' }))).toBe((150 - 119) * 12);
  });

  it('are added up in the amounts on screen', () => {
    const lines = ownCosts(ask(CAMPAIGN, { campaignMonths: 1 })) ?? [];
    const shown = (usd: number): number => Math.round(usd * 1.37);
    expect(sumOf(lines, 'perYear', shown)).toBe(shown(588) + shown(99));
  });
});

describe('the prices of other companies', () => {
  it('change after the last contact of a step', () => {
    expect([2_500, 2_501].map(mailchimpStandardPrice)).toEqual([60, 100]);
    expect([20_000, 20_001].map((count) => ecanvasserPrice(count).price)).toEqual([199, 299]);
    expect([50_000, 50_001, 1_000_000, 1_000_001].map(ecanvasserPrice)).toEqual([
      { plan: 'Core', price: 299 },
      { plan: 'Pro', price: 599 },
      { plan: 'Pro', price: 1_299 },
      { plan: 'Pro', price: null },
    ]);
    expect([helpScoutStandardPrice(3, 'month'), helpScoutStandardPrice(3, 'year')]).toEqual([90, 75]);
  });

  it('stop at the longest list that has a published price', () => {
    expect(mailchimpStandardPrice(MAX_PUBLISHED_CONTACTS)).toBe(800);
    expect(mailchimpStandardPrice(MAX_PUBLISHED_CONTACTS + 1)).toBeNull();
    expect(ecanvasserPrice(MAX_PUBLISHED_CONTACTS).price).not.toBeNull();
  });
});

it('compares with plans that include each job, for any number of contacts', () => {
  const has = (plan: string, campaignAddon: boolean, feature: 'inbox' | 'canvassing' | 'automations'): boolean =>
    workspaceAllowsFeature({ plan, demoModeAt: null, campaignAddon }, feature);
  expect(has('grassroots', false, 'automations')).toBe(true);
  expect(has('grassroots', false, 'inbox')).toBe(false);
  expect(has('movement', false, 'inbox')).toBe(true);
  expect(has('grassroots', true, 'canvassing')).toBe(true);
  expect(PLANS_BY_KEY.grassroots.contacts).toBeNull();
  expect(PLANS_BY_KEY.movement.contacts).toBeNull();
});
