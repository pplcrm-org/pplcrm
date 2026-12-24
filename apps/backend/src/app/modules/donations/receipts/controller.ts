import type { ReceiptRegimeId } from '@common';
import type { Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseController } from '../../../lib/base.controller';
import { SettingsRepo } from '../../settings/repositories/settings.repo';
import { DonationRelatedRepo } from '../repositories/donation-related.repo';
import { DonationsRepo } from '../repositories/donations.repo';
import { ReceiptsRepo, type ReceiptRow } from '../repositories/receipts.repo';
import { ReceiptCancellationService, type KeptAmountChange } from './services/receipt-cancellation.service';
import { ReceiptIssuanceService } from './services/receipt-issuance.service';
import { ReceiptLookupsService } from './services/receipt-lookups.service';
import { ReceiptPdfService } from './services/receipt-pdf.service';
import { ReceiptSettingsService } from './services/receipt-settings.service';
import type { ReceiptsDeps, ReceiptWorkspaceSettings } from './services/receipt-service.base';
import { YearEndStatementsService } from './services/year-end-statements.service';

export type { ReceiptWorkspaceSettings } from './services/receipt-service.base';

/**
 * The donation tax-receipt module's entry point for the tRPC router, the job handlers and the
 * donations module.
 *
 * Each method hands the call to the service in `./services` that holds the work; this class
 * only builds those services over one shared set of repositories.
 */
export class DonationReceiptsController extends BaseController<'donation_receipts', ReceiptsRepo> {
  private readonly settings: ReceiptSettingsService;
  private readonly lookups: ReceiptLookupsService;
  private readonly issuance: ReceiptIssuanceService;
  private readonly cancellation: ReceiptCancellationService;
  private readonly pdf: ReceiptPdfService;
  private readonly yearEnd: YearEndStatementsService;

  constructor() {
    super(new ReceiptsRepo());
    const deps: ReceiptsDeps = {
      repo: this.getRepo(),
      settingsRepo: new SettingsRepo(),
      donationsRepo: new DonationsRepo(),
      relatedRepo: new DonationRelatedRepo(),
    };
    this.settings = new ReceiptSettingsService(deps);
    this.lookups = new ReceiptLookupsService(deps, this.settings);
    this.issuance = new ReceiptIssuanceService(deps, this.settings, this.lookups);
    this.cancellation = new ReceiptCancellationService(deps, this.settings, this.lookups, this.issuance);
    this.pdf = new ReceiptPdfService(deps, this.settings, this.lookups);
    this.yearEnd = new YearEndStatementsService(deps, this.settings, this.lookups, this.issuance);
  }

  public loadSettings(tenantId: string): Promise<ReceiptWorkspaceSettings> {
    return this.settings.loadSettings(tenantId);
  }

  public getReceiptSettingsStatus(tenantId: string): Promise<{
    regime: ReceiptRegimeId | null;
    complete: boolean;
    missing: string[];
    advisory: string[];
    advisoryMessage: string | null;
    externalIssuance: boolean;
    message: string | null;
  }> {
    return this.settings.getReceiptSettingsStatus(tenantId);
  }

  public issueReceipt(
    auth: { tenant_id: string; user_id: string },
    donationId: string,
    opts: { advantageCents?: number; advantageDescription?: string },
  ): Promise<ReceiptRow> {
    return this.issuance.issueReceipt(auth, donationId, opts);
  }

  public issueAcknowledgement(
    tenantId: string,
    donationId: string,
    userId: string,
    /**
     * `email: false` stores the PDF and sends nothing. Used by the backfill over gifts recorded
     * before acknowledgements existed: mailing a donor a receipt for a gift from four months ago
     * is worse than the gap it fills.
     */
    opts: { email?: boolean; replacesReceiptId?: string } = {},
  ): Promise<{ receipt: ReceiptRow | null; skipped?: string }> {
    return this.issuance.issueAcknowledgement(tenantId, donationId, userId, opts);
  }

