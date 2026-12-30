import { PLANS_BY_KEY, bracketIndexForSubscribers, priceForQuantity } from '@common';

/**
 * What the shared inbox, newsletters and canvassing cost when they are bought from separate
 * companies. Every vendor figure is the regular month-to-month price in US dollars, read from
 * that vendor's own pricing page on PRICES_CHECKED_ON. When one changes, recheck all of them and
 * update the date (pplcrm-website-claims).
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

/**
 * Contacts and subscribers are separate because that is where the prices differ: pplCRM charges
 * for the subscribers only, and Mailchimp and Ecanvasser for every contact.
 */
interface ListSize {
  readonly contacts: number;
  readonly subscribers: number;
}

const SMALLER_LISTS: readonly ListSize[] = [
  { contacts: 2_500, subscribers: 1_000 },
  { contacts: 10_000, subscribers: 2_500 },
];
const EXAMPLE_LIST: ListSize = { contacts: 40_000, subscribers: 7_000 };

interface PriceRow extends ListSize {
  readonly pplcrm: number;
  readonly campaign: { readonly total: number; readonly parts: string };
  readonly office: { readonly total: number; readonly parts: string };
}

function stepPrice(steps: readonly PriceStep[], contacts: number): number {
  const step = steps.find((candidate) => contacts <= candidate.upTo);
  if (!step) throw new Error(`No price for ${contacts} contacts`);
  return step.price;
}

function movementPrice(subscribers: number): number {
  const quantity = bracketIndexForSubscribers('movement', subscribers);
  if (quantity === null) throw new Error(`Movement has no price for ${subscribers} subscribers`);
  return priceForQuantity('movement', quantity);
}

function priceRow({ contacts, subscribers }: ListSize): PriceRow {
  const mailchimp = stepPrice(MAILCHIMP, contacts);
  const ecanvasser = stepPrice(ECANVASSER, contacts);
  const helpScout = HELP_SCOUT_PER_USER * INBOX_USERS;
  return {
    contacts,
    subscribers,
    pplcrm: movementPrice(subscribers),
    campaign: { total: mailchimp + ecanvasser, parts: `$${mailchimp} + $${ecanvasser}` },
    office: { total: mailchimp + helpScout, parts: `$${mailchimp} + $${helpScout}` },
  };
}

/** Stated in the text above the table too, because a phone shows only part of the table. */
export const EXAMPLE_ROW = priceRow(EXAMPLE_LIST);
export const PRICE_ROWS: readonly PriceRow[] = [...SMALLER_LISTS.map(priceRow), EXAMPLE_ROW];

/** The example again for someone who keeps only the subscribers in Mailchimp, which costs less. */
const mailchimpForSubscribers = stepPrice(MAILCHIMP, EXAMPLE_LIST.subscribers);
export const SUBSCRIBERS_ONLY = {
  campaign: mailchimpForSubscribers + stepPrice(ECANVASSER, EXAMPLE_LIST.contacts),
  office: mailchimpForSubscribers + HELP_SCOUT_PER_USER * INBOX_USERS,
};

interface FeatureRow {
  readonly label: string;
  readonly pplcrm: string;
  readonly campaign: string;
  readonly office: string;
}

export const FEATURE_ROWS: readonly FeatureRow[] = [
  {
    label: 'What you pay for',
    pplcrm: 'Subscribers only. Other contacts are free.',
    campaign: 'Every contact, in both tools',
    office: 'Every contact in Mailchimp, every user in Help Scout',
  },
  { label: 'Newsletters and automations', pplcrm: 'Included', campaign: 'Mailchimp', office: 'Mailchimp' },
  {
    label: 'Emails per month',
    pplcrm: `${PLANS_BY_KEY.movement.pricing?.emailsPerSubscriber}× your subscriber limit`,
    campaign: '12× your contact limit',
    office: '12× your contact limit',
  },
  { label: 'Door-to-door canvassing', pplcrm: 'Included', campaign: 'Ecanvasser', office: 'Not in either tool' },
  { label: 'Shared inbox', pplcrm: 'Included', campaign: 'Not in this pair', office: 'Help Scout' },
  {
    label: 'Staff',
    pplcrm: 'Unlimited',
    campaign: '5 in Mailchimp, unlimited in Ecanvasser',
    office: `5 in Mailchimp, ${INBOX_USERS} in Help Scout at this price`,
  },
  {
    label: 'Where your contacts are',
    pplcrm: 'One workspace',
    campaign: 'Two accounts',
    office: 'Two accounts',
  },
];
