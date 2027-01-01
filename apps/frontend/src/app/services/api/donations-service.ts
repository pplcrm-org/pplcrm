import { Service, inject } from '@angular/core';
import type { DonationAddressType, StripeConnectCountry } from '@common';
import type {
  DataExportRecordType,
  ExportCsvInputType,
  ExportCsvResponseType,
  QueueExportInputType,
  QuickBooksExportSettings,
  getAllOptionsType,
} from '../../../../../../libs/common/src';
import { CampaignContextService, selectedCampaignId } from '../campaign-context.service';
import { AbstractAPIService } from './abstract-api.service';
import { DonationsChangedService } from './donations-changed.service';
import type { RouterOutputs } from './trpc-types';

/** Which slice of the ledger the grid asks for — the One-time tab excludes pledge installments. */
export type DonationsListScope = 'all' | 'one-time';

export type DonationLedgerRow = RouterOutputs['donations']['getAll']['rows'][number];
export type DonationLedgerSummary = RouterOutputs['donations']['getLedgerSummary'];
export type DonationPageTotals = RouterOutputs['donations']['getPageTotals'][number];

/** For reads whose only user shows a failure itself. */
const CALLER_SHOWS_FAILURE = { context: { skipErrorHandler: true } };

@Service()
export class DonationsService extends AbstractAPIService<'donations', Record<string, unknown>> {
  protected override readonly endpointName = 'donations';

  /**
   * Raised after every successful write below, so a donations grid that did not initiate the write
   * still reloads. See {@link DonationsChangedService} for why the grid's own refresh signal is not
   * enough on its own.
   */
  private readonly changed = inject(DonationsChangedService);
  private readonly campaignContext = inject(CampaignContextService);

  /**
   * Fixed scope this instance's getAll requests carry, sent as the `donation_scope` filter-model
   * key. The donations page provides a component-scoped instance and sets this once from its
   * route, so the All and One-time tabs never share one mutable scope.
   */
  public listScope: DonationsListScope = 'all';

  // ── The donations grid (AbstractAPIService contract) ────────────────────────

  public getAll(options?: getAllOptionsType): Promise<RouterOutputs['donations']['getAll']> {
    return this.api.donations.getAll.query(this.inScope(options), { signal: this.ac.signal });
  }

  /** The same options, limited to the gifts of this instance's tab. */
  private inScope(options: getAllOptionsType): getAllOptionsType {
    return {
      ...(options ?? {}),
      filterModel: { ...(options?.filterModel ?? {}), donation_scope: { value: this.listScope } },
    };
  }

  /** The gifts of this tab. The file has columns of its own, so the ones on the page are not sent. */
  public override queueExport(input: QueueExportInputType): Promise<DataExportRecordType> {
    return super.queueExport({ ...input, options: this.inScope(input.options), columns: undefined });
  }

  /** Gifts and refunds of a period as journal entries. No filter of the page applies to them. */
  public queueQuickBooksExport(quickbooks: QuickBooksExportSettings): Promise<DataExportRecordType> {
    return super.queueExport({
      entity: 'donations_quickbooks',
      options: {},
      fileName: `quickbooks-journal-${quickbooks.from}-to-${quickbooks.to}.csv`,
      quickbooks,
    });
  }