  public issueCumulativeReceipt(
    auth: { tenant_id: string; user_id: string },
    personId: string,
    year: number,
    opts: { advantageCents?: number; advantageDescription?: string },
  ): Promise<ReceiptRow> {
    return this.issuance.issueCumulativeReceipt(auth, personId, year, opts);
  }

  public retryReceiptPdf(auth: { tenant_id: string; user_id: string }, receiptId: string): Promise<ReceiptRow> {
    return this.issuance.retryReceiptPdf(auth, receiptId);
  }

  public cancelReceipt(
    auth: { tenant_id: string; user_id: string },
    receiptId: string,
    reason: string,
  ): Promise<ReceiptRow> {
    return this.cancellation.cancelReceipt(auth, receiptId, reason);
  }

  public reissueReceipt(
    auth: { tenant_id: string; user_id: string },
    receiptId: string,
    reason?: string,
  ): Promise<ReceiptRow> {
    return this.cancellation.reissueReceipt(auth, receiptId, reason);
  }

  public cancelReceiptsForPartialRefund(
    trx: Transaction<Models>,
    tenantId: string,
    userId: string,
    donationId: string,
    change?: KeptAmountChange,
  ): Promise<void> {
    return this.cancellation.cancelReceiptsForPartialRefund(trx, tenantId, userId, donationId, change);
  }

  public cancelReceiptsForReversedDonation(
    trx: Transaction<Models>,
    tenantId: string,
    userId: string,
    donationId: string,
    verb: 'refunded' | 'disputed (chargeback)',
  ): Promise<void> {
    return this.cancellation.cancelReceiptsForReversedDonation(trx, tenantId, userId, donationId, verb);
  }

  public listReceipts(tenantId: string, filters: Parameters<ReceiptsRepo['listReceipts']>[1]): Promise<ReceiptRow[]> {
    return this.pdf.listReceipts(tenantId, filters);
  }

  public previewReceipt(tenantId: string): Promise<{ pdfBase64: string }> {
    return this.pdf.previewReceipt(tenantId);
  }

  public loadSignatureImage(tenantId: string, fileId: string | null): Promise<Buffer | null> {
    return this.settings.loadSignatureImage(tenantId, fileId);
  }

  public buildPdfForAcknowledgement(tenantId: string, receipt: ReceiptRow): Promise<Buffer> {
    return this.pdf.buildPdfForAcknowledgement(tenantId, receipt);
  }

  public buildPdfForReceipt(tenantId: string, receipt: ReceiptRow): Promise<Buffer> {
    return this.pdf.buildPdfForReceipt(tenantId, receipt);
  }

  public cumulativeIssuanceSettings(tenantId: string): Promise<ReceiptWorkspaceSettings | null> {
    return this.settings.cumulativeIssuanceSettings(tenantId);
  }

  public generateYearEndDocumentForDonor(
    tenantId: string,
    personId: string,
    year: number,
    userId: string,
    issuanceSettings: ReceiptWorkspaceSettings | null,
  ): Promise<ReceiptRow | null> {
    return this.yearEnd.generateYearEndDocumentForDonor(tenantId, personId, year, userId, issuanceSettings);
  }

  public generateStatementForDonor(
    tenantId: string,
    personId: string,
    year: number,
    userId: string,
  ): Promise<ReceiptRow | null> {
    return this.yearEnd.generateStatementForDonor(tenantId, personId, year, userId);
  }

  public getStatementGifts(
    tenantId: string,
    receiptId: string,
  ): Promise<{ gift_date: string; amount_cents: number; method: string }[]> {
    return this.yearEnd.getStatementGifts(tenantId, receiptId);
  }

  public runYearEndStatements(auth: { tenant_id: string; user_id: string }, year: number): Promise<{ runId: string }> {
    return this.yearEnd.runYearEndStatements(auth, year);
  }

  public getStatementRun(tenantId: string, runId: string) {
    return this.yearEnd.getStatementRun(tenantId, runId);
  }

  public listStatementRuns(tenantId: string) {
    return this.yearEnd.listStatementRuns(tenantId);
  }
}
