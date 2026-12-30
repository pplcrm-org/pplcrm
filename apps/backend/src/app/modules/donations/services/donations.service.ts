import {
  ADDRESS_COUNTRIES,
  CA_PROVINCES,
  DEFAULT_DONATION_LIMIT_DOLLARS,
  US_STATES,
  donorRegionCode,
  formatMoney,
  toStripeCurrency,
  toWorkspaceCurrency,
  type DonationAddressType,
  type WorkspaceCurrency,
} from '@common';
import type { Selectable, Transaction } from 'kysely';
import { z } from 'zod';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { BadRequestError } from '../../../errors/app-errors';
import { emitDomainEvent } from '../../../lib/domain-events';
import { dateColumnString } from '../../../lib/pdf/pdf-common';
import { inSavepoint } from '../../../lib/savepoint';
import { getStripe, isMockMode } from '../../../lib/stripe-platform-client';
import { runAcrossTenants } from '../../../lib/tenant-context';
import { logger } from '../../../logger';
import { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import { SettingsRepo } from '../../settings/repositories/settings.repo';
import { assertTenantMayAcceptDonations, type SettingsLookup } from '../donation-guards';
import { MONTHS_PER_YEAR, monthlyPaymentsThrough, nextMonthlyPayment, torontoYear } from '../donation-time';
import { StripeDonationProcessor } from '../processors/stripe-processor';
import { DonationReceiptsController } from '../receipts/controller';
import type { KeptAmountChange } from '../receipts/services/receipt-cancellation.service';
import { DonationRelatedRepo } from '../repositories/donation-related.repo';
import { DonationsRepo } from '../repositories/donations.repo';
import { DonationPeriodsRepo } from '../repositories/periods.repo';
import { DonationPledgesRepo, type ChargedMonthlyGift } from '../repositories/pledges.repo';
import { assertStripeConnectReady } from '../stripe-connect';

// Donation lifecycle statuses. Only 'succeeded' counts toward cumulative/contribution totals,
// so flipping a reversed gift to one of the terminal states drops it out of those sums.
const DONATION_STATUS = {
  succeeded: 'succeeded',
  refunded: 'refunded',
  disputed: 'disputed',
} as const;
export type ReversedStatus = typeof DONATION_STATUS.refunded | typeof DONATION_STATUS.disputed;
/** Why money went back to a donor, as the history of returns stores it. */
type ReturnKind = 'refund' | 'chargeback';

/** A chargeback as Stripe reports it. `amountCents` is null when the event does not give a usable amount. */
export interface DisputeReport {
  id: string;
  amountCents: number | null;
  currency: string | null;
}

/** The name and email the donor typed on Stripe's payment page. */
export interface PaymentPageDonor {
  name?: string | null;
  email?: string | null;
}

const GIFT_ANNOUNCEMENT_SAVEPOINT = 'gift_announcement';

/**
 * Attempts of the job that starts the automations of a first gift. More than the usual three, which end
 * after 90 seconds: during a release the previous version, which does not know this job, can take it.
 */
const FIRST_GIFT_TRIGGER_ATTEMPTS = 8;

const lostDisputesSchema = z.record(z.string(), z.number());

/** The chargebacks the workspace lost on this gift: Stripe dispute id to cents. */
function lostDisputesOf(donation: Pick<Selectable<Models['donations']>, 'lost_disputes'>): Record<string, number> {
  return lostDisputesSchema.parse(donation.lost_disputes);
}

function lostCentsOf(donation: Pick<Selectable<Models['donations']>, 'lost_disputes'>): number {
  return Object.values(lostDisputesOf(donation)).reduce((sum, cents) => sum + cents, 0);
}

/**
 * How much of a gift a chargeback covers. The whole gift when the event gives no amount, or gives it in
 * another currency, because the two cannot be compared then.
 */
function disputedCents(
  donation: Pick<Selectable<Models['donations']>, 'amount' | 'currency'>,
  dispute: DisputeReport,
): number {
  const sameCurrency = !dispute.currency || dispute.currency.toUpperCase() === donation.currency.toUpperCase();
  if (!sameCurrency || dispute.amountCents === null) return donation.amount;
  return Math.min(dispute.amountCents, donation.amount);
}

type DonorColumns = Pick<Selectable<Models['donations']>, 'first_name' | 'last_name' | 'email'>;

/**
 * The columns that name the donor, from what they typed on the payment page. Stripe asks for one name,
 * so the last word is stored as the last name.
 */
function donorFromPaymentPage(donor: PaymentPageDonor | undefined): DonorColumns {
  const words = (donor?.name ?? '').trim().split(/\s+/).filter(Boolean);
  const last = words.length > 1 ? words.pop() : undefined;
  return {
    first_name: words.join(' ') || null,
    last_name: last ?? null,
    // Stored emails are always lowercase.
    email: donor?.email?.trim().toLowerCase() || null,
  };
}

/**
 * Which country an entry of `donations.allowed_regions` belongs to, or null when it belongs to no
 * country the settings page can produce.
 *
 * The settings page writes bare two-letter codes for Canada (CA_PROVINCES) and the United States
 * (US_STATES) — the two lists share no code — and ISO 3166-2 "CC-XX" codes for the other countries
 * it offers regions for (DE-BY, FR-IDF, IN-MH). A code whose country cannot be identified is still
 * matched against the donor's state; only the country half of the comparison is skipped.
 */
function regionCodeCountry(code: string): string | null {
  const dash = code.indexOf('-');
  if (dash > 0) return code.slice(0, dash);
  if (CA_PROVINCES.some((p) => p.code === code)) return 'CA';
  if (US_STATES.some((s) => s.code === code)) return 'US';
  return null;
}

/**
 * A donor's country field → the ISO two-letter code the residency settings are written in.
 *
 * Payment providers send the code ("CA"), but a staff-typed or household-copied address can carry
 * the printed name ("Canada"). Comparing a name against a list of codes refused every such donor,
 * so a recognized country name is folded to its code; anything else is passed through unchanged
 * (upper-cased), which leaves an unknown spelling to fail the country list as before.
 */
function normalizeCountryCode(raw: string): string {
  const value = raw.trim().toUpperCase();
  if (!value) return '';
  const named = ADDRESS_COUNTRIES.find((c) => c.name.toUpperCase() === value);
  return named ? named.code : value;
}

/**
 * Whether a donor's state/province field satisfies one allowed region code. Payment providers send
 * the subdivision without the country prefix ("BY"), while the stored code carries it ("DE-BY"), so
 * both spellings count as a match.
 */
function regionCodeMatchesState(code: string, state: string): boolean {
  if (!state) return false;
  const dash = code.indexOf('-');
  return state === code || (dash > 0 && state === code.slice(dash + 1));
}

const CENTS_PER_DOLLAR = 100;

/** A campaign id as stored in Stripe metadata; anything else must not reach a bigint column. */
const CAMPAIGN_ID = /^\d{1,18}$/;
/** A `web_forms.id`. */
const FORM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Payments counted for a monthly gift under a period with no end date, which has no last payment. */
const OPEN_PERIOD_PAYMENTS = MONTHS_PER_YEAR;

/** Monthly payments that fall inside the limit window when the next one is taken at `firstPayment`. */
function paymentsInWindow(lastDay: string | null, firstPayment: Date): number {
  return lastDay === null ? OPEN_PERIOD_PAYMENTS : monthlyPaymentsThrough(lastDay, firstPayment);
}

/** When the next payment of an existing monthly gift is taken. */
function nextPaymentOf(gift: ChargedMonthlyGift, now: Date): Date {
  return nextMonthlyPayment({ nextBillingDate: gift.next_billing_date, lastPaidAt: gift.last_paid_at }, now);
}

/**
 * Cents of a failed payment that Stripe is still trying to take, besides the payments from the next one
 * on: the day of the next payment moves on while Stripe tries again.
 */
function failedPaymentCents(gift: ChargedMonthlyGift, now: Date): number {
  return gift.status === 'past_due' && nextPaymentOf(gift, now) > now ? gift.monthly_amount : 0;
}

/** Cents that Stripe can still take for an existing monthly gift inside the limit window. */
function scheduledCents(gift: ChargedMonthlyGift, lastDay: string | null, now: Date): number {
  return failedPaymentCents(gift, now) + gift.monthly_amount * paymentsInWindow(lastDay, nextPaymentOf(gift, now));
}

/** How `checkEligibility` measures a gift. */
export interface EligibilityOptions {
  /** The amount is monthly. */
  isRecurring?: boolean;
  /** Replaces the count of payments that fall inside the limit window. */
  remainingMonths?: number;
  /** The campaign the gift is for. Omitted: the caller's own campaign, or the office. */
  campaignId?: string;
  /**
   * For a change of the amount of a monthly gift that already exists: its id. The new amount is counted
   * from its next payment on, in place of the old one.
   */
  changedPledgeId?: string;
}

/** What `checkEligibility` answers: whether the gift may be taken, and why not when it may not. */
export type DonationEligibility =
  | {
      eligible: boolean;
      /** For staff. A limit refusal states what this person has already given. */
      reason: string;
      /** For a visitor to a public page, who may have typed someone else's email address. */
      publicReason: string;
    }
  | { eligible: boolean; reason?: undefined; publicReason?: undefined };

/** What a checkout started from a public donation form adds to one started by staff. */
export interface PublicFormCheckout {
  /** The campaign the form belongs to. The gift is recorded under it once Stripe reports payment. */
  campaignId: string | null;
  /** The job with the form's thank-you and staff alert. It waits until the payment is recorded. */
  formMailJobId?: string | null;
  /** The form itself (`web_forms.id`). The gift or pledge is recorded as made through it. */
  formId: string;
}

/** What `createRecurringCheckoutSession` answers: where to send the donor (`mock` only in Mock Mode). */
export type RecurringCheckoutResult = { url: string; mock: boolean } | { url: string | null; mock?: undefined };

/** The contribution-limit window a donor is measured against, with what counts toward it already. */
export interface DonationLimitWindow {
  limitCents: number;
  /** Given inside the window. Like every amount here, in the workspace currency only. */
  cumulative: number;
  /**
   * Still to be taken inside the window for the donor's monthly gifts. Of the one being changed only a
   * failed payment counts: Stripe keeps trying to take that at the old amount.
   */
  scheduled: number;
  /** What the monthly gifts come to each month, without the one being changed. */
  monthlyTotal: number;
  /** When the first payment of the gift being checked is taken: today, or the next one of a changed gift. */
  firstPayment: Date;
  periodName: string | null;
  /** Last day of the window as YYYY-MM-DD. Null for a period with no end date. */
  lastDay: string | null;
}

/**
 * The repositories the service reads and writes through. `DonationsController` passes the ones it
 * already holds, so both use one instance of each; any other caller passes nothing and the service
 * builds its own.
 */
export interface DonationsServiceDeps {
  readonly repo?: DonationsRepo;
  readonly periodsRepo?: DonationPeriodsRepo;
  readonly pledgesRepo?: DonationPledgesRepo;
  readonly relatedRepo?: DonationRelatedRepo;
  readonly campaignsRepo?: CampaignsRepo;
}

/**
 * Taking a gift and recording what the payment provider reports about it: the eligibility check,
 * the one-time and monthly checkouts, and the writes for a successful gift, a new monthly pledge,
 * a refund, a chargeback and a won chargeback.
 *
 * This is what other modules and the Stripe webhook worker call. `DonationsController` holds one
 * instance and hands its own calls to it.
 */
export class DonationsService {
  private readonly repo: DonationsRepo;
  private readonly periodsRepo: DonationPeriodsRepo;
  private readonly pledgesRepo: DonationPledgesRepo;
  private readonly relatedRepo: DonationRelatedRepo;
  private readonly campaignsRepo: CampaignsRepo;
  private readonly settingsRepo = new SettingsRepo();

  // Bound settings accessor handed to the fail-closed guards, so they stay decoupled from the
  // settings repo while reusing the same lookup the service already uses.
  public readonly settingsLookup: SettingsLookup = (tenantId, key) => this.getSettingVal(tenantId, key);

  constructor(deps: DonationsServiceDeps = {}) {
    this.repo = deps.repo ?? new DonationsRepo();
    this.periodsRepo = deps.periodsRepo ?? new DonationPeriodsRepo();
    this.pledgesRepo = deps.pledgesRepo ?? new DonationPledgesRepo();
    this.relatedRepo = deps.relatedRepo ?? new DonationRelatedRepo();
    this.campaignsRepo = deps.campaignsRepo ?? new CampaignsRepo();
  }

  private getRepo(): DonationsRepo {
    return this.repo;
  }

  private async getSettingVal(tenantId: string, key: string): Promise<unknown> {
    const row = await this.settingsRepo.getByKey({ tenant_id: tenantId, key });
    return row?.value;
  }

  /** The currency donors are charged in. Also shown on the public donation page. */
  public async getWorkspaceCurrency(tenantId: string): Promise<WorkspaceCurrency> {
    return toWorkspaceCurrency(await this.getSettingVal(tenantId, 'organization.currency'));
  }

  /**
   * The countries the donation page offers: the ones donors are accepted from, or every country when
   * the workspace has no such restriction.
   */
  public async donorCountries(tenantId: string): Promise<readonly { code: string; name: string }[]> {
    if ((await this.getSettingVal(tenantId, 'donations.restrict_residency')) !== true) return ADDRESS_COUNTRIES;
    const allowed = String((await this.getSettingVal(tenantId, 'donations.allowed_countries')) || '')
      .split(',')
      .map((country) => normalizeCountryCode(country));
    const offered = ADDRESS_COUNTRIES.filter((country) => allowed.includes(country.code));
    return offered.length > 0 ? offered : ADDRESS_COUNTRIES;
  }

  /** Formats amounts that belong to the workspace, such as its limit, in the workspace currency. */
  private async workspaceMoney(tenantId: string): Promise<(cents: number) => string> {
    const currency = await this.getWorkspaceCurrency(tenantId);
    return (cents) => formatMoney(cents, currency);
  }

  /**
   * The workspace's transaction currency, lowercased for Stripe. Falls back to the default
   * rather than throwing: a workspace that never opened Settings still has to be able to
   * take a gift, and CAD is what every charge was hardcoded to before this setting existed.
   */
  private async resolveStripeCurrency(tenantId: string): Promise<string> {
    return toStripeCurrency(await this.getWorkspaceCurrency(tenantId));
  }

  /**
   * The currency to store with a gift or pledge: what Stripe charged, or the workspace's setting for
   * a gift entered by hand. Stored so a later change of that setting cannot restate past gifts.
   */
  private async resolveStoredCurrency(tenantId: string, charged: string | null | undefined): Promise<string> {
    return (charged || (await this.resolveStripeCurrency(tenantId))).toUpperCase();
  }

  /**
   * The limit one person is held to for gifts to one campaign, and what they have given to that
   * campaign inside it, with the payments still to come on their monthly gifts. Each campaign has its
   * own limit, so gifts to other campaigns do not count.
   * Uses the campaign's active donation_period, or else the workspace's calendar-year limit.
   */
  public async resolveLimitWindow(
    tenantId: string,
    personId: string,
    campaignId: string,
    changedPledgeId?: string,
  ): Promise<DonationLimitWindow> {
    const now = new Date();
    const charged = await this.pledgesRepo.listChargedForLimit(tenantId, personId, campaignId);
    const changed = charged.find((gift) => gift.id === changedPledgeId);
    const others = charged.filter((gift) => gift !== changed);
    const monthlyGifts = (lastDay: string | null) => ({
      lastDay,
      scheduled: others.reduce(
        (sum, gift) => sum + scheduledCents(gift, lastDay, now),
        changed ? failedPaymentCents(changed, now) : 0,
      ),
      monthlyTotal: others.reduce((sum, gift) => sum + gift.monthly_amount, 0),
      firstPayment: changed ? nextPaymentOf(changed, now) : now,
    });
    const activePeriod = await this.periodsRepo.getActivePeriodForToday(tenantId, campaignId, now);

    if (activePeriod) {
      // `start_date` / `end_date` are `date` columns: read the calendar date they store, and let the
      // repo turn those days into Toronto-time bounds.
      const cumulative = await this.getRepo().getPersonCumulativeDonationsForPeriod(
        tenantId,
        personId,
        campaignId,
        dateColumnString(activePeriod.start_date),
        activePeriod.end_date ? dateColumnString(activePeriod.end_date) : null,
      );
      return {
        limitCents: Number(activePeriod.limit_amount),
        cumulative,
        periodName: activePeriod.name,
        ...monthlyGifts(activePeriod.end_date ? dateColumnString(activePeriod.end_date) : null),
      };
    }

    // Fallback: calendar year + legacy settings
    const limitVal = await this.getSettingVal(tenantId, 'donations.limit');
    const limitSetting =
      limitVal !== undefined && limitVal !== null ? Number(limitVal) : DEFAULT_DONATION_LIMIT_DOLLARS;
    // The current year in Toronto, not on the server: the server is in UTC, where the new year
    // starts five hours early, and for those hours this year's gifts would stop counting.
    const currentYear = torontoYear(now);
    const cumulative = await this.getRepo().getPersonCumulativeDonations(tenantId, personId, currentYear, campaignId);
    // Rounded, because a limit with cents is not exact in floating point: 1025.1 * 100 is just under 102510.
    const limitCents = Math.round(limitSetting * CENTS_PER_DOLLAR);
    return { limitCents, cumulative, periodName: null, ...monthlyGifts(`${currentYear}-12-31`) };
  }

  /**
   * Perform eligibility checks based on limit and residency restrictions.
   *
   * The gift must fit the limit together with what the donor gave and with the payments still to come on
   * their other monthly gifts.
   *
   * A monthly gift (`isRecurring`) is measured as the payments that fall inside the limit window: from
   * today to the end of the period or of the calendar year. The yearly limit starts again in January,
   * so there a full year of payments must fit the limit too. `remainingMonths` replaces that count.
   * For a changed monthly gift pass its new amount and `changedPledgeId`.
   */
  public async checkEligibility(
    tenantId: string,
    personId: string,
    amountCents: number,
    address: { country?: string; state?: string },
    options?: EligibilityOptions,
  ): Promise<DonationEligibility> {
    const campaignId = options?.campaignId ?? (await this.campaignsRepo.resolveForWrite({ tenant_id: tenantId }));
    const window = await this.resolveLimitWindow(tenantId, personId, campaignId, options?.changedPledgeId);
    const { limitCents, cumulative, scheduled, monthlyTotal, periodName } = window;
    const counted = cumulative + scheduled;
    // A changed monthly gift can have no payment left in the window; a new gift always has one.
    const fewestPayments = options?.changedPledgeId ? 0 : 1;
    const payments = options?.isRecurring
      ? (options.remainingMonths ?? paymentsInWindow(window.lastDay, window.firstPayment))
      : 1;
    const effectiveAmount = amountCents * Math.max(fewestPayments, payments);

    if (effectiveAmount > 0 && counted + effectiveAmount > limitCents) {
      const money = await this.workspaceMoney(tenantId);
      const allowedAmount = money(Math.max(0, limitCents - counted));
      const scheduledNote = scheduled > 0 ? ` Still to come on monthly gifts: ${money(scheduled)}.` : '';
      const periodLabel = periodName ? `during the "${periodName}" period` : 'this year';
      const limitLabel = money(limitCents);
      return {
        eligible: false,
        reason: `Donation exceeds the maximum limit of ${limitLabel} ${periodLabel}. Already donated: ${money(cumulative)}.${scheduledNote} Maximum additional allowed: ${allowedAmount}.`,
        publicReason: options?.isRecurring
          ? `This monthly gift would go over this organization's contribution limit of ${limitLabel} per person ${periodLabel}. Please choose a smaller amount, or contact the organization.`
          : `This gift would go over this organization's contribution limit of ${limitLabel} per person ${periodLabel}. Please choose a smaller amount, or contact the organization.`,
      };
    }

    const isYearlyLimit = periodName === null;
    if (options?.isRecurring && isYearlyLimit && amountCents * MONTHS_PER_YEAR > limitCents) {
      const money = await this.workspaceMoney(tenantId);
      const reason = `A monthly gift of ${money(amountCents)} adds up to ${money(amountCents * MONTHS_PER_YEAR)} over a full year, which exceeds the maximum limit of ${money(limitCents)} per year.`;
      return { eligible: false, reason, publicReason: reason };
    }
    // The donor's other monthly gifts go on into the next year as well.
    if (options?.isRecurring && isYearlyLimit && (amountCents + monthlyTotal) * MONTHS_PER_YEAR > limitCents) {
      const money = await this.workspaceMoney(tenantId);
      return {
        eligible: false,
        reason: `A monthly gift of ${money(amountCents)} and this person's other monthly gifts of ${money(monthlyTotal)} add up to ${money((amountCents + monthlyTotal) * MONTHS_PER_YEAR)} over a full year, which exceeds the maximum limit of ${money(limitCents)} per year.`,
        publicReason: `This monthly gift would go over this organization's contribution limit of ${money(limitCents)} per person over a full year. Please choose a smaller amount, or contact the organization.`,
      };
    }

    // Residency check
    const restrictResidency = (await this.getSettingVal(tenantId, 'donations.restrict_residency')) === true;
    const allowedCountries = String((await this.getSettingVal(tenantId, 'donations.allowed_countries')) || '').trim();
    const allowedRegions = String((await this.getSettingVal(tenantId, 'donations.allowed_regions')) || '').trim();

    if (restrictResidency) {
      const country = normalizeCountryCode(address.country || '');
      const state = donorRegionCode(country, address.state || '');

      // Restriction on with no countries selected enforces nothing — every donor passes. This is
      // deliberately left permissive (refusing everyone would take a workspace's donations offline
      // from an empty settings field); the settings page is the place to warn about it.
      if (allowedCountries) {
        const countriesList = allowedCountries.split(',').map((c) => normalizeCountryCode(c));
        if (!country || !countriesList.includes(country)) {
          const reason = `Donor must reside in one of the allowed countries: ${allowedCountries}.`;
          return { eligible: false, reason, publicReason: reason };
        }
      }

      // A configured region list is a closed list: the donor must match one of its codes, and a
      // donor whose country contributes no code to the list is refused rather than waved through.
      // This gate is fail-closed by policy — an admin who wants a whole country to give adds no
      // region for it, and the country list alone then decides.
      //
      // The match is still code-aware: a code names both a country and a subdivision, so "NY" only
      // admits a donor whose country is the United States (regionCodeCountry), and the stored
      // "DE-BY" spelling matches a provider's bare "BY" (regionCodeMatchesState).
      const regionsList = allowedRegions
        .split(',')
        .map((r) => r.trim().toUpperCase())
        .filter((r) => r.length > 0);
      if (regionsList.length > 0) {
        const matched = regionsList.some((r) => {
          const codeCountry = regionCodeCountry(r);
          if (codeCountry && country && codeCountry !== country) return false;
          return regionCodeMatchesState(r, state);
        });
        if (!matched) {
          const reason = `Donor must reside in one of the allowed provinces/states: ${regionsList.join(', ')}.`;
          return { eligible: false, reason, publicReason: reason };
        }
      }
    }

    return { eligible: true };
  }

  /**
   * The campaign a checkout is for. Its limit is checked, and its id travels with the payment so the
   * gift is recorded under the same campaign. A form's own campaign is used as stored.
   */
  private async resolveCheckoutCampaign(
    tenantId: string,
    publicForm: PublicFormCheckout | undefined,
    staffCampaignId: string | undefined,
  ): Promise<string> {
    return (
      publicForm?.campaignId ??
      (await this.campaignsRepo.resolveForWrite({ tenant_id: tenantId, campaign_id: staffCampaignId }))
    );
  }

  // ── One-time Checkout ────────────────────────────────────────────────────────

  public async createCheckoutSession(
    auth: { tenant_id: string; user_id: string },
    personId: string,
    amountCents: number,
    address: { country?: string; state?: string },
    customUrls?: { successUrl?: string; cancelUrl?: string },
    publicForm?: PublicFormCheckout,
    /** For a checkout started by staff: the campaign they are working in. */
    staffCampaignId?: string,
  ): Promise<{ url: string | null }> {
    // Fail-closed residency gate FIRST — an org that hasn't confirmed residency can't take money.
    await assertTenantMayAcceptDonations(this.settingsLookup, auth.tenant_id);

    const campaignId = await this.resolveCheckoutCampaign(auth.tenant_id, publicForm, staffCampaignId);
    const eligibility = await this.checkEligibility(auth.tenant_id, personId, amountCents, address, { campaignId });
    if (!eligibility.eligible) {
      throw new BadRequestError(publicForm ? eligibility.publicReason : eligibility.reason);
    }

    // Connect gate: fails closed unless onboarding is complete (mock mode passes with no account).
    const accountId = await assertStripeConnectReady(auth.tenant_id);
    const processor = new StripeDonationProcessor({
      accountId,
      feePercent: env.donationsPlatformFeePercent,
      currency: await this.resolveStripeCurrency(auth.tenant_id),
    });
    return processor.createOneTimeCheckout({
      tenantId: auth.tenant_id,
      userId: auth.user_id,
      personId,
      amountCents,
      address,
      customUrls,
      campaignId,
      formId: publicForm?.formId,
      formMailJobId: publicForm?.formMailJobId,
    });
  }

  // ── Recurring Subscription Checkout ─────────────────────────────────────────

  public async createRecurringCheckoutSession(
    auth: { tenant_id: string; user_id: string },
    personId: string,
    monthlyAmountCents: number,
    address: { country?: string; state?: string },
    customUrls?: { successUrl?: string; cancelUrl?: string },
    publicForm?: PublicFormCheckout,
    /** For a checkout started by staff: the campaign they are working in. */
    staffCampaignId?: string,
  ): Promise<RecurringCheckoutResult> {
    // Fail-closed residency gate FIRST (same as one-time).
    await assertTenantMayAcceptDonations(this.settingsLookup, auth.tenant_id);

    const campaignId = await this.resolveCheckoutCampaign(auth.tenant_id, publicForm, staffCampaignId);
    const eligibility = await this.checkEligibility(auth.tenant_id, personId, monthlyAmountCents, address, {
      isRecurring: true,
      campaignId,
    });
    if (!eligibility.eligible) {
      throw new BadRequestError(publicForm ? eligibility.publicReason : eligibility.reason);
    }

    // Connect gate: fails closed unless onboarding is complete (mock mode passes with no account).
    const accountId = await assertStripeConnectReady(auth.tenant_id);

    if (isMockMode) {
      const mockSubId = 'sub_mock_' + Math.random().toString(36).substring(7);
      const mockSessionId = 'cs_mock_rec_' + Math.random().toString(36).substring(7);

      let successUrl = customUrls?.successUrl
        ? customUrls.successUrl.replace('{CHECKOUT_SESSION_ID}', mockSessionId)
        : `${env.appUrl}/people/${personId}?mock_pledge_success=true&monthly_amount=${monthlyAmountCents / 100}&session_id=${mockSessionId}`;

      if (customUrls?.successUrl) {
        const sep = successUrl.includes('?') ? '&' : '?';
        successUrl += `${sep}is_mock=true&person_id=${personId}&monthly_amount_cents=${monthlyAmountCents}&province=${encodeURIComponent(address.state || '')}&country=${encodeURIComponent(address.country || '')}&tenant_id=${auth.tenant_id}&user_id=${auth.user_id}&mock_sub_id=${mockSubId}`;
        // What the real path keeps in Stripe's metadata: the form whose emails wait, and the page itself.
        if (publicForm?.formMailJobId) successUrl += `&form_mail_job_id=${publicForm.formMailJobId}`;
        if (publicForm) successUrl += `&form_id=${publicForm.formId}`;
      }

      return { url: successUrl, mock: true };
    }

    // Create a one-off price for this amount (monthly) — a Connect direct charge on the tenant's
    // account; the platform fee on recurring gifts is percent-only (application_fee_percent).
    const currency = await this.resolveStripeCurrency(auth.tenant_id);
    // The webhook records the pledge under this campaign and donation page, and every later payment
    // under the pledge's.
    const attributionMetadata = { campaignId, ...(publicForm ? { formId: publicForm.formId } : {}) };
    const session = await getStripe().checkout.sessions.create(
      {
        payment_method_types: ['card'],
        // Same rule as one-time gifts: no donation without a mailing address (receipts print it).
        billing_address_collection: 'required',
        line_items: [
          {
            price_data: {
              currency,
              product_data: { name: 'Monthly Campaign Donation' },
              unit_amount: monthlyAmountCents,
              recurring: { interval: 'month' },
            },
            quantity: 1,
          },
        ],
        mode: 'subscription',
        success_url:
          customUrls?.successUrl ||
          `${env.appUrl}/people/${personId}?checkout_success=true&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: customUrls?.cancelUrl || `${env.appUrl}/people/${personId}?checkout_cancel=true`,
        subscription_data: {
          ...(env.donationsPlatformFeePercent > 0 ? { application_fee_percent: env.donationsPlatformFeePercent } : {}),
          metadata: {
            tenantId: auth.tenant_id,
            personId,
            monthlyAmount: String(monthlyAmountCents),
            residencyProvince: address.state || '',
            residencyCountry: address.country || '',
            createdBy: auth.user_id,
            ...attributionMetadata,
          },
        },
        metadata: {
          tenantId: auth.tenant_id,
          personId,
          monthlyAmount: String(monthlyAmountCents),
          residencyProvince: address.state || '',
          residencyCountry: address.country || '',
          createdBy: auth.user_id,
          isRecurring: 'true',
          ...attributionMetadata,
          ...(publicForm?.formMailJobId ? { formMailJobId: publicForm.formMailJobId } : {}),
        },
      },
      { stripeAccount: accountId },
    );

    return { url: session.url };
  }

  // ── Recording what the payment provider reports ──────────────────────────────

  /**
   * The campaign a gift or pledge is recorded under. `paidCampaignId` is the campaign whose donation
   * form took the payment, read back from Stripe. It is used even when that campaign has since been
   * archived: the donor was charged, and a refusal here would leave the payment unrecorded. An id
   * that is not one of this workspace's campaigns is ignored, because whoever created the Stripe
   * session chose it. Without it, `campaignId` or the caller's own campaign or the office applies.
   */
  private async resolveGiftCampaign(
    tenantId: string,
    campaignId: string | undefined,
    paidCampaignId: string | null | undefined,
  ): Promise<string> {
    if (paidCampaignId) {
      const known =
        CAMPAIGN_ID.test(paidCampaignId) && (await this.relatedRepo.findCampaignKindAndSeat(tenantId, paidCampaignId));
      if (known) return paidCampaignId;
      logger.warn({ tenantId, paidCampaignId }, 'Payment names a campaign this workspace does not have; ignoring it');
    }
    return this.campaignsRepo.resolveForWrite({ tenant_id: tenantId, campaign_id: campaignId });
  }

  /**
   * The donation page a gift or pledge is recorded under. `paidFormId` is read back from Stripe (or,
   * in Mock Mode, from the address), so like a campaign id it counts only when it is one of this
   * workspace's donation pages. Anything else is ignored: the payment must still be recorded.
   */
  private async resolveGiftPage(tenantId: string, paidFormId: string | null | undefined): Promise<string | null> {
    if (!paidFormId) return null;
    // The shape is checked first: Postgres throws on a uuid it cannot read.
    if (FORM_ID.test(paidFormId) && (await this.relatedRepo.findDonationPageId(tenantId, paidFormId))) {
      return paidFormId;
    }
    logger.warn({ tenantId, paidFormId }, 'Payment names a donation page this workspace does not have; ignoring it');
    return null;
  }

  /**
   * The donor a paid checkout names, or null when that person's record is gone: they were merged into
   * another person or deleted while the payment page was open. The card was charged, so the gift is then
   * recorded without a person. A person of another workspace is refused, because whoever created the
   * Stripe session chose the id.
   */
  public async resolvePaidDonor(tenantId: string, personId: string): Promise<string | null> {
    if (await this.relatedRepo.findPersonId(tenantId, personId)) return personId;
    if (await runAcrossTenants(() => this.relatedRepo.isPersonOfAnotherWorkspace(tenantId, personId))) {
      throw new BadRequestError(`This payment names a person (${personId}) who belongs to another workspace.`);
    }
    logger.warn({ tenantId, personId }, 'Payment names a person who no longer exists; recording it without a person');
    return null;
  }

  public async recordNewPledge(
    tenantId: string,
    /** Null when the donor's record is gone; see resolvePaidDonor. */
    personId: string | null,
    monthlyAmountCents: number,
    stripeSubscriptionId: string,
    stripeCustomerId: string | null,
    province: string,
    country: string,
    userId: string,
    campaignId?: string,
    /** The currency Stripe is charging. Absent means the workspace's own. */
    chargedCurrency?: string | null,
    /** The campaign whose donation form took the payment; see resolveGiftCampaign. */
    paidCampaignId?: string | null,
    /** Names the donor when `personId` is null. */
    paymentPageDonor?: PaymentPageDonor,
    /** The emails of the donation form that took the payment, which waited for it. */
    formMailJobId?: string | null,
    /** The donation form that took the payment; see resolveGiftPage. */
    paidFormId?: string | null,
  ): Promise<Selectable<Models['donation_pledges']>> {
    const existing = await this.pledgesRepo.findByStripeSubscriptionId(tenantId, stripeSubscriptionId);

    if (existing) return existing;

    // Which fund the pledge belongs to (§15); Stripe-path pledges without an
    // explicit campaign land in the office context.
    const resolvedCampaignId = await this.resolveGiftCampaign(tenantId, campaignId, paidCampaignId);
    const webFormId = await this.resolveGiftPage(tenantId, paidFormId);

    const person = personId
      ? await this.relatedRepo.findPersonNameAndEmail(tenantId, personId)
      : donorFromPaymentPage(paymentPageDonor);

    const currency = await this.resolveStoredCurrency(tenantId, chargedCurrency);
    const pledge = await this.pledgesRepo.db.transaction().execute(async (trx) => {
      // Two workers can hold events for the same checkout at once, and both can pass the lookup
      // above. The unique constraint lets one insert; the other uses that row.
      const inserted = await this.pledgesRepo.insertUnlessSubscriptionRecorded(trx, {
        tenant_id: tenantId,
        campaign_id: resolvedCampaignId,
        person_id: personId,
        stripe_subscription_id: stripeSubscriptionId,
        stripe_customer_id: stripeCustomerId,
        web_form_id: webFormId,
        monthly_amount: monthlyAmountCents,
        currency,
        status: 'active',
        first_name: person?.first_name ?? null,
        last_name: person?.last_name ?? null,
        email: person?.email ?? null,
        state: province || null,
        country: country || null,
        createdby_id: userId,
        updatedby_id: userId,
      });
      if (!inserted) {
        return this.pledgesRepo.getByStripeSubscriptionIdOrThrow(trx, tenantId, stripeSubscriptionId);
      }
      if (formMailJobId) await this.relatedRepo.releaseHeldFormMail(trx, tenantId, formMailJobId);

      // "Donor" is derived from donations/pledges data (§15) — no tag to maintain.

      if (personId) {
        await this.relatedRepo.insertGiftActivity(
          {
            tenant_id: tenantId,
            user_id: userId,
            person_id: personId,
            donation_ids: [],
            activity: `Started a monthly pledge of ${formatMoney(monthlyAmountCents, toWorkspaceCurrency(currency))}/month`,
          },
          trx,
        );
      }

      return inserted;
    });

    return pledge;
  }

  /**
   * Record a gift. A `sessionId` (Stripe checkout session id, or invoice id for a monthly gift) is
   * recorded at most once: when a row for it already exists, that row is returned and nothing else
   * happens (no second acknowledgement, activity entry or automation). The staff confirmation page
   * and the webhook worker both record the same checkout, possibly at the same moment, so this rests
   * on the `donations_stripe_session_id_key` unique constraint and not on a lookup beforehand.
   */
  public async recordSuccessfulDonation(
    tenantId: string,
    /** Null only for a payment whose donor's record is gone; see resolvePaidDonor. */
    personId: string | null,
    amountCents: number,
    sessionId: string | null,
    province: string,
    country: string,
    userId: string,
    pledgeId?: string,
    method: 'card' | 'check' | 'cash' | 'bank_transfer' = 'card',
    campaignId?: string,
    stripePaymentIntentId?: string | null,
    /**
     * Donor mailing address (Stripe billing address or the manual-entry dialog). Written onto
     * the row so receipts print the address as it was at gift time. Nullable only for legacy
     * callers (old pledge installments without a Stripe address) — receipt issuance then falls
     * back to the household address, or holds with "needs donor address".
     */
    address?: DonationAddressType | null,
    /**
     * When the gift was received, for a gift recorded after the fact. Written to `created_at`,
     * which is the column receipts read for the printed gift date and the coverage year. Absent
     * means now (the column's own default).
     */
    receivedAt?: Date,
    /** The currency Stripe charged. Absent means the workspace's own. */
    chargedCurrency?: string | null,
    /** The campaign whose donation form took the payment; see resolveGiftCampaign. */
    paidCampaignId?: string | null,
    /** Names the donor when `personId` is null and there is no pledge that does. */
    paymentPageDonor?: PaymentPageDonor,
    /** The emails of the donation form that took the payment, which waited for it. */
    formMailJobId?: string | null,
    /** The donation form that took the payment; see resolveGiftPage. An installment uses its pledge's. */
    paidFormId?: string | null,
  ): Promise<Selectable<Models['donations']>> {
    // Which fund the gift belongs to (§15); Stripe-path gifts without an
    // explicit campaign land in the office context.
    const resolvedCampaignId = await this.resolveGiftCampaign(tenantId, campaignId, paidCampaignId);

    const pledge = pledgeId ? await this.pledgesRepo.findPledgeById(tenantId, pledgeId) : undefined;
    // An installment was made through the page its pledge started on.
    const webFormId = pledgeId ? (pledge?.web_form_id ?? null) : await this.resolveGiftPage(tenantId, paidFormId);

    // The donor's name and email now. When the donor's record is gone: the copy kept on the pledge, or
    // what the donor typed on the payment page.
    const person = personId
      ? await this.relatedRepo.findPersonNameAndEmail(tenantId, personId)
      : (pledge ?? donorFromPaymentPage(paymentPageDonor));

    const currency = await this.resolveStoredCurrency(tenantId, chargedCurrency);
    return this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        // The 'donation_recorded' automation trigger promises "a one-time gift or the first of a
        // recurring plan", so a pledge fires it once and later installments do not. Checked
        // inside the transaction, before the insert, so it sees only earlier gifts.
        const earlierPledgeGift = pledgeId
          ? await this.getRepo().findEarlierGiftOfPledge(trx, tenantId, pledgeId)
          : undefined;

        // Waits for a concurrent insert of the same id to commit or roll back before deciding.
        const inserted = await this.getRepo().insertUnlessSessionRecorded(trx, {
          tenant_id: tenantId,
          campaign_id: resolvedCampaignId,
          person_id: personId,
          first_name: person?.first_name ?? null,
          last_name: person?.last_name ?? null,
          email: person?.email ?? null,
          amount: amountCents,
          currency,
          status: 'succeeded',
          stripe_session_id: sessionId,
          stripe_payment_intent_id: stripePaymentIntentId ?? null,
          street: address?.street || null,
          apt: address?.apt || null,
          city: address?.city || null,
          state: address?.state || province || null,
          zip: address?.zip || null,
          country: address?.country || country || null,
          pledge_id: pledgeId ? pledgeId : null,
          web_form_id: webFormId,
          method,
          // Only set for a backdated entry; otherwise the column default (now) stands.
          ...(receivedAt ? { created_at: receivedAt } : {}),
        });

        if (!inserted) {
          // Tenant-scoped, so an id already held by ANOTHER workspace throws here and is never
          // mistaken for success (the constraint is across all workspaces).
          return this.getRepo().getByStripeSessionIdOrThrow(trx, tenantId, sessionId);
        }
        if (formMailJobId) await this.relatedRepo.releaseHeldFormMail(trx, tenantId, formMailJobId);

        // Every gift is acknowledged, unconditionally — no workspace setting, no receipting regime,
        // no mailing address required. A donor who gives and hears nothing back assumes the payment
        // failed. Official TAX receipts are a separate, year-end activity (or the manual button on
        // the gift detail page); an acknowledgement makes no tax claim, so nothing gates it.
        //
        // Transactional outbox: the job exists only if the gift committed.
        await this.relatedRepo.insertPendingJob(trx, tenantId, {
          type: 'issue-donation-acknowledgement',
          tenant_id: tenantId,
          donation_id: inserted.id,
          user_id: userId,
        });

        // "Donor" is derived from donations data (§15) — no tag to maintain.

        // Best effort: a failed activity entry must not lose the gift (see the repo method).
        await this.relatedRepo.insertGiftActivityBestEffort(
          {
            tenant_id: tenantId,
            user_id: userId,
            person_id: personId,
            donation_ids: [String(inserted.id)],
            activity: `Collected a donation of ${formatMoney(amountCents, toWorkspaceCurrency(currency))}`,
          },
          trx,
        );

        // No pledge at all, or the pledge's first gift. A job starts the 'donation_recorded'
        // automations: it is retried when starting them fails, and a fault in an automation cannot
        // stop the gift from being recorded.
        if (personId && !earlierPledgeGift) {
          await this.relatedRepo.insertPendingJob(
            trx,
            tenantId,
            { type: 'trigger_donation_recorded', tenant_id: tenantId, donation_id: inserted.id },
            FIRST_GIFT_TRIGGER_ATTEMPTS,
          );
        }

        if (personId) await this.announceGift(trx, tenantId, String(personId), String(inserted.id));

        return inserted;
      });
  }

  /** Tells Zapier about a gift, in the gift's transaction. A failure must not lose the gift. */
  private async announceGift(
    trx: Transaction<Models>,
    tenantId: string,
    personId: string,
    donationId: string,
  ): Promise<void> {
    try {
      await inSavepoint(trx, GIFT_ANNOUNCEMENT_SAVEPOINT, () =>
        emitDomainEvent({ type: 'donation.received', tenantId, personId, donationId }, trx),
      );
    } catch (err: unknown) {
      logger.error({ err, tenantId, donationId }, 'Failed to announce a donation');
    }
  }

  /**
   * Reverse a donation because Stripe reported a full refund, or mark it disputed because a chargeback
   * was opened. Flips the status (so it drops out of contribution totals, which count only
   * 'succeeded'), stamps refunded_at, and records an activity entry. Idempotent — a duplicate or
   * retried webhook for the same reversal is a no-op. A full refund is final: a later dispute on the
   * same gift changes nothing, because winning it would count money that was given back. Returns true
   * when a donation matched.
   *
   * `dispute` is the chargeback behind a 'disputed' status. Over part of the gift, its receipts are
   * flagged for reissue, because the rest of the gift is kept whatever the bank decides.
   */
  public async reverseDonation(
    tenantId: string,
    userId: string,
    opts: {
      paymentIntentId: string | null;
      invoiceId: string | null;
      status: ReversedStatus;
      dispute?: DisputeReport;
      /** When Stripe says it happened. Without it the reversal is dated now. */
      at?: Date;
    },
  ): Promise<boolean> {
    const donation = await this.getRepo().findByPaymentIntentOrInvoice(tenantId, opts.paymentIntentId, opts.invoiceId);
    if (!donation) {
      // Info, not warn: the webhook worker retries this for hours and reports the final outcome.
      logger.info(
        { tenantId, paymentIntentId: opts.paymentIntentId, invoiceId: opts.invoiceId, status: opts.status },
        'Refund/dispute webhook did not match any donation yet',
      );
      return false;
    }
    const isSettled = (status: string): boolean => status === opts.status || status === DONATION_STATUS.refunded;
    if (isSettled(donation.status)) return true;

    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        // Checked again on the locked row: a refund handled at the same moment must not be overwritten.
        const locked = await this.getRepo().lockDonationById(trx, tenantId, donation.id);
        if (isSettled(locked.status)) return;
        const { dispute } = opts;
        // The loss of this chargeback was already subtracted, so its opening is old news.
        if (dispute && dispute.id in lostDisputesOf(locked)) return;
        const part = dispute ? disputedCents(locked, dispute) : locked.amount;
        const isPartOfGift = part < locked.amount - locked.refunded_amount;
        await this.reverseLockedGift(trx, tenantId, userId, locked, opts.status, {
          disputedPart: isPartOfGift ? part : undefined,
          at: opts.at,
        });
      });
    return true;
  }

  /**
   * Take a gift whose row is locked out of the totals. `disputedPart` is set when a chargeback covers
   * only that much of it. `at` is when Stripe says it happened; without it the reversal is dated now.
   */
  private async reverseLockedGift(
    trx: Transaction<Models>,
    tenantId: string,
    userId: string,
    donation: Selectable<Models['donations']>,
    status: ReversedStatus,
    details: { disputedPart?: number; returnKind?: ReturnKind; at?: Date } = {},
  ): Promise<void> {
    const { disputedPart, at } = details;
    const returnKind = details.returnKind ?? (status === DONATION_STATUS.disputed ? 'chargeback' : 'refund');
    await this.getRepo().setStatusAndRefundedAt(trx, {
      tenant_id: tenantId,
      id: donation.id,
      status,
      refunded_at: at ?? new Date(),
    });
    await this.getRepo().recordReturnsUpTo(trx, {
      tenant_id: tenantId,
      donation_id: donation.id,
      // The bank holds a disputed amount from the day the chargeback is opened.
      totalCents: disputedPart === undefined ? donation.amount : donation.refunded_amount + disputedPart,
      kind: returnKind,
      at,
    });

    const verb = status === DONATION_STATUS.refunded ? 'refunded' : 'disputed (chargeback)';
    const money = (cents: number): string => formatMoney(cents, toWorkspaceCurrency(donation.currency));
    const receiptsController = new DonationReceiptsController();
    if (disputedPart === undefined) {
      // A reversed gift may not keep an uncancelled receipt (per-gift receipts cancel; a
      // cumulative receipt covering it cancels + flags reissue; statements regenerate on rerun).
      await receiptsController.cancelReceiptsForReversedDonation(trx, tenantId, userId, donation.id, verb);
    } else {
      await receiptsController.cancelReceiptsForPartialRefund(
        trx,
        tenantId,
        userId,
        donation.id,
        'partly charged back',
      );
    }

    await this.logGiftActivity(
      trx,
      donation,
      userId,
      disputedPart === undefined
        ? `Donation of ${money(donation.amount)} ${verb}`
        : `${money(disputedPart)} of a ${money(donation.amount)} donation ${verb}`,
    );
  }

  /**
   * Store what the donor has back of a gift whose row is locked. The rest still counts, and the gift is
   * reversed when nothing is left. Receipts state the old amount, so they are cancelled and flagged
   * for reissue. `cause` completes the activity entry.
   */
  private async setReturnedCents(
    trx: Transaction<Models>,
    tenantId: string,
    userId: string,
    donation: Selectable<Models['donations']>,
    change: {
      returnedCents: number;
      status: 'succeeded' | 'disputed';
      cause: KeptAmountChange;
      activity: string;
      /** When Stripe says it happened. Without it the return is dated now. */
      at?: Date;
    },
  ): Promise<void> {
    const returnKind = change.cause === 'partly charged back' ? 'chargeback' : 'refund';
    if (change.returnedCents >= donation.amount) {
      await this.reverseLockedGift(trx, tenantId, userId, donation, DONATION_STATUS.refunded, {
        returnKind,
        at: change.at,
      });
      return;
    }
    // While a chargeback is open, the history also holds the disputed amount, which is not in `returnedCents`.
    const heldCents =
      change.status === DONATION_STATUS.disputed
        ? (await this.getRepo().sumReturns(trx, tenantId, donation.id)) - donation.refunded_amount
        : 0;
    await this.getRepo().recordReturnsUpTo(trx, {
      tenant_id: tenantId,
      donation_id: donation.id,
      totalCents: Math.min(donation.amount, change.returnedCents + heldCents),
      kind: returnKind,
      at: change.at,
    });
    await this.getRepo().setReturnedAmount(trx, {
      tenant_id: tenantId,
      id: donation.id,
      status: change.status,
      refunded_amount: change.returnedCents,
    });
    await new DonationReceiptsController().cancelReceiptsForPartialRefund(
      trx,
      tenantId,
      userId,
      donation.id,
      change.cause,
    );
    const kept = formatMoney(donation.amount - change.returnedCents, toWorkspaceCurrency(donation.currency));
    await this.logGiftActivity(trx, donation, userId, `${change.activity}, ${kept} kept`);
  }

  /** One entry in the activity log of the gift and of its donor. It must not undo the change it describes. */
  private async logGiftActivity(
    trx: Transaction<Models>,
    donation: Selectable<Models['donations']>,
    userId: string,
    activity: string,
  ): Promise<void> {
    await this.relatedRepo.insertGiftActivityBestEffort(
      {
        tenant_id: donation.tenant_id,
        user_id: userId,
        person_id: donation.person_id,
        donation_ids: [String(donation.id)],
        activity,
      },
      trx,
    );
  }

  /**
   * Record that part of a gift was refunded. `refundedCents` is Stripe's running total for the charge,
   * so a repeated or older event is not larger than what is stored and changes nothing. That total
   * leaves out chargebacks, so the lost ones are added. The gift stays 'succeeded' and counts for the
   * amount kept; its receipts are cancelled and flagged for reissue. Returns true when a donation matched.
   */
  public async recordPartialRefund(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; invoiceId: string | null; refundedCents: number; at?: Date },
  ): Promise<boolean> {
    const { paymentIntentId, invoiceId, refundedCents } = opts;
    const found = await this.getRepo().findByPaymentIntentOrInvoice(tenantId, paymentIntentId, invoiceId);
    if (!found) return false;

    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        // Locked before comparing, so two refund events handled at once cannot store the smaller total.
        const donation = await this.getRepo().lockDonationById(trx, tenantId, found.id);
        const returnedCents = refundedCents + lostCentsOf(donation);
        if (donation.status === DONATION_STATUS.refunded || returnedCents <= donation.refunded_amount) return;

        const money = (cents: number): string => formatMoney(cents, toWorkspaceCurrency(donation.currency));
        await this.setReturnedCents(trx, tenantId, userId, donation, {
          returnedCents,
          status: donation.status === DONATION_STATUS.disputed ? DONATION_STATUS.disputed : DONATION_STATUS.succeeded,
          cause: 'partly refunded',
          activity: `${money(refundedCents)} of a ${money(donation.amount)} donation refunded`,
          at: opts.at,
        });
      });
    return true;
  }

  /**
   * Record that the workspace lost a chargeback: the bank keeps the disputed amount. Only that amount
   * is subtracted, and the gift is reversed when nothing is left. The dispute id is stored with it, so
   * the same loss is subtracted once. Returns true when a donation matched.
   */
  public async recordLostDispute(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; dispute: DisputeReport; at?: Date },
  ): Promise<boolean> {
    const { paymentIntentId, dispute } = opts;
    const found = await this.getRepo().findByPaymentIntentOrInvoice(tenantId, paymentIntentId, null);
    if (!found) return false;

    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        const donation = await this.getRepo().lockDonationById(trx, tenantId, found.id);
        const alreadyLost = lostDisputesOf(donation);
        if (dispute.id in alreadyLost) return;
        const cents = disputedCents(donation, dispute);
        await this.getRepo().setLostDisputes(trx, tenantId, donation.id, { ...alreadyLost, [dispute.id]: cents });
        // A gift already given back in full stays that way.
        if (donation.status === DONATION_STATUS.refunded) return;

        const money = (value: number): string => formatMoney(value, toWorkspaceCurrency(donation.currency));
        await this.setReturnedCents(trx, tenantId, userId, donation, {
          returnedCents: donation.refunded_amount + cents,
          status: DONATION_STATUS.succeeded,
          cause: 'partly charged back',
          activity: `${money(cents)} of a ${money(donation.amount)} donation charged back`,
          at: opts.at,
        });
      });
    return true;
  }

  /**
   * Record that a refund did not reach the donor: Stripe returned the money to the workspace.
   * `refundedCents` is what Stripe says is refunded now, without the failed refund, so handling the
   * same failure twice changes nothing. Returns true when a donation matched.
   *
   * That total can also be larger than what is stored: another refund's own event is still waiting. It
   * is stored here, because that event is older than this one and will be skipped (stripe-event-order.ts).
   *
   * As after a won chargeback, a cancelled receipt is not reissued automatically.
   */
  public async undoFailedRefund(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; refundedCents: number; at?: Date },
  ): Promise<boolean> {
    const found = await this.getRepo().findByPaymentIntentOrInvoice(tenantId, opts.paymentIntentId, null);
    if (!found) return false;

    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        const donation = await this.getRepo().lockDonationById(trx, tenantId, found.id);
        const isReversed = donation.status === DONATION_STATUS.refunded;
        const storedCents = isReversed ? donation.amount : donation.refunded_amount;
        const returnedCents = opts.refundedCents + lostCentsOf(donation);
        if (returnedCents === storedCents || (isReversed && returnedCents > storedCents)) return;

        const money = (cents: number): string => formatMoney(cents, toWorkspaceCurrency(donation.currency));
        const gift = `a ${money(donation.amount)} donation`;
        const isLess = returnedCents < storedCents;
        await this.setReturnedCents(trx, tenantId, userId, donation, {
          returnedCents,
          status: donation.status === DONATION_STATUS.disputed ? DONATION_STATUS.disputed : DONATION_STATUS.succeeded,
          cause: isLess ? 'kept after a refund failed' : 'partly refunded',
          activity: isLess
            ? `A refund of ${money(storedCents - returnedCents)} on ${gift} failed`
            : `${money(opts.refundedCents)} of ${gift} refunded`,
          at: opts.at,
        });
      });
    return true;
  }

  /**
   * Restore a donation whose chargeback the tenant won: Stripe returned the funds, so a gift we
   * had marked 'disputed' counts again. Only un-reverses a still-disputed row (never resurrects a
   * genuine refund). Returns true when a donation matched.
   */
  public async restoreDisputedDonation(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; invoiceId: string | null; at?: Date },
  ): Promise<boolean> {
    const donation = await this.getRepo().findByPaymentIntentOrInvoice(tenantId, opts.paymentIntentId, opts.invoiceId);
    if (!donation) return false;
    if (donation.status !== DONATION_STATUS.disputed) return true; // nothing to restore — idempotent

    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        const locked = await this.getRepo().lockDonationById(trx, tenantId, donation.id);
        if (locked.status !== DONATION_STATUS.disputed) return;

        await this.getRepo().setStatusAndRefundedAt(trx, {
          tenant_id: tenantId,
          id: donation.id,
          status: DONATION_STATUS.succeeded,
          refunded_at: null,
        });
        await this.getRepo().recordReturnsUpTo(trx, {
          tenant_id: tenantId,
          donation_id: donation.id,
          totalCents: locked.refunded_amount,
          kind: 'chargeback',
          at: opts.at,
        });

        // Deliberately NO automatic receipt reissue on a won chargeback: the cancelled receipt's
        // serial is burned (a successor must print "cancels and replaces"), so a human reissues
        // from the receipts list where the cancelled receipt is surfaced.
        await this.logGiftActivity(
          trx,
          locked,
          userId,
          `Donation of ${formatMoney(donation.amount, toWorkspaceCurrency(donation.currency))} chargeback resolved in your favour`,
        );
      });
    return true;
  }
}
