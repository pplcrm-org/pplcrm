import { DEFAULT_CURRENCY, type WorkspaceCurrency } from './money';

/**
 * Limits on a gift a donor makes online, one-time or monthly, in the workspace's currency. Gifts
 * that staff record by hand are not limited by these.
 */
/**
 * What one person may give to one campaign in a calendar year, in dollars, when the workspace has
 * set no limit of its own (`donations.limit`) and the campaign has no active limit period.
 */
export const DEFAULT_DONATION_LIMIT_DOLLARS = 2_400;

export const ONLINE_DONATION_MIN_CENTS = 5_00;
export const ONLINE_DONATION_MAX_CENTS = 10_000_00;

const CURRENCY_SYMBOLS: Readonly<Record<WorkspaceCurrency, string>> = {
  CAD: '$',
  USD: '$',
  GBP: '£',
  EUR: '€',
  AUD: '$',
  NZD: '$',
};

/**
 * What a donor may type, as a regular expression source without anchors. The public donation page
 * receives this string and applies it in the browser, so the page and the server agree.
 *
 * Accepted: digits with at most two decimals; one leading sign of the gift's own currency; commas
 * only where they group thousands ("1,000", not "10,00"). The sign of another currency is refused,
 * because the donor would be charged in a currency they did not write.
 */
export function donationAmountPattern(currency: WorkspaceCurrency = DEFAULT_CURRENCY): string {
  return `[${CURRENCY_SYMBOLS[currency]}]?\\s*(?:\\d+|\\d{1,3}(?:,\\d{3})+)(?:\\.\\d{1,2})?`;
}

/** The typed amount in cents, or null when it is not a plain decimal amount. Does not check the limits. */
export function parseDonationAmountCents(raw: string, currency: WorkspaceCurrency = DEFAULT_CURRENCY): number | null {
  const text = raw.trim();
  if (!new RegExp(`^(?:${donationAmountPattern(currency)})$`).test(text)) return null;
  return Math.round(Number(text.replace(/[^\d.]/g, '')) * 100);
}

export function isWithinOnlineDonationLimits(cents: number): boolean {
  return Number.isInteger(cents) && cents >= ONLINE_DONATION_MIN_CENTS && cents <= ONLINE_DONATION_MAX_CENTS;
}

const amountWithSymbol = (cents: number, currency: WorkspaceCurrency): string =>
  `${CURRENCY_SYMBOLS[currency]}${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

/** "$50.00 CAD", as the donation page writes amounts for a donor. */
export function donationAmountLabel(cents: number, currency: WorkspaceCurrency = DEFAULT_CURRENCY): string {
  return `${amountWithSymbol(cents, currency)} ${currency}`;
}

/** "between $5.00 and $10,000.00 CAD" */
export function onlineDonationLimitsLabel(currency: WorkspaceCurrency = DEFAULT_CURRENCY): string {
  return `between ${amountWithSymbol(ONLINE_DONATION_MIN_CENTS, currency)} and ${donationAmountLabel(ONLINE_DONATION_MAX_CENTS, currency)}`;
}

/** Shown wherever an online amount is refused: malformed, too small or too large. */
export function onlineDonationAmountMessage(currency: WorkspaceCurrency = DEFAULT_CURRENCY): string {
  return `Enter an amount ${onlineDonationLimitsLabel(currency)}, such as 50 or 50.00.`;
}
