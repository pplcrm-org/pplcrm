import { z } from 'zod';
import { idSchema } from './core.schema';

/**
 * Offline gift entry (spec §12, Fig. 15 "Record donation" dialog). Distinct from the Stripe
 * checkout path (`createCheckout`/`confirmDonation`) — this is for gifts collected outside the
 * public donation form (cash at a fundraiser, a mailed check, a bank transfer).
 */
export const DONATION_METHODS = ['card', 'check', 'cash', 'bank_transfer'] as const;
export const DONATION_METHOD_LABELS: Record<(typeof DONATION_METHODS)[number], string> = {
  card: 'Card',
  check: 'Check',
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
};

/** What document covers a gift, strongest first. The labels are the ones the Donations page shows. */
export const DONATION_RECEIPT_STATES = ['receipted', 'reissue_required', 'cancelled', 'acknowledged', 'none'] as const;
export type DonationReceiptStatus = (typeof DONATION_RECEIPT_STATES)[number];
export const DONATION_RECEIPT_STATE_LABELS: Record<DonationReceiptStatus, string> = {
  receipted: 'Tax receipt',
  reissue_required: 'Reissue required',
  cancelled: 'Receipt cancelled',
  acknowledged: 'Acknowledged',
  none: 'Not sent',
};

/** Why Stripe cannot be disconnected. Shown in Settings before the click, and by the server after it. */
export function stripeDisconnectBlockedMessage(monthlyGifts: number): string {
  const gifts = monthlyGifts === 1 ? '1 monthly gift' : `${monthlyGifts} monthly gifts`;
  return `${gifts} can still be charged through this Stripe account. Cancel ${monthlyGifts === 1 ? 'it' : 'them'} under Donations → Monthly pledges, then disconnect Stripe.`;
}

/** Staff are asked to confirm a typed gift above this amount, in cents of the gift's own currency. */
export const CONFIRM_DONATION_ABOVE_CENTS = 1_000_000;

export const donationMethodSchema = z.enum(DONATION_METHODS);
export type DonationMethod = z.infer<typeof donationMethodSchema>;

/**
 * Donor mailing address, captured with every gift (operator rule: no donation without an
 * address — official receipts must print the donor's address). Snapshotted onto the donation
 * row; distinct from `addressSchema` (household geocoding shape) because every field here is
 * required except the unit.
 */
export const donationAddressSchema = z.object({
  street: z.string().trim().min(1, 'Street address is required').max(150, 'Street is too long'),
  apt: z.string().trim().max(30, 'Unit is too long').nullable().optional(),
  city: z.string().trim().min(1, 'City is required').max(100, 'City is too long'),
  state: z.string().trim().min(1, 'Province or state is required').max(100, 'Province is too long'),
  zip: z.string().trim().min(1, 'Postal code is required').max(20, 'Postal code is too long'),
  country: z.string().trim().min(1, 'Country is required').max(100, 'Country is too long'),
});
export type DonationAddressType = z.infer<typeof donationAddressSchema>;

export const RecordDonationObj = z.object({
  personId: idSchema,
  amountCents: z.number().int().positive('Enter an amount above zero, like 50'),
  method: donationMethodSchema,
  /** Campaigns §15 — which fund this gift belongs to; backend defaults to the office. */
  campaign_id: idSchema.optional(),
  /**
   * The day the gift was received, "YYYY-MM-DD", for entering a gift after the fact — a cheque
   * dated in December and entered in January belongs to December's tax year on the receipt.
   * Omit for a gift received today. Any past date is accepted; a future date is refused.
   */
  gift_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the gift date as YYYY-MM-DD')
    .optional(),
  /** Required — receipts need a mailing address, so gifts are not recorded without one. */
  address: donationAddressSchema,
});
export type RecordDonationType = z.infer<typeof RecordDonationObj>;

/**
 * A card gift in cents: whole and above zero. Stripe takes `unit_amount` as whole cents. No
 * maximum, because whether real gifts get one is an open product decision.
 */
export const donationAmountCentsSchema = z
  .number()
  .int('Enter the amount in whole cents')
  .positive('Enter an amount above zero');

/**
 * Largest amount, in cents, the mock-payment confirmations accept. A mock confirmation stands in
 * for a Stripe card charge, and Stripe refuses a charge above eight digits of the smallest
 * currency unit (999,999.99), so nothing larger could have come from a real checkout. It also
 * keeps the value inside the `integer` columns `donations.amount` and
 * `donation_pledges.monthly_amount`.
 *
 * This bounds the mock paths only. Whether hand-recorded gifts (`RecordDonationObj`) get a
 * ceiling is an open product decision and is deliberately not settled here.
 */
