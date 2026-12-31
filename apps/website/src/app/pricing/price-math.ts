import {
  ANNUAL_PRICE_MULTIPLIER,
  CAMPAIGN_ADDON,
  EXTRA_SEAT_MONTHLY_PRICE,
  PLANS_BY_KEY,
  annualPriceForQuantity,
  bracketIndexForSubscribers,
  priceForQuantity,
  staffSeatLimit,
} from '@common';
import type { BillingInterval, PurchasablePlanKey } from '@common';

import {
  ECANVASSER_ANNUAL_MONTHS,
  ecanvasserPrice,
  helpScoutStandardPrice,
  mailchimpStandardPrice,
} from '../compare/vendor-prices';

/** The sums behind the calculator, the campaign calculator and the savings table. All in US dollars. */

export const MONTHS_IN_YEAR = 12;

/** pplCRM's share of a card donation, in percent. DONATIONS_PLATFORM_FEE_PERCENT in the backend's env.ts. */
export const DONATION_FEE_PERCENT = 1;

export interface Needs {
  readonly newsletters: boolean;
  readonly inbox: boolean;
  readonly campaign: boolean;
}

/** Which contacts somebody keeps in Mailchimp, which charges for each one. */
export type MailchimpContacts = 'subscribers' | 'everyone';

export interface CostQuestion {
  readonly contacts: number;
  readonly subscribers: number;
  readonly interval: BillingInterval;
  readonly needs: Needs;
  /** How many months of the year they need campaign tools. */
  readonly campaignMonths: number;
  /** Staff who answer email in the shared inbox. */
  readonly inboxUsers: number;
  readonly mailchimpContacts: MailchimpContacts;
}

/** One thing to pay for. The price is null when the company doesn't publish one for this size. */
export interface CostLine {
  readonly name: string;
  readonly perMonth: number | null;
  /** What it comes to over a year. */
  readonly perYear: number | null;
  readonly months: number;
}

/** Whether the Free plan is big enough for a list. */
export function fitsFree(contacts: number, subscribers: number): boolean {
  return (
    contacts <= (PLANS_BY_KEY.free.contacts ?? Number.POSITIVE_INFINITY) &&
    bracketIndexForSubscribers('free', subscribers) !== null
  );
}

/** The cheapest paid plan that has what is needed and fits this many subscribers, or null past the largest. */
export function planFor(subscribers: number, inbox: boolean): PurchasablePlanKey | null {
  const candidates: readonly PurchasablePlanKey[] = inbox ? ['movement'] : ['grassroots', 'movement'];
  return candidates.find((plan) => bracketIndexForSubscribers(plan, subscribers) !== null) ?? null;
}

/** A plan's price for a list. `perMonth` isn't rounded on annual billing. Null past its largest bracket. */
export function planPrice(
  plan: PurchasablePlanKey,
  subscribers: number,
  interval: BillingInterval,
): { readonly perMonth: number; readonly perYear: number } | null {
  const quantity = bracketIndexForSubscribers(plan, subscribers);
  if (quantity === null) return null;
  if (interval === 'year') {
    const perYear = annualPriceForQuantity(plan, quantity);
    return { perMonth: perYear / MONTHS_IN_YEAR, perYear };
  }
  const perMonth = priceForQuantity(plan, quantity);
  return { perMonth, perYear: perMonth * MONTHS_IN_YEAR };
}

/** What pplCRM costs for these needs. Empty when nothing is needed, null past the largest plan. */
export function ownCosts(question: CostQuestion): readonly CostLine[] | null {
  const { needs, subscribers, interval, campaignMonths, inboxUsers } = question;
  if (!needs.newsletters && !needs.inbox && !needs.campaign) return [];
  const key = planFor(subscribers, needs.inbox);
  const price = key && planPrice(key, subscribers, interval);
  if (!key || !price) return null;

  const lines: CostLine[] = [{ name: PLANS_BY_KEY[key].name, ...price, months: MONTHS_IN_YEAR }];
  if (needs.campaign) {
    // Sold by the month only, whatever the plan's billing interval.
    lines.push({
      name: CAMPAIGN_ADDON.name,
      perMonth: CAMPAIGN_ADDON.monthlyPrice,
      perYear: CAMPAIGN_ADDON.monthlyPrice * campaignMonths,
      months: campaignMonths,
    });
  }
  // The add-on's seats go when it goes, so they only save on extra seats if it stays all year.
  const seats = staffSeatLimit(key, {
    campaignAddon: needs.campaign && campaignMonths === MONTHS_IN_YEAR,
    extraSeats: 0,
  });
  const extraSeats = needs.inbox ? Math.max(0, inboxUsers - (seats ?? inboxUsers)) : 0;
  if (extraSeats > 0) {
    const perYear =
      extraSeats * EXTRA_SEAT_MONTHLY_PRICE * (interval === 'year' ? ANNUAL_PRICE_MULTIPLIER : MONTHS_IN_YEAR);
    lines.push({
      name: `${extraSeats} extra staff ${extraSeats === 1 ? 'account' : 'accounts'}`,
      perMonth: perYear / MONTHS_IN_YEAR,
      perYear,
      months: MONTHS_IN_YEAR,
    });
  }
  return lines;
}

/**
 * What the same needs cost with separate tools: only the tools that are needed, each by its own rule.
 * With annual billing, each has its annual price if it publishes one (Mailchimp doesn't) and it is cheaper.
 */
export function separateToolCosts(question: CostQuestion): readonly CostLine[] {
  const { needs, contacts, subscribers, interval, campaignMonths, inboxUsers, mailchimpContacts } = question;
  const line = (name: string, perMonth: number | null, months = MONTHS_IN_YEAR): CostLine => ({
    name,
    perMonth,
    perYear: perMonth === null ? null : perMonth * months,
    months,
  });
  const inMailchimp = mailchimpContacts === 'everyone' ? contacts : subscribers;
  const ecanvasser = ecanvasserPrice(contacts);
  const paysForYear = interval === 'year' && campaignMonths > ECANVASSER_ANNUAL_MONTHS;
  return [
    ...(needs.newsletters ? [line('Mailchimp Standard', mailchimpStandardPrice(inMailchimp))] : []),
    ...(needs.inbox
      ? [
          line(
            `Help Scout Standard, ${inboxUsers} ${inboxUsers === 1 ? 'user' : 'users'}`,
            helpScoutStandardPrice(inboxUsers, interval),
          ),
        ]
      : []),
    // Canvassing needs everyone at the door, not only the people who subscribe.
    ...(needs.campaign
      ? [
          paysForYear && ecanvasser.price !== null
            ? line(`Ecanvasser ${ecanvasser.plan}`, (ecanvasser.price * ECANVASSER_ANNUAL_MONTHS) / MONTHS_IN_YEAR)
            : line(`Ecanvasser ${ecanvasser.plan}`, ecanvasser.price, campaignMonths),
        ]
      : []),
  ];
}

/** The sum of one column, or null when a price in it isn't published. */
export function sumOf(
  lines: readonly CostLine[],
  column: 'perMonth' | 'perYear',
  toShown: (usd: number) => number = (usd) => usd,
): number | null {
  let sum = 0;
  for (const line of lines) {
    const value = line[column];
    if (value === null) return null;
    sum += toShown(value);
  }
  return sum;
}

export const sameNeeds = (a: Needs, b: Needs): boolean =>
  a.newsletters === b.newsletters && a.inbox === b.inbox && a.campaign === b.campaign;
