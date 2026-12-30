import { TRPCError } from '@trpc/server';
import type { DonationAddressType, WorkspaceCurrency } from '@common';
import { BadRequestError, ForbiddenError, PreconditionFailedError } from '../../errors/app-errors';
import { assertMockModeAllowed, getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { dateColumnString, torontoDateString } from '../../lib/pdf/pdf-common';
import { getCachedConnectState, getConnectedAccountId } from './stripe-connect';
import { BaseController } from '../../lib/base.controller';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { DonationRelatedRepo } from './repositories/donation-related.repo';
import { DonationsRepo, type DonationPageTotals } from './repositories/donations.repo';
import { DonationPeriodsRepo } from './repositories/periods.repo';
import { DonationPledgesRepo } from './repositories/pledges.repo';
import { ReceiptsRepo } from './repositories/receipts.repo';
import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { mockPaymentAmountCentsSchema } from '../../../../../../libs/common/src/lib/schemas/donations.schema';
import type { Selectable, Transaction, Updateable } from 'kysely';
import { logger } from '../../logger';
import { tenantMayAcceptDonations } from './donation-guards';
import {
  DonationsService,
  type DonationEligibility,
  type EligibilityOptions,
  type RecurringCheckoutResult,
  type PaymentPageDonor,
  type ReversedStatus,
} from './services/donations.service';

const MOCK_PAYMENT_REFUSED_MESSAGE = 'Mock payments are only available in local Mock Mode.';
const MOCK_PAYMENT_AMOUNT_MESSAGE = 'Enter the amount in whole cents, above zero and within the card payment limit.';

/**
 * Gate for the mock-payment confirmations (`confirmMockDonation` / `confirmMockPledge`), which
 * write a "card" gift or an active pledge with no Stripe charge behind it.
 *
 * SECURITY: both are reachable by any signed-in editor through tRPC, and `confirmMockDonation`
 * also from the public `/api/forms/success` page. They are refused unless local Mock Mode was
 * explicitly opted into — the same rule `assertMockModeAllowed` applies to the billing mock
 * helpers (no Stripe key resolved AND ALLOW_MOCK_PAYMENTS, which env.ts forbids in production).
 * FORBIDDEN, not UNAUTHORIZED: the caller is signed in, so the client must not sign them out.
 *
 * The amount is re-checked here because the public page passes it straight from the query string,
 * bypassing the tRPC input schema.
 */
function assertMockPaymentAllowed(amountCents: number): void {
  try {
    assertMockModeAllowed();
  } catch {
    throw new ForbiddenError(MOCK_PAYMENT_REFUSED_MESSAGE);
  }
  if (!mockPaymentAmountCentsSchema.safeParse(amountCents).success) {
    throw new BadRequestError(MOCK_PAYMENT_AMOUNT_MESSAGE);
  }
}

/**
 * Stripe billing address → donation address snapshot. Returns null when Stripe collected nothing
 * usable (pre-address-collection sessions, some wallet payments) — issuance then falls back to
 * the household address or holds with "needs donor address".
 */
export function mapStripeBillingAddress(
  addr:
    | {
        line1?: string | null;
        line2?: string | null;
        city?: string | null;
        state?: string | null;
        postal_code?: string | null;
        country?: string | null;
      }
    | null
    | undefined,
): DonationAddressType | null {
  if (!addr?.line1 || !addr.city || !addr.country) return null;
  return {
    street: addr.line1,
    apt: addr.line2 || null,
    city: addr.city,
    state: addr.state || '',
    zip: addr.postal_code || '',
    country: addr.country,
  };
}

/**
 * A "YYYY-MM-DD" gift date from the record-donation dialog → the timestamp stored in
 * `donations.created_at`, which is the column receipts read for the printed gift date and the
 * coverage year (see the receipts controller's use of `torontoDateString`).
 *
 * Midday UTC, not midnight: receipts format the timestamp in America/Toronto, and midnight UTC
 * formats as the previous day there — the printed-date bug from REVIEW4 T1-1. Midday UTC lands on
 * the intended day in every timezone the app formats in. Past dates are unrestricted (staff enter
 * cheques months late); a date beyond {@link latestAcceptableGiftDate} is refused.
 */
export function parseGiftDate(giftDate: string, now: Date = new Date()): Date {
  const parsed = new Date(`${giftDate}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestError('That gift date is not a real date. Use YYYY-MM-DD.');
  }
  if (giftDate > latestAcceptableGiftDate(now)) {
    throw new BadRequestError('A gift cannot be dated in the future. Use today’s date or earlier.');
  }
  return parsed;
}

/**
 * The latest gift date the server accepts: the day after today in America/Toronto.
 *
 * The dialog pre-fills the gift date with the recorder's own calendar day, which can be one day
 * ahead of Toronto's (London between midnight and about 5am, mornings in Sydney). Refusing that
 * pre-filled value made the dialog reject its own default. No inhabited timezone runs more than a
 * day ahead of Toronto, so one day of slack covers every recorder while still refusing a date
 * genuinely in the future.
 *
 * Computed by adding a day to the Toronto calendar date rather than adding 24 hours to the
 * instant: on the November clock change a 24-hour jump lands back on the same Toronto day.
 */
function latestAcceptableGiftDate(now: Date): string {
  const next = new Date(`${torontoDateString(now)}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/**
 * True when Stripe refused a subscription cancel because there is nothing left to cancel: the
 * subscription is already canceled, or it no longer exists on the connected account. Either way
 * the donor's card is not being charged, so marking the pledge cancelled is honest. Every other
 * Stripe failure means the subscription may still be live and must be surfaced to the caller.
 */
export function isAlreadyCancelledInStripe(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = 'code' in err ? err.code : undefined;
  const message = err instanceof Error ? err.message : '';
  return code === 'resource_missing' || /no such subscription|already (been )?canceled/i.test(message);
}

export class DonationsController extends BaseController<'donations', DonationsRepo> {
  private periodsRepo = new DonationPeriodsRepo();
  private pledgesRepo = new DonationPledgesRepo();
  private receiptsRepo = new ReceiptsRepo();
  private relatedRepo = new DonationRelatedRepo();
  private campaignsRepo = new CampaignsRepo();

  /**
   * Holds the eligibility check, the checkouts and the recording of payment outcomes
   * (`services/donations.service.ts`). Built in the constructor from the repositories above, so
   * there is one instance of each.
   */
  private readonly service: DonationsService;

  constructor() {
    super(new DonationsRepo());
    this.service = new DonationsService({
      repo: this.getRepo(),
      periodsRepo: this.periodsRepo,
      pledgesRepo: this.pledgesRepo,
      relatedRepo: this.relatedRepo,
      campaignsRepo: this.campaignsRepo,
    });
  }

  /**
   * Deleting a gift has to respect its paper trail (fk_donation_receipt_items_donation):
   * a gift covered by an OFFICIAL document (tax receipt or year-end statement — issued or
   * cancelled, both are retained records that cite it) cannot be deleted; the reversal flow
   * (refund/chargeback) is how a receipted gift is undone. A gift covered only by its automatic
   * acknowledgement CAN be deleted: the acknowledgement's items are detached and the
   * acknowledgement itself is cancelled, since a thank-you note pins no legal state.
   */
  public override async delete(tenant_id: string, idToDelete: string, userId?: string) {
    const result = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await this.releaseReceiptLinksForDelete(trx, tenant_id, [idToDelete], userId);
        return this.getRepo().delete({ tenant_id, id: idToDelete }, trx);
      });
    try {
      if (userId != null) {
        await this.userActivity.log({
          tenant_id,
          user_id: userId,
          activity: 'delete',
          entity: 'donations',
          entity_id: String(idToDelete),
          quantity: 1,
          metadata: { id: idToDelete },
        });
      }
    } catch (e) {
      logger.error({ err: e }, 'Failed to log delete donation activity');
    }
    return result;
  }

  public override async deleteMany(tenant_id: string, idsToDelete: string[], userId?: string) {
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await this.releaseReceiptLinksForDelete(trx, tenant_id, idsToDelete, userId);
        return this.getRepo().deleteMany({ tenant_id, ids: idsToDelete }, trx);
      });
  }

  /** See delete()/deleteMany() above. Runs inside the same transaction as the row delete. */
  private async releaseReceiptLinksForDelete(
    trx: Transaction<Models>,
    tenant_id: string,
    ids: string[],
    userId?: string,
  ): Promise<void> {
    if (ids.length === 0) return;

    const official = await this.receiptsRepo.findOfficiallyReceiptedDonation(trx, tenant_id, ids);
    if (official) {
      throw new BadRequestError(
        'This gift is covered by an official tax receipt or year-end statement, which must be retained. ' +
          'Reverse or refund the gift instead. That cancels its receipts and keeps the record.',
      );
    }

    const ackReceipts = await this.receiptsRepo.listAcknowledgementIdsForDonations(trx, tenant_id, ids);
    if (ackReceipts.length === 0) return;
    const ackIds = ackReceipts.map((r) => String(r.id));

    await this.receiptsRepo.deleteItemsOfReceipts(trx, tenant_id, ackIds);
    await this.receiptsRepo.cancelIssuedReceiptsOfDeletedDonation(trx, tenant_id, ackIds, userId);
  }

  public async getPersonDonationsList(tenantId: string, personId: string) {
    return this.getRepo().getPersonDonationsList(tenantId, personId);
  }

  /** What the people of one household or company gave together. */
  public async getGroupGiving(tenantId: string, group: { household_id: string } | { company_id: string }) {
    return this.getRepo().getGroupGiving(tenantId, group);
  }

  public async getPersonCumulativeDonations(tenantId: string, personId: string, year: number): Promise<number> {
    return this.getRepo().getPersonCumulativeDonations(tenantId, personId, year);
  }

  /** Header-tile aggregates for the donations page, computed in SQL (see repo). */
  public async getDonationsLedgerSummary(tenantId: string, scope: 'all' | 'one-time') {
    return this.getRepo().getLedgerSummary(tenantId, scope);
  }

  /** Gifts and money raised for each donation page that has a counted gift. */
  public getDonationPageTotals(tenantId: string): Promise<DonationPageTotals[]> {
    return this.getRepo().getPageTotals(tenantId);
  }

  /** One gift with its receipt state and campaign label — the donation detail page. */
  public async getDonationDetail(tenantId: string, donationId: string) {
    // Campaigns §15 — by-id reads carry no campaign key, so the middleware guard never fires;
    // without this pin a campaign-pinned Editor could open any campaign's gift by knowing its id.
    // A pinned caller asking for another campaign's gift gets the same NOT_FOUND as a bad id.
    const pinned = pinnedCampaignId();
    const row = await this.getRepo().findDetailRow(tenantId, donationId, pinned);
    if (!row) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that donation. It may have been deleted.' });
    }
    const [withState] = await this.getRepo().withReceiptState(tenantId, [row]);
    return withState;
  }

  // ── Donation Periods ────────────────────────────────────────────────────────

  public async getDonationPeriods(tenantId: string) {
    return this.periodsRepo.getAllForTenant(tenantId);
  }

  public async createDonationPeriod(
    tenantId: string,
    userId: string,
    payload: { name: string; start_date: string; end_date?: string | null; limit_amount: number; campaign_id?: string },
  ) {
    // Contribution-limit windows are per campaign (§15).
    const campaignId = await this.campaignsRepo.resolveForWrite({
      tenant_id: tenantId,
      campaign_id: payload.campaign_id,
    });
    return this.periodsRepo.insertPeriod({
      tenant_id: tenantId,
      campaign_id: campaignId,
      name: payload.name,
      start_date: payload.start_date,
      end_date: payload.end_date ? payload.end_date : null,
      limit_amount: payload.limit_amount,
      is_active: true,
      createdby_id: userId,
      updatedby_id: userId,
    });
  }

  public async updateDonationPeriod(
    tenantId: string,
    userId: string,
    id: string,
    payload: {
      name?: string;
      start_date?: string;
      end_date?: string | null;
      limit_amount?: number;
      is_active?: boolean;
    },
  ) {
    const set: Updateable<Models['donation_periods']> = { updatedby_id: userId, updated_at: new Date() };
    if (payload.name !== undefined) set.name = payload.name;
    if (payload.start_date !== undefined) set.start_date = payload.start_date;
    if ('end_date' in payload) set.end_date = payload.end_date ?? null;
    if (payload.limit_amount !== undefined) set.limit_amount = payload.limit_amount;
    if (payload.is_active !== undefined) set.is_active = payload.is_active;

    return this.periodsRepo.updatePeriod(tenantId, id, set);
  }

  public async deleteDonationPeriod(tenantId: string, id: string) {
    await this.periodsRepo.deletePeriod(tenantId, id);
  }

  // ── Pledges ─────────────────────────────────────────────────────────────────

  public async getTenantPledgesList(tenantId: string) {
    const pledges = await this.pledgesRepo.getAllForTenant(tenantId);
    // Sent as "YYYY-MM-DD": as an instant, the day before would show in every time zone west of UTC.
    return pledges.map((pledge) => ({
      ...pledge,
      next_billing_date: pledge.next_billing_date ? dateColumnString(pledge.next_billing_date) : null,
    }));
  }

  public async getPersonPledges(tenantId: string, personId: string) {
    return this.pledgesRepo.getForPerson(tenantId, personId);
  }

  public async cancelPledge(tenantId: string, pledgeId: string, userId: string) {
    // Checked before Stripe is called, so another campaign's monthly gift is never stopped (§15).
    await this.pledgesRepo.assertWithinPin({ tenant_id: tenantId, ids: [pledgeId] });
    const pledge = await this.pledgesRepo.findPledgeById(tenantId, pledgeId);

    if (!pledge) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'We couldn’t find that pledge.' });
    }

    // Cancel in Stripe if there's a real subscription — on the tenant's connected account.
    // Nothing below marks the row cancelled unless Stripe has actually stopped charging the donor:
    // saying "cancelled" while the card is still billed monthly is the worst outcome here.
    if (pledge.stripe_subscription_id && !pledge.stripe_subscription_id.startsWith('sub_mock_') && !isMockMode) {
      const accountId = await getConnectedAccountId(tenantId);
      if (!accountId) {
        throw new PreconditionFailedError(
          'This monthly gift is billed through Stripe, but this workspace has no Stripe account connected, so the charge cannot be stopped here. Reconnect Stripe and cancel again, or cancel the subscription in your Stripe dashboard.',
        );
      }
      try {
        await getStripe().subscriptions.cancel(pledge.stripe_subscription_id, {}, { stripeAccount: accountId });
      } catch (err) {
        if (!isAlreadyCancelledInStripe(err)) {
          logger.error({ err }, 'Stripe subscription cancel failed');
          throw new PreconditionFailedError(
            'Stripe did not cancel this monthly gift, so the donor is still being charged. Try again in a minute; if it keeps failing, cancel the subscription in your Stripe dashboard.',
            undefined,
            { cause: err },
          );
        }
        logger.info({ err }, 'Stripe subscription was already cancelled; marking the pledge cancelled');
      }
    }

    return this.pledgesRepo.markCancelled(tenantId, pledgeId, userId);
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  /** The currency donors are charged in. Also shown on the public donation page. */
  public getWorkspaceCurrency(tenantId: string): Promise<WorkspaceCurrency> {
    return this.service.getWorkspaceCurrency(tenantId);
  }

  /** The countries a donor can choose on the workspace's donation pages. */
  public donorCountries(tenantId: string): Promise<readonly { code: string; name: string }[]> {
    return this.service.donorCountries(tenantId);
  }

  public calculateTaxCredit(
    amountCents: number,
    cumulativeBeforeCents: number,
    tiers: Array<{ limit: number; rate: number }>,
  ): number {
    if (!tiers || tiers.length === 0) return 0;

    const sortedTiers = tiers.toSorted((a, b) => a.limit - b.limit);
    let creditCents = 0;
    let remainingAmount = amountCents;
    let currentCumulative = cumulativeBeforeCents;

    for (const tier of sortedTiers) {
      const tierLimitCents = tier.limit * 100;

      if (currentCumulative < tierLimitCents && remainingAmount > 0) {
        const availableInTier = tierLimitCents - currentCumulative;
        const amountInTier = Math.min(remainingAmount, availableInTier);

        creditCents += amountInTier * tier.rate;
        remainingAmount -= amountInTier;
        currentCumulative += amountInTier;
      }
    }

    return Math.round(creditCents);
  }

  /**
   * Perform eligibility checks based on limit and residency restrictions.
   * For a monthly gift pass the monthly amount and `isRecurring`; see DonationsService.checkEligibility.
   */
  public async checkEligibility(
    tenantId: string,
    personId: string,
    amountCents: number,
    address: { country?: string; state?: string },
    options?: EligibilityOptions,
  ): Promise<DonationEligibility> {
    // The campaign comes from the browser here, so it is checked before it is used.
    const campaignId = await this.campaignsRepo.resolveForWrite({
      tenant_id: tenantId,
      campaign_id: options?.campaignId,
    });
    return this.service.checkEligibility(tenantId, personId, amountCents, address, { ...options, campaignId });
  }

  /**
   * What a person has given to one campaign, what is still to come on their monthly gifts, and what that
   * campaign's limit still leaves: the largest one-time gift that `checkEligibility` accepts. Without a
   * campaign: the caller's own, or the office. An archived campaign takes no gifts, but can be looked at.
   */
  public async getDonationStats(tenantId: string, personId: string, requestedCampaignId?: string) {
    const campaignId = await this.campaignsRepo.resolveForRead({
      tenant_id: tenantId,
      campaign_id: requestedCampaignId,
    });
    const { limitCents, cumulative, scheduled, periodName } = await this.service.resolveLimitWindow(
      tenantId,
      personId,
      campaignId,
    );
    return {
      cumulativeAmount: cumulative / 100,
      scheduledAmount: scheduled / 100,
      limitAmount: limitCents / 100,
      remainingAmount: Math.max(0, limitCents - cumulative - scheduled) / 100,
      periodName,
    };
  }

  /** Whether this tenant has acknowledged residency settings and may accept donations (fail-closed).
   * Used by the public donation page to gate rendering before showing a live donation form. */
  public mayAcceptDonations(tenantId: string): Promise<boolean> {
    return tenantMayAcceptDonations(this.service.settingsLookup, tenantId);
  }

  /**
   * Context the donation UI needs to show the right residency disclaimer and Stripe affordances:
   * the tenant's country, whether residency has been acknowledged (the fail-closed gate), and
   * Connect readiness. Shape is depended on by the frontend — keep name/fields stable.
   */
  public async getResidencyContext(tenantId: string): Promise<{
    country: string | null;
    residencyAcknowledged: boolean;
    stripeConnected: boolean;
  }> {
    const tenant = await this.relatedRepo.findTenantCountry(tenantId);
    const residencyAcknowledged = await tenantMayAcceptDonations(this.service.settingsLookup, tenantId);
    // Connect readiness (cached; mock mode reads as connected) — lets the fundraising editor gate
    // "connect Stripe first" without a second round-trip.
    const connectState = await getCachedConnectState(tenantId);
    return {
      country: tenant?.country != null ? String(tenant.country) : null,
      residencyAcknowledged,
      stripeConnected: connectState.chargesEnabled,
    };
  }

  // ── One-time Checkout ────────────────────────────────────────────────────────

  public createCheckoutSession(
    auth: { tenant_id: string; user_id: string },
    personId: string,
    amountCents: number,
    address: { country?: string; state?: string },
    customUrls?: { successUrl?: string; cancelUrl?: string },
    campaignId?: string,
  ): Promise<{ url: string | null }> {
    return this.service.createCheckoutSession(auth, personId, amountCents, address, customUrls, undefined, campaignId);
  }

  // ── Recurring Subscription Checkout ─────────────────────────────────────────

  public createRecurringCheckoutSession(
    auth: { tenant_id: string; user_id: string },
    personId: string,
    monthlyAmountCents: number,
    address: { country?: string; state?: string },
    customUrls?: { successUrl?: string; cancelUrl?: string },
    campaignId?: string,
  ): Promise<RecurringCheckoutResult> {
    return this.service.createRecurringCheckoutSession(
      auth,
      personId,
      monthlyAmountCents,
      address,
      customUrls,
      undefined,
      campaignId,
    );
  }

  // ── Confirm Flows ────────────────────────────────────────────────────────────

  public async confirmDonation(tenantId: string, userId: string, sessionId: string) {
    const existing = await this.getRepo().findByStripeSessionId(tenantId, sessionId);

    if (existing) {
      return { success: true, donation: existing };
    }

    if (sessionId.startsWith('cs_mock_')) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'This is a test payment. Confirm it on the test payment page.',
      });
    }

    const accountId = await getConnectedAccountId(tenantId);
    if (isMockMode || !accountId) {
      throw new PreconditionFailedError('Connect your Stripe account under Workspace → Donations first.');
    }

    const session = await getStripe().checkout.sessions.retrieve(sessionId, {}, { stripeAccount: accountId });
    if (session.payment_status !== 'paid') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Stripe has not confirmed this payment yet. Wait a minute, then try again.',
      });
    }

    const personId = await this.service.resolvePaidDonor(tenantId, String(session.metadata?.['personId']));
    const amountCents = Number(session.metadata?.['amount']);
    const province = String(session.metadata?.['residencyProvince'] || '');
    const country = String(session.metadata?.['residencyCountry'] || '');

    const record = await this.recordSuccessfulDonation(
      tenantId,
      personId,
      amountCents,
      sessionId,
      province,
      country,
      userId,
      undefined,
      'card',
      undefined,
      session.payment_intent ? String(session.payment_intent) : null,
      mapStripeBillingAddress(session.customer_details?.address),
      undefined,
      session.currency,
      session.metadata?.['campaignId'],
      session.customer_details ?? undefined,
      session.metadata?.['formMailJobId'],
      session.metadata?.['formId'],
    );
    return { success: true, donation: record };
  }

  public async confirmMockDonation(
    tenantId: string,
    userId: string,
    personId: string,
    amountCents: number,
    sessionId: string,
    province: string,
    country: string,
    /** The emails of the public form that took the payment, which waited for it. */
    formMailJobId?: string,
    /** The public donation form that took the payment. */
    formId?: string,
  ) {
    // First, before any read or write: outside local Mock Mode this path must do nothing at all.
    assertMockPaymentAllowed(amountCents);

    const existing = await this.getRepo().findByStripeSessionId(tenantId, sessionId);

    if (existing) {
      return { success: true, donation: existing };
    }

    const record = await this.recordSuccessfulDonation(
      tenantId,
      personId,
      amountCents,
      sessionId,
      province,
      country,
      userId,
      undefined,
      'card',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      formMailJobId,
      formId,
    );
    return { success: true, donation: record };
  }

  /**
   * Confirm a mock recurring pledge from the frontend (no real Stripe).
   */
  public async confirmMockPledge(
    tenantId: string,
    userId: string,
    personId: string,
    monthlyAmountCents: number,
    mockSubId: string,
    province: string,
    country: string,
    /** The emails of the public form that took the payment, which waited for it. */
    formMailJobId?: string,
    /** The public donation form that took the payment. */
    formId?: string,
  ) {
    assertMockPaymentAllowed(monthlyAmountCents);

    return this.service.recordNewPledge(
      tenantId,
      personId,
      monthlyAmountCents,
      mockSubId,
      null,
      province,
      country,
      userId,
      undefined,
      undefined,
      undefined,
      undefined,
      formMailJobId,
      formId,
    );
  }

  // ── Internal Write Helpers ───────────────────────────────────────────────────

  public recordNewPledge(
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
    /** The campaign whose donation form took the payment, read back from Stripe. */
    paidCampaignId?: string | null,
  ): Promise<Selectable<Models['donation_pledges']>> {
    return this.service.recordNewPledge(
      tenantId,
      personId,
      monthlyAmountCents,
      stripeSubscriptionId,
      stripeCustomerId,
      province,
      country,
      userId,
      campaignId,
      chargedCurrency,
      paidCampaignId,
    );
  }

  /** Record an offline gift (spec §12, Fig. 15 "Record donation" dialog) — cash, check, or bank
   * transfer collected outside the Stripe checkout flow. Shares the tagging/activity-log/workflow
   * wiring with the Stripe path so offline and online gifts show up identically on the person's
   * Donations tab and Activity log. */
  public async recordManualDonation(
    auth: { tenant_id: string; user_id: string },
    personId: string,
    amountCents: number,
    method: 'card' | 'check' | 'cash' | 'bank_transfer',
    campaignId: string | undefined,
    address: DonationAddressType,
    giftDate?: string,
  ): Promise<Selectable<Models['donations']>> {
    const person = await this.relatedRepo.findPersonId(auth.tenant_id, personId);
    if (!person) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Choose who gave this gift. Receipts need a name.' });
    }
    // Zod enforces the shape; this guards direct callers. No gift without a mailing address —
    // official receipts must print one.
    if (!address?.street || !address.city || !address.state || !address.zip || !address.country) {
      throw new BadRequestError('Enter the donor’s mailing address. Receipts need it.');
    }

    return this.recordSuccessfulDonation(
      auth.tenant_id,
      personId,
      amountCents,
      null,
      '',
      '',
      auth.user_id,
      undefined,
      method,
      campaignId,
      undefined,
      address,
      giftDate ? parseGiftDate(giftDate) : undefined,
    );
  }

  /**
   * Record a gift. A `sessionId` (Stripe checkout session id, or invoice id for a monthly gift) is
   * recorded at most once: when a row for it already exists, that row is returned and nothing else
   * happens (no second acknowledgement, activity entry or automation). The staff confirmation page
   * and the webhook worker both record the same checkout, possibly at the same moment, so this rests
   * on the `donations_stripe_session_id_key` unique constraint and not on a lookup beforehand.
   */
  public recordSuccessfulDonation(
    tenantId: string,
    /** Null only for a payment whose donor's record is gone. */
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
    /** The campaign whose donation form took the payment, read back from Stripe. */
    paidCampaignId?: string | null,
    /** Names the donor when `personId` is null. */
    paymentPageDonor?: PaymentPageDonor,
    /** The emails of the donation form that took the payment, which waited for it. */
    formMailJobId?: string | null,
    /** The donation form that took the payment, read back from Stripe. */
    paidFormId?: string | null,
  ): Promise<Selectable<Models['donations']>> {
    return this.service.recordSuccessfulDonation(
      tenantId,
      personId,
      amountCents,
      sessionId,
      province,
      country,
      userId,
      pledgeId,
      method,
      campaignId,
      stripePaymentIntentId,
      address,
      receivedAt,
      chargedCurrency,
      paidCampaignId,
      paymentPageDonor,
      formMailJobId,
      paidFormId,
    );
  }

  /** Reverse a gift after a full refund or a lost chargeback. Returns true when a donation matched. */
  public reverseDonation(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; invoiceId: string | null; status: ReversedStatus; at?: Date },
  ): Promise<boolean> {
    return this.service.reverseDonation(tenantId, userId, opts);
  }

  /** Record that part of a gift was refunded. Returns true when a donation matched. */
  public recordPartialRefund(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; invoiceId: string | null; refundedCents: number; at?: Date },
  ): Promise<boolean> {
    return this.service.recordPartialRefund(tenantId, userId, opts);
  }

  /** Restore a gift whose chargeback the tenant won. Returns true when a donation matched. */
  public restoreDisputedDonation(
    tenantId: string,
    userId: string,
    opts: { paymentIntentId: string | null; invoiceId: string | null; at?: Date },
  ): Promise<boolean> {
    return this.service.restoreDisputedDonation(tenantId, userId, opts);
  }
}