  /** Donations have no archive concept — the grid never shows the archive toggle. */
  public getAllArchived(_options?: getAllOptionsType): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    return Promise.resolve({ rows: [], count: 0 });
  }

  public count(): Promise<number> {
    return this.getAll({ startRow: 0, endRow: 1 }).then((res) => res.count ?? 0);
  }

  /** Gifts are recorded through the Record-donation dialog, never through the grid. */
  public add(_row: Record<string, unknown>): Promise<unknown> {
    return Promise.reject(new Error('Record donations through the Record donation dialog'));
  }

  public addMany(_rows: Record<string, unknown>[]): Promise<unknown> {
    return Promise.resolve([]);
  }

  /** Amounts and receipt state have legal side effects — edits go through the gift page only. */
  public update(_id: string, _data: Record<string, unknown>): Promise<unknown> {
    return Promise.reject(new Error('Donations cannot be edited inline'));
  }

  public getById(id: string): Promise<unknown> {
    return this.getDonation(id);
  }

  public attachTag(_id: string, _tag_name: string): Promise<unknown> {
    return Promise.resolve();
  }

  public detachTag(_id: string, _tag_name: string): Promise<unknown> {
    return Promise.resolve(false);
  }

  public getTags(_id: string): Promise<string[]> {
    return Promise.resolve([]);
  }

  public exportCsv(_input: ExportCsvInputType): Promise<ExportCsvResponseType> {
    return Promise.reject(new Error('Donations are exported through the export queue'));
  }

  /** Header-tile aggregates for the donations page, computed server-side. */
  public getLedgerSummary(scope: DonationsListScope): Promise<DonationLedgerSummary> {
    // The donations page says itself that the totals could not be loaded.
    return this.api.donations.getLedgerSummary.query({ scope }, { signal: this.ac.signal, ...CALLER_SHOWS_FAILURE });
  }

  /** Gifts and money raised for each donation page. A page without a counted gift has no entry. */
  public getPageTotals(): Promise<DonationPageTotals[]> {
    // The pages that show these put a dash where a number could not be read.
    return this.api.donations.getPageTotals.query(undefined, { signal: this.ac.signal, ...CALLER_SHOWS_FAILURE });
  }

  // ── One-time donations ──────────────────────────────────────────────────────

  public getHistory(personId: string, context?: { skipErrorHandler: boolean }) {
    return this.api.donations.getPersonDonationHistory.query(personId, context ? { context } : undefined);
  }

  /** What the people of one household or company gave together. The caller says when it fails. */
  public getGroupGiving(group: { household_id: string } | { company_id: string }) {
    return this.api.donations.getGroupGiving.query(group, { context: { skipErrorHandler: true } });
  }

  /** One gift + receipt state, for the /donations/:id detail page. */
  public getDonation(donationId: string, context?: { skipErrorHandler: boolean }) {
    return this.api.donations.getDonation.query(donationId, context ? { context } : undefined);
  }

  /** Given so far and still allowed, for the selected campaign: the one that a gift from this page is for. */
  public async getStats(personId: string, context?: { skipErrorHandler: boolean }) {
    const campaign_id = await selectedCampaignId(this.campaignContext, { silent: context?.skipErrorHandler });
    return this.api.donations.getDonationStats.query({ personId, campaign_id }, context ? { context } : undefined);
  }

  public checkEligibility(payload: {
    personId: string;
    amountCents: number;
    address: { country?: string; state?: string };
    isRecurring?: boolean;
    remainingMonths?: number;
    /** The campaign the gift is for; its own limit applies. Omitted means the office. */
    campaign_id?: string;
  }) {
    return this.api.donations.checkEligibility.query(payload);
  }

  public createCheckout(payload: {
    personId: string;
    amountCents: number;
    address: { country?: string; state?: string };
    campaign_id?: string;
  }) {
    return this.api.donations.createCheckout.mutate(payload);
  }

  /** The caller reports a failure itself: only it can say what to check before taking another payment. */
  public async confirmDonation(sessionId: string) {
    const donation = await this.api.donations.confirmDonation.mutate(
      { sessionId },
      { context: { skipErrorHandler: true } },
    );
    this.changed.notify();
    return donation;
  }

  /** Record an offline gift (Fig. 15 "Record donation" dialog) — cash, check, or bank transfer.
   * The mailing address is required: receipts must print one, so no gift is recorded without it. */
  public async recordDonation(payload: {
    personId: string;
    amountCents: number;
    method: 'card' | 'check' | 'cash' | 'bank_transfer';
    /** Which fund the gift joins (§15). Omitted means the office fund. */
    campaign_id?: string;
    /** "YYYY-MM-DD", the day the gift was received. Omitted means today; a future date is refused. */
    gift_date?: string;
    address: DonationAddressType;
  }) {
    const donation = await this.api.donations.recordDonation.mutate(payload);
    this.changed.notify();
    return donation;
  }

  public async confirmMockDonation(payload: {
    personId: string;
    amountCents: number;
    sessionId: string;
    province: string;
    country: string;
  }) {
    const donation = await this.api.donations.confirmMockDonation.mutate(payload, {
      context: { skipErrorHandler: true },
    });
    this.changed.notify();
    return donation;
  }

  // ── Recurring pledges ───────────────────────────────────────────────────────

  public createRecurringCheckout(payload: {
    personId: string;
    monthlyAmountCents: number;
    address: { country?: string; state?: string };
    campaign_id?: string;
  }) {
    return this.api.donations.createRecurringCheckout.mutate(payload);
  }

  public async confirmMockPledge(payload: {
    personId: string;
    monthlyAmountCents: number;
    mockSubId: string;
    province: string;
    country: string;
  }) {
    const pledge = await this.api.donations.confirmMockPledge.mutate(payload);
    this.changed.notify();
    return pledge;
  }

  public listPledges() {
    return this.api.donations.listPledges.query(undefined, { context: { skipErrorHandler: true } });
  }

  public getPersonPledges(personId: string, context?: { skipErrorHandler: boolean }) {
    return this.api.donations.getPersonPledges.query(personId, context ? { context } : undefined);
  }

  /** Cancelling a pledge changes the "Monthly Donors" tile on the ledger, so it ticks too. */
  public async cancelPledge(pledgeId: string) {
    const result = await this.api.donations.cancelPledge.mutate({ pledgeId });
    this.changed.notify();
    return result;
  }

  // ── Donation periods ────────────────────────────────────────────────────────

  public getDonationPeriods() {
    return this.api.donations.getDonationPeriods.query();
  }

  public createDonationPeriod(payload: {
    name: string;
    start_date: string;
    end_date?: string | null;
    limit_amount: number;
    /** The campaign the limit is for. Omitted means the office. */
    campaign_id?: string;
  }) {
    return this.api.donations.createDonationPeriod.mutate(payload, CALLER_SHOWS_FAILURE);
  }

  public updateDonationPeriod(payload: {
    id: string;
    name?: string;
    start_date?: string;
    end_date?: string | null;
    limit_amount?: number;
    is_active?: boolean;
  }) {
    return this.api.donations.updateDonationPeriod.mutate(payload, CALLER_SHOWS_FAILURE);
  }

  public deleteDonationPeriod(id: string) {
    return this.api.donations.deleteDonationPeriod.mutate({ id }, CALLER_SHOWS_FAILURE);
  }

  /** Country / residency-acknowledged / Connect-readiness context that drives the donation settings disclaimers. */
  public getResidencyContext() {
    return this.api.donations.getResidencyContext.query();
  }

  // ── Donor giving portal (staff side) ────────────────────────────────────────

  /** Link state for the giving-portal panel on the person record. */
  public getPortalLinkStatus(personId: string) {
    return this.api.donorPortal.getLinkStatus.query({ personId }, CALLER_SHOWS_FAILURE);
  }

  /** Stops every live giving-portal link for this person immediately. */
  public revokePortalLinks(personId: string) {
    return this.api.donorPortal.revokeLinks.mutate({ personId });
  }

  /**
   * Mint a giving-portal link (and email it when the person has an address). Adds a link — it
   * never invalidates earlier ones. Returns the raw URL once so the panel can offer Copy link.
   */
  public sendPortalLink(personId: string) {
    return this.api.donorPortal.sendLink.mutate({ personId });
  }

  // ── Stripe Connect (hosted onboarding; no tenant-held secrets) ────────────────

  public getStripeConnectStatus(context?: { skipErrorHandler: boolean }) {
    return this.api.donations.getStripeConnectStatus.query(undefined, { context });
  }

  /** Create the connected account (first call) and return the Stripe-hosted onboarding URL. */
  public startStripeOnboarding(country: StripeConnectCountry) {
    return this.api.donations.startStripeOnboarding.mutate({ country });
  }

  /** Express-dashboard login link for the "Open Stripe dashboard" button. */
  public createStripeLoginLink() {
    return this.api.donations.createStripeLoginLink.mutate();
  }

  public disconnectStripe() {
    return this.api.donations.disconnectStripe.mutate();
  }
}
