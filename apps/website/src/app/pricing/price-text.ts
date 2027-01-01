import { PLANS } from '@common';
import type { BillingInterval, PurchasablePlanKey } from '@common';

import type { CurrencyService } from '../ui/currency.service';
import { planPrice } from './price-math';

/** Moves between the same brackets as checkout. */
export const SUBSCRIBER_STOPS: readonly number[] = [
  0,
  ...new Set(
    PLANS.flatMap((plan) => (plan.displayed ? (plan.pricing?.brackets.map((bracket) => bracket.upTo) ?? []) : [])),
  ),
].sort((a, b) => a - b);

export const people = (count: number): string => count.toLocaleString('en-US');

/** A plan's price for a month in the visitor's currency, or null past its largest bracket. On annual
 * billing it is the rounded monthly equivalent, so show the yearly total near it. */
export function monthlyPriceText(
  currency: CurrencyService,
  plan: PurchasablePlanKey,
  subscribers: number,
  interval: BillingInterval,
): string | null {
  const price = planPrice(plan, subscribers, interval);
  if (!price) return null;
  return interval === 'year' ? currency.formatMonthlyEquivalent(price.perYear) : currency.format(price.perMonth);
}

export function conversionNote(currency: CurrencyService): string {
  const selected = currency.currency();
  if (selected === 'USD') return '';
  return currency.isConverted() ? `${selected} prices are estimates.` : 'Conversion unavailable. Showing USD.';
}

/** "Of your 25,000 contacts, only 2,500 count toward your subscription." */
export function whoCounts(contacts: number, subscribers: number): string {
  if (contacts === 0) return 'Enter how many contacts you have to see who counts toward your price.';
  if (subscribers === 0)
    return `None of your ${people(contacts)} contacts count toward your subscription, so you pay the lowest price.`;
  if (subscribers === contacts)
    return `Everyone in your database is a subscriber, so all ${people(contacts)} count toward your subscription.`;
  return `Of your ${people(contacts)} contacts, only ${people(subscribers)} ${subscribers === 1 ? 'counts' : 'count'} toward your subscription.`;
}