export const MAX_MOCK_PAYMENT_AMOUNT_CENTS = 99_999_999;

/** Whole cents, above zero, at most `MAX_MOCK_PAYMENT_AMOUNT_CENTS`. */
export const mockPaymentAmountCentsSchema = donationAmountCentsSchema.max(
  MAX_MOCK_PAYMENT_AMOUNT_CENTS,
  'Enter a smaller amount. This is above the largest card payment allowed',
);

/**
 * Input of `donations.confirmMockDonation`: records a "card" gift with no Stripe charge behind it.
 * Local Mock Mode only; the controller refuses it everywhere else.
 */
export const ConfirmMockDonationObj = z.object({
  personId: z.string(),
  amountCents: mockPaymentAmountCentsSchema,
  sessionId: z.string(),
  province: z.string(),
  country: z.string(),
});
export type ConfirmMockDonationType = z.infer<typeof ConfirmMockDonationObj>;

/**
 * Input of `donations.confirmMockPledge`: records an active monthly pledge with no Stripe
 * subscription behind it. Local Mock Mode only; the controller refuses it everywhere else.
 */
export const ConfirmMockPledgeObj = z.object({
  personId: z.string(),
  monthlyAmountCents: mockPaymentAmountCentsSchema,
  mockSubId: z.string(),
  province: z.string(),
  country: z.string(),
});
export type ConfirmMockPledgeType = z.infer<typeof ConfirmMockPledgeObj>;

/**
 * Countries a campaign can pick when connecting Stripe for donations (Stripe Connect hosted
 * onboarding). A curated subset of Stripe-supported countries — extend freely; onboarding handles
 * country-specific requirements. Shared so the settings UI select and the backend z.enum agree.
 */
export const STRIPE_CONNECT_COUNTRIES = [
  { code: 'US', name: 'United States' },
  { code: 'CA', name: 'Canada' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'IE', name: 'Ireland' },
  { code: 'AU', name: 'Australia' },
  { code: 'NZ', name: 'New Zealand' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'BE', name: 'Belgium' },
  { code: 'ES', name: 'Spain' },
  { code: 'IT', name: 'Italy' },
  { code: 'PT', name: 'Portugal' },
  { code: 'AT', name: 'Austria' },
  { code: 'CH', name: 'Switzerland' },
  { code: 'SE', name: 'Sweden' },
  { code: 'NO', name: 'Norway' },
  { code: 'DK', name: 'Denmark' },
  { code: 'FI', name: 'Finland' },
] as const;

export const STRIPE_CONNECT_COUNTRY_CODES = STRIPE_CONNECT_COUNTRIES.map((c) => c.code) as [
  (typeof STRIPE_CONNECT_COUNTRIES)[number]['code'],
  ...(typeof STRIPE_CONNECT_COUNTRIES)[number]['code'][],
];
export const stripeConnectCountrySchema = z.enum(STRIPE_CONNECT_COUNTRY_CODES);
export type StripeConnectCountry = z.infer<typeof stripeConnectCountrySchema>;

/** The countries most people using the app live in. They come first, and the first one is preselected. */
const LISTED_FIRST: readonly string[] = ['CA', 'US', 'GB', 'AU'];

function listPosition(country: { code: string }): number {
  const position = LISTED_FIRST.indexOf(country.code);
  return position === -1 ? LISTED_FIRST.length : position;
}

/**
 * The countries a person can choose for their address: on donation pages, their embed code and event
 * pages, and in the residency settings that decide which donors are accepted. One list, because a
 * country that settings accept but a page does not offer would leave every donor there refused.
 */
export const ADDRESS_COUNTRIES: readonly { code: string; name: string }[] = [
  ...STRIPE_CONNECT_COUNTRIES,
  { code: 'IN', name: 'India' },
].sort((a, b) => listPosition(a) - listPosition(b) || a.name.localeCompare(b.name));

const COUNTRY_NAME_BY_CODE: Record<string, string> = Object.fromEntries(ADDRESS_COUNTRIES.map((c) => [c.code, c.name]));

/**
 * Renders a stored donor country for display. Donation address country was historically saved as
 * a printed name ('Canada') or free text; the "Record donation" dialog now saves an ISO-2 code
 * ('CA') instead. This maps a recognized code to its printed name for display only — it never
 * changes what is stored, and any value it does not recognize (a legacy name, free text, an
 * unrecognized code) passes through unchanged so old rows keep rendering exactly as before.
 */
export function countryDisplayName(value: string | null | undefined): string {
  if (!value) return '';
  return COUNTRY_NAME_BY_CODE[value.toUpperCase()] ?? value;
}
