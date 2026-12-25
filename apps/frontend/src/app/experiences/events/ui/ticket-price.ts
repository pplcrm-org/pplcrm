import { dollarsToCents } from '@frontend/shared/dollars-to-cents';

/** Digits, with at most two decimals: 25, 25.5 or 25.55. A comma can mean two things, so it is refused. */
const PRICE = /^\d+(\.\d{1,2})?$/;
const CENTS_PER_UNIT = 100;

/** The cents a typed ticket price stands for. Blank is a free ticket. Null when it is not a price. */
export function priceToCents(typed: string): number | null {
  const text = typed.trim();
  if (!text) return 0;
  if (!PRICE.test(text)) return null;
  const cents = dollarsToCents(Number(text));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** A stored price as it is typed: 2500 becomes "25.00". A free ticket is blank. */
export function centsToPrice(cents: number): string {
  return cents ? (cents / CENTS_PER_UNIT).toFixed(2) : '';
}
