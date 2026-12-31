import {
  PLANS_BY_KEY,
  annualPriceForQuantity,
  bracketIndexForSubscribers,
  getPlanDef,
  maxQuantity,
  planDisplayName,
  priceForQuantity,
  subscriberCapForQuantity,
} from '@common';
import { countOf, formatNumber } from '@uxcommon/number-text';

/** What the server knows about the workspace's subscribers (`persons.getSubscriberAllowance`). */
export interface SubscriberAllowance {
  plan: string | null;
  subscribers: number;
  /** The size paid for in this period, as the Stripe quantity. */
  paidQuantity: number;
  interval: 'month' | 'year';
}

export interface SubscriberPriceNote {
  /** `raises`: the price goes up. `refused`: the plan cannot hold them, so the import must not start. */
  kind: 'same' | 'raises' | 'refused';
  text: string;
}

/** What subscribing `added` more people does to the price, in the words the import wizard shows. */
export function subscriberPriceNote(allowance: SubscriberAllowance, added: number): SubscriberPriceNote {
  if (added === 0) {
    return { kind: 'same', text: 'This file adds no new email subscribers, so your price stays the same.' };
  }
  const plan = getPlanDef(allowance.plan)?.key ?? 'free';
  const total = allowance.subscribers + added;
  const adds = `This adds ${countOf(added, 'email subscriber')}.`;
  if (!PLANS_BY_KEY[plan].pricing) return { kind: 'same', text: adds };

  if (plan === 'free') {
    const limit = subscriberCapForQuantity(plan, 1);
    if (total <= limit) {
      return {
        kind: 'same',
        text: `${adds} You’ll have ${formatNumber(total)} of the ${formatNumber(limit)} on Free.`,
      };
    }
    return {
      kind: 'refused',
      text:
        `This file would bring you to ${formatNumber(total)} email subscribers, and the ${planDisplayName(plan)} plan ` +
        `includes ${formatNumber(limit)}. Upgrade to ${PLANS_BY_KEY.grassroots.name}, or answer “No” to import them ` +
        `as contacts only.`,
    };
  }

  const largest = maxQuantity(plan);
  const next = Math.max(bracketIndexForSubscribers(plan, total) ?? largest, allowance.paidQuantity);
  const yearly = allowance.interval === 'year';
  const price = (quantity: number): string =>
    `$${formatNumber(yearly ? annualPriceForQuantity(plan, quantity) : priceForQuantity(plan, quantity))}`;
  const per = yearly ? 'a year' : 'a month';
  const cap = subscriberCapForQuantity(plan, largest);
  const tooMany =
    total > cap
      ? ` You’ll have ${formatNumber(total)}, and the largest size of the ${planDisplayName(plan)} plan covers ${formatNumber(cap)}.`
      : '';
  const now = price(allowance.paidQuantity);
  if (price(next) === now) return { kind: 'same', text: `${adds} Your price stays at ${now} ${per}.${tooMany}` };
  return {
    kind: 'raises',
    text:
      `${adds} Your price goes from ${now} to ${price(next)} ${per}. We charge the difference for the rest of this ` +
      `billing period after the import.${tooMany}`,
  };
}
