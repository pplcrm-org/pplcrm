import {
  CA_PROVINCES,
  DEFAULT_DONATION_LIMIT_DOLLARS,
  STRIPE_CONNECT_COUNTRIES,
  US_STATES,
  formatMoney,
  toStripeCurrency,
  toWorkspaceCurrency,
  type DonationAddressType,
  type WorkspaceCurrency,
} from '@common';
import type { Selectable } from 'kysely';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../../env';
import { BadRequestError } from '../../../errors/app-errors';
import { emitDomainEvent } from '../../../lib/domain-events';
import { dateColumnString } from '../../../lib/pdf/pdf-common';
import { getStripe, isMockMode } from '../../../lib/stripe-platform-client';
import { logger } from '../../../logger';
import { CampaignsRepo } from '../../campaigns/repositories/campaigns.repo';
import { SettingsRepo } from '../../settings/repositories/settings.repo';
import { assertTenantMayAcceptDonations, type SettingsLookup } from '../donation-guards';
import { MONTHS_PER_YEAR, monthlyPaymentsThrough, torontoYear } from '../donation-time';
import { StripeDonationProcessor } from '../processors/stripe-processor';
import { DonationReceiptsController } from '../receipts/controller';
import { DonationRelatedRepo } from '../repositories/donation-related.repo';
import { DonationsRepo } from '../repositories/donations.repo';
import { DonationPeriodsRepo } from '../repositories/periods.repo';
import { DonationPledgesRepo } from '../repositories/pledges.repo';
import { assertStripeConnectReady } from '../stripe-connect';

// Donation lifecycle statuses. Only 'succeeded' counts toward cumulative/contribution totals,
// so flipping a reversed gift to one of the terminal states drops it out of those sums.
const DONATION_STATUS = {
  succeeded: 'succeeded',
  refunded: 'refunded',
  disputed: 'disputed',
} as const;
export type ReversedStatus = typeof DONATION_STATUS.refunded | typeof DONATION_STATUS.disputed;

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
  const named = STRIPE_CONNECT_COUNTRIES.find((c) => c.name.toUpperCase() === value);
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

/** A campaign id as stored in Stripe metadata; anything else must not reach a bigint column. */
const CAMPAIGN_ID = /^\d{1,18}$/;

/** Payments counted for a monthly gift under a period with no end date, which has no last payment. */
const OPEN_PERIOD_PAYMENTS = MONTHS_PER_YEAR;

/** Monthly payments that fall inside the limit window when the next one is taken at `firstPayment`. */
function paymentsInWindow(window: DonationLimitWindow, firstPayment: Date): number {
  return window.lastDay === null ? OPEN_PERIOD_PAYMENTS : monthlyPaymentsThrough(window.lastDay, firstPayment);
}

/** How `checkEligibility` measures a gift. */
export interface EligibilityOptions {
  /** The amount is monthly. */
  isRecurring?: boolean;
  /** Replaces the count of payments that fall inside the limit window. */
  remainingMonths?: number;
  /** The campaign the gift is for. Omitted: the caller's own campaign, or the office. */
  campaignId?: string;
  /** For a monthly gift that already exists: when its next payment is taken. */
  nextPayment?: Date;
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
}

/** What `createRecurringCheckoutSession` answers: where to send the donor (`mock` only in Mock Mode). */
export type RecurringCheckoutResult = { url: string; mock: boolean } | { url: string | null; mock?: undefined };

/** The contribution-limit window a donor is measured against, with what they have given inside it. */
export interface DonationLimitWindow {
  limitCents: number;
  cumulative: number;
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
   * campaign inside it. Each campaign has its own limit, so gifts to other campaigns do not count.
   * Uses the campaign's active donation_period, or else the workspace's calendar-year limit.
   */
  public async resolveLimitWindow(
    tenantId: string,
    personId: string,
    campaignId: string,
  ): Promise<DonationLimitWindow> {
    const now = new Date();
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
        lastDay: activePeriod.end_date ? dateColumnString(activePeriod.end_date) : null,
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
    return { limitCents: limitSetting * 100, cumulative, periodName: null, lastDay: `${currentYear}-12-31` };
  }

