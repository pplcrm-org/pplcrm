import type { BillingInterval } from '@common';

import type { CompareSlug } from './compare-tools';

/**
 * What other companies charge. The only place on the site with their prices: the savings table on
 * /pricing and every comparison page read them from here, so two pages can't disagree.
 *
 * Every figure is the regular month-to-month price in US dollars, before tax and discounts, read from
 * the vendor's own pricing page on its date in PRICES_CHECKED_ON. When one changes, recheck that vendor
 * and move its date (pplcrm-website-claims). Never fill in a size that a vendor doesn't publish: leave it out,
 * and the pages say to ask the vendor.
 */
export const PRICES_CHECKED_ON: Readonly<Record<CompareSlug, string>> = {
  nationbuilder: '30 December 2026',
  hubspot: '30 December 2026',
  mailchimp: '31 December 2026',
  'planning-center': '31 December 2026',
  breeze: '31 December 2026',
  ecanvasser: '31 December 2026',
  'help-scout': '31 December 2026',
};

interface PriceStep {
  readonly upTo: number;
  readonly price: number;
}

/** The price of the step a count falls in, or null when the vendor publishes no price for it. */
function stepPrice(steps: readonly PriceStep[], count: number): number | null {
  return steps.find((step) => count <= step.upTo)?.price ?? null;
}

/** Mailchimp Standard, by stored contacts. Unsubscribed and never-subscribed contacts count too. */
const MAILCHIMP_STANDARD: readonly PriceStep[] = [
  { upTo: 500, price: 20 },
  { upTo: 1_500, price: 45 },
  { upTo: 2_500, price: 60 },
  { upTo: 5_000, price: 100 },
  { upTo: 10_000, price: 135 },
  { upTo: 15_000, price: 230 },
  { upTo: 20_000, price: 285 },
  { upTo: 25_000, price: 310 },
  { upTo: 30_000, price: 340 },
  { upTo: 40_000, price: 410 },
  { upTo: 50_000, price: 450 },
  { upTo: 75_000, price: 630 },
  { upTo: 100_000, price: 800 },
];

/** Ecanvasser, by contacts or houses, whichever is more. */
const ECANVASSER_CORE: readonly PriceStep[] = [
  { upTo: 2_500, price: 99 },
  { upTo: 20_000, price: 199 },
  { upTo: 50_000, price: 299 },
];
const ECANVASSER_PRO: readonly PriceStep[] = [
  { upTo: 250_000, price: 599 },
  { upTo: 500_000, price: 799 },
  { upTo: 1_000_000, price: 1_299 },
];
/** A year of Ecanvasser paid up front costs ten months. */
export const ECANVASSER_ANNUAL_MONTHS = 10;

/** What Help Scout Standard charges for each user for a month, whatever the size of the list. */
const HELP_SCOUT_STANDARD_USER: Readonly<Record<BillingInterval, number>> = { month: 30, year: 25 };

export function mailchimpStandardPrice(contacts: number): number | null {
  return stepPrice(MAILCHIMP_STANDARD, contacts);
}

/** The cheapest Ecanvasser plan for a list, by the month. */
export function ecanvasserPrice(contacts: number): { readonly plan: 'Core' | 'Pro'; readonly price: number | null } {
  const core = stepPrice(ECANVASSER_CORE, contacts);
  return core === null ? { plan: 'Pro', price: stepPrice(ECANVASSER_PRO, contacts) } : { plan: 'Core', price: core };
}

export function helpScoutStandardPrice(users: number, interval: BillingInterval): number {
  return HELP_SCOUT_STANDARD_USER[interval] * users;
}

/** The longest list that both Mailchimp Standard and Ecanvasser publish a price for. */
export const MAX_PUBLISHED_CONTACTS = 100_000;

/** NationBuilder, by people with an opted-in email or phone number. Starter ends at 5,000 of them. */
export const NATIONBUILDER_PRICES = {
  starter: { upTo1000: 55, upTo2500: 165 },
  pro: { upTo1000: 205, upTo2500: 312, upTo10000: 575 },
} as const;

/** HubSpot sells one Starter seat in the base price. Its calculator gives the price of the extra contacts. */
export const HUBSPOT_PRICES = {
  starterSeat: 20,
  extraContactsUpTo3000: 100,
  extraContactsUpTo10000: 390,
  professional: 890,
  professionalOnboarding: 3_000,
} as const;

/** Planning Center Giving for up to 200 donations a month. People is free. */
export const PLANNING_CENTER_GIVING = 32;
export const TITHELY_PRICES = { churchManagement: 72, allAccess: 119 } as const;

/** Where the prices of the savings table on /pricing come from. */
export const SEPARATE_TOOL_SOURCES = [
  { name: 'Mailchimp', url: 'https://mailchimp.com/pricing/marketing/' },
  { name: 'Ecanvasser', url: 'https://www.ecanvasser.com/pricing' },
  { name: 'Help Scout', url: 'https://www.helpscout.com/pricing/' },
] as const;
