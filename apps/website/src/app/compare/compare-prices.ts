/**
 * What pplCRM and each other product cost for the same three lists, shown on the page of one product
 * and, in one table, on the page with every product.
 *
 * Every price is the regular price in US dollars with monthly billing, before tax and without
 * discounts for new customers, read from the maker's own page. pplCRM's own prices come from
 * the billing code. Show a price when the other product is cheaper too. When one price changes,
 * recheck all of them, and those in `pricing/separate-tools-content.ts`, and update both dates
 * (pplcrm-website-claims).
 */
import { CAMPAIGN_ADDON, PLANS_BY_KEY, bracketIndexForSubscribers, priceForQuantity } from '@common';

import { mailchimpStandardPrice } from '../pricing/separate-tools-content';
import type { CompareSlug } from './compare-tools';

export const COMPARE_PRICES_CHECKED_ON = '30 December 2026';

export interface PriceCase {
  readonly contacts: number;
  readonly subscribers: number;
}

/** The same three lists on every page, so that none is chosen to suit us. */
export const PRICE_CASES = [
  { contacts: 1_000, subscribers: 1_000 },
  { contacts: 10_000, subscribers: 2_500 },
  { contacts: 10_000, subscribers: 10_000 },
] as const satisfies readonly PriceCase[];

interface CasePrice {
  readonly price: number;
  readonly plan: string;
  /** The plan in fewer words, for the narrow columns of the table with every product. */
  readonly shortPlan?: string;
}

interface ToolPrices {
  /** What the free plan covers, in a few words. The full answer, with its source, is `free_plan` in `tools/*.ts`. */
  readonly free: string;
  /** One for each of PRICE_CASES, in the same order. */
  readonly prices: readonly [CasePrice, CasePrice, CasePrice];
  /** What the price depends on and what it leaves out. */
  readonly notes: readonly string[];
  readonly sources: readonly { readonly label: string; readonly url: string }[];
}

/** HubSpot sells one Starter seat in the base price. Its calculator gives the price of the extra contacts. */
const HUBSPOT_STARTER_SEAT = 20;
const HUBSPOT_EXTRA_CONTACTS = { upTo3000: 100, upTo10000: 390 } as const;

const PLANNING_CENTER_PLAN = 'People, and Giving for up to 200 donations a month';
const PLANNING_CENTER_GIVING = 32;
const planningCenter: CasePrice = {
  price: PLANNING_CENTER_GIVING,
  plan: PLANNING_CENTER_PLAN,
  shortPlan: 'People and Giving',
};
const TITHELY_CHURCH_MANAGEMENT = 72;

const mailchimp = ({ contacts }: PriceCase): CasePrice => ({
  price: mailchimpStandardPrice(contacts),
  plan: 'Standard',
});

export const TOOL_PRICES: Readonly<Record<CompareSlug, ToolPrices>> = {
  nationbuilder: {
    free: 'No free plan',
    prices: [
      { price: 55, plan: 'Starter' },
      { price: 165, plan: 'Starter' },
      { price: 575, plan: 'Pro' },
    ],
    notes: [
      'NationBuilder counts people with an opted-in email or phone number. In the second row we assume that only the 2,500 subscribers have one.',
      'Starter ends at 5,000 of those contacts. Custom fields, automated emails and turf cutting need Pro, which costs $205, $312 and $575 for these lists.',
    ],
    sources: [{ label: 'NationBuilder pricing', url: 'https://nationbuilder.com/pricing' }],
  },
  mailchimp: {
    free: 'Up to 250 contacts',
    prices: [mailchimp(PRICE_CASES[0]), mailchimp(PRICE_CASES[1]), mailchimp(PRICE_CASES[2])],
    notes: [
      `Mailchimp charges for every contact you store there. If you put only the 2,500 subscribers in Mailchimp, the second price is $${mailchimpStandardPrice(2_500)}.`,
      'Mailchimp also has a cheaper plan, Essentials, and a free plan for up to 250 contacts.',
    ],
    sources: [{ label: 'Mailchimp pricing', url: 'https://mailchimp.com/pricing/marketing/' }],
  },
  hubspot: {
    free: 'Up to 1,000 contacts',
    prices: [
      { price: HUBSPOT_STARTER_SEAT, plan: 'Marketing Hub Starter, 1 user' },
      { price: HUBSPOT_STARTER_SEAT + HUBSPOT_EXTRA_CONTACTS.upTo3000, plan: 'Marketing Hub Starter, 1 user' },
      { price: HUBSPOT_STARTER_SEAT + HUBSPOT_EXTRA_CONTACTS.upTo10000, plan: 'Marketing Hub Starter, 1 user' },
    ],
    notes: [
      `HubSpot charges for the contacts you market to, and $${HUBSPOT_STARTER_SEAT} a month for each extra Starter user. New customers can get a lower price for a limited time.`,
      'The Professional editions cost more. Marketing Hub Professional starts at $890 a month, plus $3,000 once for onboarding.',
    ],
    sources: [
      {
        label: 'HubSpot price calculator',
        url: 'https://www.hubspot.com/pricing/bundle?products=marketing-hub-starter_1',
      },
      { label: 'Marketing Hub pricing', url: 'https://www.hubspot.com/pricing/marketing' },
    ],
  },
  'planning-center': {
    free: 'People records, and a free level of each other product',
    prices: [planningCenter, planningCenter, planningCenter],
    notes: [
      'People is free for any number of people. Giving is free for up to 10 donations a month, then costs $15 to $239 by the number of donations.',
      'Registrations, Check-Ins and Services are separate. Each has a free level, then costs $15 to $239 a month.',
    ],
    sources: [
      { label: 'Planning Center pricing', url: 'https://www.planningcenter.com/pricing' },
      { label: 'Giving pricing', url: 'https://www.planningcenter.com/giving' },
    ],
  },
  breeze: {
    free: 'Giving account only',
    prices: [
      { price: TITHELY_CHURCH_MANAGEMENT, plan: 'Church Management' },
      { price: TITHELY_CHURCH_MANAGEMENT, plan: 'Church Management' },
      { price: TITHELY_CHURCH_MANAGEMENT, plan: 'Church Management' },
    ],
    notes: [
      'Tithely’s price stays the same however many people you store or email.',
      'All Access costs $119 a month and adds a church app, a website and worship tools.',
    ],
    sources: [{ label: 'Tithely pricing', url: 'https://get.tithe.ly/pricing' }],
  },
};

