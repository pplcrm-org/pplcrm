import { CAMPAIGN_ADDON, PLANS_BY_KEY, bracketIndexForSubscribers, priceForQuantity } from '@common';

/**
 * What the shared inbox, newsletters and canvassing cost when they are bought from separate
 * companies. Every vendor figure is the regular month-to-month price in US dollars, read from
 * that vendor's own pricing page on PRICES_CHECKED_ON. When one changes, recheck all of them, and
 * those in `compare/compare-prices.ts`, and update both dates (pplcrm-website-claims).
 */
export const PRICES_CHECKED_ON = '30 December 2026';

interface PriceStep {
  readonly upTo: number;
  readonly price: number;
}

/** Mailchimp Standard, by contacts. Unsubscribed and never-subscribed contacts count too. */
const MAILCHIMP: readonly PriceStep[] = [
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
];

/** Ecanvasser Core, by contacts or houses, whichever is more. */
const ECANVASSER: readonly PriceStep[] = [
  { upTo: 2_500, price: 99 },
  { upTo: 20_000, price: 199 },
  { upTo: 50_000, price: 299 },
];

/** Help Scout Standard charges for each user, so its price depends on the size of the team. */
const HELP_SCOUT_PER_USER = 30;
export const INBOX_USERS = 3;

export const PRICE_SOURCES = [
  { name: 'Mailchimp', url: 'https://mailchimp.com/pricing/marketing/' },
  { name: 'Ecanvasser', url: 'https://www.ecanvasser.com/pricing' },
  { name: 'Help Scout', url: 'https://www.helpscout.com/pricing/' },
] as const;

/** The longest list that all three companies publish a price for. */
export const MAX_COMPARED_CONTACTS = 50_000;

/** How many contacts a visitor can say they have. */
export const CONTACT_CHOICES = [1_000, 2_500, 5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 40_000, 50_000] as const;

function stepPrice(steps: readonly PriceStep[], contacts: number): number {
  const step = steps.find((candidate) => contacts <= candidate.upTo);
  if (!step) throw new Error(`No price for ${contacts} contacts`);
  return step.price;
}

/** The regular monthly price of Mailchimp Standard for this many stored contacts. */
export function mailchimpStandardPrice(contacts: number): number {
  return stepPrice(MAILCHIMP, contacts);
}

export interface NeedRow {
  readonly need: string;
  readonly plan: string;
  /** Null when the plan ends below this number of subscribers. */
  readonly pplcrm: number | null;
  readonly tools: string;
  readonly toolsPrice: number;
  /** The same tools for someone who keeps only the subscribers in Mailchimp, which costs less. */
  readonly toolsPriceSubscribersOnly: number;
}

function planPrice(plan: 'grassroots' | 'movement', subscribers: number): number | null {
  const quantity = bracketIndexForSubscribers(plan, subscribers);
  return quantity === null ? null : priceForQuantity(plan, quantity);
}

/**
 * What each job costs here and with separate tools. Contacts and subscribers are separate because
 * that is where the prices differ: pplCRM charges for the subscribers only, and Mailchimp and
 * Ecanvasser for every contact.
 */
export function needRows(subscribers: number, contacts: number): readonly NeedRow[] {
  const allContacts = mailchimpStandardPrice(contacts);
  const subscribersOnly = mailchimpStandardPrice(subscribers);
  const doors = stepPrice(ECANVASSER, contacts);
  const inbox = HELP_SCOUT_PER_USER * INBOX_USERS;

  const row = (
    need: string,
    plan: 'grassroots' | 'movement',
    withAddon: boolean,
    tools: string,
    otherTools: number,
  ): NeedRow => {
    const price = planPrice(plan, subscribers);
    const name = PLANS_BY_KEY[plan].name;
    return {
      need,
      plan: withAddon ? `${name} + ${CAMPAIGN_ADDON.name}` : name,
      pplcrm: price === null ? null : price + (withAddon ? CAMPAIGN_ADDON.monthlyPrice : 0),
      tools,
      toolsPrice: allContacts + otherTools,
      toolsPriceSubscribersOnly: subscribersOnly + otherTools,
    };
  };

  return [
    row('Send newsletters and manage supporters', 'grassroots', false, 'Mailchimp', 0),
    row('Answer email as a team', 'movement', false, 'Mailchimp + Help Scout', inbox),
    row('Send newsletters and knock on doors', 'grassroots', true, 'Mailchimp + Ecanvasser', doors),
    row('Do all of it', 'movement', true, 'Mailchimp + Help Scout + Ecanvasser', inbox + doors),
  ];
}

/** What an answer at the door changes elsewhere in the workspace. Each one is in the canvassing code
 * (companion-side-effects.service.ts); recheck there before adding a row. */
export const DOOR_ROWS = [
  { said: '“You have my vote.”', result: 'Their support level is updated, ready to use in your lists.' },
  {
    said: '“Send me updates.”',
    result: 'They’re subscribed to your newsletters, and your welcome automation can start.',
  },
  { said: '“I’d like a yard sign.”', result: 'A request is added for your delivery team.' },
  { said: '“I want to help.”', result: 'They’re marked as a possible volunteer.' },
  {
    said: '“Don’t contact me again.”',
    result: 'They’re marked “Do not contact”, so your newsletters no longer go to them.',
  },
] as const;