  /**
   * Perform eligibility checks based on limit and residency restrictions.
   *
   * A monthly gift (`isRecurring`) is measured as the payments that fall inside the limit window: from
   * today to the end of the period or of the calendar year. The yearly limit starts again in January,
   * so there a full year of payments must fit the limit too. `remainingMonths` replaces that count.
   * For a changed monthly gift pass its new amount and `nextPayment`.
   */
  public async checkEligibility(
    tenantId: string,
    personId: string,
    amountCents: number,
    address: { country?: string; state?: string },
    options?: EligibilityOptions,
  ): Promise<DonationEligibility> {
    const campaignId = options?.campaignId ?? (await this.campaignsRepo.resolveForWrite({ tenant_id: tenantId }));
    const window = await this.resolveLimitWindow(tenantId, personId, campaignId);
    const { limitCents, cumulative, periodName } = window;
    // A changed monthly gift can have no payment left in the window; a new gift always has one.
    const fewestPayments = options?.nextPayment ? 0 : 1;
    const payments = options?.isRecurring
      ? (options.remainingMonths ?? paymentsInWindow(window, options.nextPayment ?? new Date()))
      : 1;
    const effectiveAmount = amountCents * Math.max(fewestPayments, payments);

    if (effectiveAmount > 0 && cumulative + effectiveAmount > limitCents) {
      const money = await this.workspaceMoney(tenantId);
      const allowedAmount = money(Math.max(0, limitCents - cumulative));
      const periodLabel = periodName ? `during the "${periodName}" period` : 'this year';
      const limitLabel = money(limitCents);
      return {
        eligible: false,
        reason: `Donation exceeds the maximum limit of ${limitLabel} ${periodLabel}. Already donated: ${money(cumulative)}. Maximum additional allowed: ${allowedAmount}.`,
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

    // Residency check
    const restrictResidency = (await this.getSettingVal(tenantId, 'donations.restrict_residency')) === true;
    const allowedCountries = String((await this.getSettingVal(tenantId, 'donations.allowed_countries')) || '').trim();
    const allowedRegions = String((await this.getSettingVal(tenantId, 'donations.allowed_regions')) || '').trim();

    if (restrictResidency) {
      const country = normalizeCountryCode(address.country || '');
      const state = (address.state || '').trim().toUpperCase();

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
      }

      return { url: successUrl, mock: true };
    }

    // Create a one-off price for this amount (monthly) — a Connect direct charge on the tenant's
    // account; the platform fee on recurring gifts is percent-only (application_fee_percent).
    const currency = await this.resolveStripeCurrency(auth.tenant_id);
    // The webhook records the pledge under this campaign, and every later payment under the pledge's.
    const campaignMetadata = { campaignId };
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
            ...campaignMetadata,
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
          ...campaignMetadata,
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

  public async recordNewPledge(
    tenantId: string,
    personId: string,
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
  ): Promise<Selectable<Models['donation_pledges']>> {
    const existing = await this.pledgesRepo.findByStripeSubscriptionId(tenantId, stripeSubscriptionId);

    if (existing) return existing;

    // Which fund the pledge belongs to (§15); Stripe-path pledges without an
    // explicit campaign land in the office context.
    const resolvedCampaignId = await this.resolveGiftCampaign(tenantId, campaignId, paidCampaignId);

    const person = await this.relatedRepo.findPersonNameAndEmail(tenantId, personId);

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

      // "Donor" is derived from donations/pledges data (§15) — no tag to maintain.

      await this.relatedRepo.insertPersonActivity(
        {
          tenant_id: tenantId,
          user_id: userId,
          person_id: personId,
          activity: `Started a monthly pledge of ${formatMoney(monthlyAmountCents, toWorkspaceCurrency(currency))}/month`,
        },
        trx,
      );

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
    /** Null only for a payment on a pledge whose donor's record is gone. */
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
  ): Promise<Selectable<Models['donations']>> {
    // Which fund the gift belongs to (§15); Stripe-path gifts without an
    // explicit campaign land in the office context.
    const resolvedCampaignId = await this.resolveGiftCampaign(tenantId, campaignId, paidCampaignId);

    // The donor's name and email now, or the copy kept on the pledge when the donor's record is gone.
    const pledgeDonor = !personId && pledgeId ? await this.pledgesRepo.findPledgeById(tenantId, pledgeId) : undefined;
    const person = personId ? await this.relatedRepo.findPersonNameAndEmail(tenantId, personId) : pledgeDonor;

    const currency = await this.resolveStoredCurrency(tenantId, chargedCurrency);
    const { isFirstGift, record } = await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        // The 'donation_recorded' automation trigger promises "a one-time gift or the first of a
        // recurring plan", so a pledge fires it once and later installments do not. Checked
        // inside the transaction, before the insert, so it sees only earlier gifts.
        const earlierPledgeGift = pledgeId
          ? await this.getRepo().findSucceededGiftOfPledge(trx, tenantId, pledgeId)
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
          method,
          // Only set for a backdated entry; otherwise the column default (now) stands.
          ...(receivedAt ? { created_at: receivedAt } : {}),
        });

        if (!inserted) {
          // Tenant-scoped, so an id already held by ANOTHER workspace throws here and is never
          // mistaken for success (the constraint is across all workspaces).
          const alreadyRecorded = await this.getRepo().getByStripeSessionIdOrThrow(trx, tenantId, sessionId);
          return { isFirstGift: false, record: alreadyRecorded };
        }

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
        if (personId) {
          await this.relatedRepo.insertPersonActivityBestEffort(
            {
              tenant_id: tenantId,
              user_id: userId,
              person_id: personId,
              activity: `Collected a donation of ${formatMoney(amountCents, toWorkspaceCurrency(currency))}`,
            },
            trx,
          );
        }

        // No pledge at all, or the pledge's first successful gift.
        return { isFirstGift: !earlierPledgeGift, record: inserted };
      });

    if (isFirstGift && personId) {
      try {
        // Starts the 'donation_recorded' automations (the trigger name in the Zod enum + UI card).
        await emitDomainEvent({ type: 'donation.first_gift_recorded', tenantId, personId });
      } catch (workflowErr) {
        logger.error({ err: workflowErr }, 'Failed to trigger workflow on donation_recorded');
      }
    }

    return record;
  }

  /**
   * Reverse a donation because Stripe reported a full refund or a lost chargeback. Flips the status
   * to a terminal reversed state (so it drops out of contribution totals, which count only
   * 'succeeded'), stamps refunded_at, and records an activity entry. Idempotent — a duplicate or
   * retried webhook for the same reversal is a no-op. A full refund is final: a later dispute on the
   * same gift changes nothing, because winning it would count money that was given back. Returns true
   * when a donation matched.
   */
  public async reverseDonation(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; invoiceId: string | null; status: ReversedStatus },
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

        await this.getRepo().setStatusAndRefundedAt(trx, {
          tenant_id: tenantId,
          id: donation.id,
          status: opts.status,
          refunded_at: new Date(),
        });

        // A reversed gift may not keep an uncancelled receipt (per-gift receipts cancel; a
        // cumulative receipt covering it cancels + flags reissue; statements regenerate on rerun).
        const receiptsController = new DonationReceiptsController();
        await receiptsController.cancelReceiptsForReversedDonation(
          trx,
          tenantId,
          userId,
          donation.id,
          opts.status === DONATION_STATUS.refunded ? 'refunded' : 'disputed (chargeback)',
        );

        if (donation.person_id) {
          const verb = opts.status === DONATION_STATUS.refunded ? 'refunded' : 'disputed (chargeback)';
          await this.relatedRepo.insertPersonActivityBestEffort(
            {
              tenant_id: tenantId,
              user_id: userId,
              person_id: donation.person_id,
              activity: `Donation of ${formatMoney(donation.amount, toWorkspaceCurrency(donation.currency))} ${verb}`,
            },
            trx,
          );
        }
      });
    return true;
  }

  /**
   * Record that part of a gift was refunded. `refundedCents` is Stripe's running total for the charge,
   * so a repeated or older event is not larger than what is stored and changes nothing. The gift stays
   * 'succeeded' and counts for the amount kept; its receipts are cancelled and flagged for reissue.
   * Returns true when a donation matched.
   */
  public async recordPartialRefund(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; invoiceId: string | null; refundedCents: number },
  ): Promise<boolean> {
    const { paymentIntentId, invoiceId, refundedCents } = opts;
    const found = await this.getRepo().findByPaymentIntentOrInvoice(tenantId, paymentIntentId, invoiceId);
    if (!found) return false;
    if (refundedCents >= found.amount) {
      return this.reverseDonation(tenantId, userId, { paymentIntentId, invoiceId, status: DONATION_STATUS.refunded });
    }

    await this.getRepo()
      .db.transaction()
      .execute(async (trx) => {
        // Locked before comparing, so two refund events handled at once cannot store the smaller total.
        const donation = await this.getRepo().lockDonationById(trx, tenantId, found.id);
        if (donation.status === DONATION_STATUS.refunded || refundedCents <= donation.refunded_amount) return;

        await this.getRepo().setRefundedAmount(trx, tenantId, donation.id, refundedCents);
        await new DonationReceiptsController().cancelReceiptsForPartialRefund(trx, tenantId, userId, donation.id);

        if (donation.person_id) {
          const money = (cents: number): string => formatMoney(cents, toWorkspaceCurrency(donation.currency));
          await this.relatedRepo.insertPersonActivity(
            {
              tenant_id: tenantId,
              user_id: userId,
              person_id: donation.person_id,
              activity: `${money(refundedCents)} of a ${money(donation.amount)} donation refunded, ${money(donation.amount - refundedCents)} kept`,
            },
            trx,
          );
        }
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
    opts: { paymentIntentId: string | null; invoiceId: string | null },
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

        // Deliberately NO automatic receipt reissue on a won chargeback: the cancelled receipt's
        // serial is burned (a successor must print "cancels and replaces"), so a human reissues
        // from the receipts list where the cancelled receipt is surfaced.
        if (donation.person_id) {
          await this.relatedRepo.insertPersonActivityBestEffort(
            {
              tenant_id: tenantId,
              user_id: userId,
              person_id: donation.person_id,
              activity: `Donation of ${formatMoney(donation.amount, toWorkspaceCurrency(donation.currency))} chargeback resolved in your favour`,
            },
            trx,
          );
        }
      });
    return true;
  }
}