function planPrice(plan: 'grassroots' | 'movement', subscribers: number): number {
  const quantity = bracketIndexForSubscribers(plan, subscribers);
  const price = quantity === null ? null : priceForQuantity(plan, quantity);
  if (price === null) throw new Error(`${plan} has no price for ${subscribers} subscribers`);
  return price;
}

const dollars = (amount: number): string => `$${amount.toLocaleString('en-US')}`;
const people = (count: number): string => count.toLocaleString('en-US');

const listLabel = (list: PriceCase): string =>
  list.contacts === list.subscribers
    ? `${people(list.contacts)} contacts, all subscribed`
    : `${people(list.contacts)} contacts, ${people(list.subscribers)} subscribed`;

export interface PriceRow {
  readonly list: string;
  readonly own: string;
  readonly ownPlan: string;
  readonly other: string;
  readonly otherPlan: string;
}

export function priceRows(slug: CompareSlug): readonly PriceRow[] {
  return PRICE_CASES.map((list, index) => {
    const other = TOOL_PRICES[slug].prices[index];
    if (!other) throw new Error(`${slug} has no price for list ${index}`);
    return {
      list: listLabel(list),
      own: dollars(planPrice('grassroots', list.subscribers)),
      ownPlan: PLANS_BY_KEY.grassroots.name,
      other: dollars(other.price),
      otherPlan: other.plan,
    };
  });
}

interface PriceCell {
  readonly slug: CompareSlug;
  readonly price: string;
  readonly plan: string;
}

export interface AllPricesRow {
  readonly list: string;
  readonly own: string;
  readonly ownPlan: string;
  readonly others: readonly PriceCell[];
}

/** One row for each list, with the price of every product. */
export function allPriceRows(slugs: readonly CompareSlug[]): readonly AllPricesRow[] {
  return PRICE_CASES.map((list, index) => ({
    list: listLabel(list),
    own: dollars(planPrice('grassroots', list.subscribers)),
    ownPlan: PLANS_BY_KEY.grassroots.name,
    others: slugs.map((slug) => {
      const other = TOOL_PRICES[slug].prices[index];
      if (!other) throw new Error(`${slug} has no price for list ${index}`);
      return { slug, price: dollars(other.price), plan: other.shortPlan ?? other.plan };
    }),
  }));
}

/** What pplCRM's Free plan covers, in a few words. */
export const OWN_FREE = `Up to ${people(PLANS_BY_KEY.free.pricing?.brackets[0]?.upTo ?? 0)} subscribers and ${people(PLANS_BY_KEY.free.contacts ?? 0)} contacts`;

/** What pplCRM's prices in the table depend on and leave out. */
export function ownPriceNotes(): readonly string[] {
  const { free } = PLANS_BY_KEY;
  const movement = PRICE_CASES.map((list) => dollars(planPrice('movement', list.subscribers)));
  return [
    `pplCRM charges for email subscribers. The Free plan covers up to ${people(free.contacts ?? 0)} contacts and ${people(free.pricing?.brackets[0]?.upTo ?? 0)} subscribers, without donations, forms or automations.`,
    `The shared inbox needs ${PLANS_BY_KEY.movement.name}: ${movement[0]}, ${movement[1]} and ${movement[2]} for these lists. Canvassing and sign deliveries need the ${CAMPAIGN_ADDON.name}, ${dollars(CAMPAIGN_ADDON.monthlyPrice)} more a month.`,
  ];
}
