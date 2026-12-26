/**
 * Types shared by the donations settings page (`donations-settings.ts`), its shared state
 * (`donations-settings.state.ts`) and its card components (`parts/`).
 */

export interface ResidencyContext {
  country: string | null;
  residencyAcknowledged: boolean;
}

/** Mirror of the backend's `donations.getStripeConnectStatus` result. */
export interface StripeConnectStatus {
  connected: boolean;
  accountId: string | null;
  detailsSubmitted: boolean;
  chargesEnabled: boolean;
  requirementsDue: string[];
  /** Monthly gifts Stripe can still charge. While there are any, Stripe cannot be disconnected. */
  chargeableMonthlyGifts: number;
  isMockMode: boolean;
}

export interface TaxCreditTier {
  limit: number;
  rate: number;
}

export interface DonationPeriod {
  id: string;
  campaign_id: string;
  name: string;
  start_date: string;
  end_date: string | null;
  limit_amount: number;
  is_active: boolean;
}
