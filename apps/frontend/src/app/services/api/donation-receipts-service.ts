import { Service, inject } from '@angular/core';
import type {
  CancelReceiptType,
  IssueCumulativeReceiptType,
  IssueReceiptType,
  ListReceiptsType,
  ReissueReceiptType,
  RetryReceiptPdfType,
} from '@common';
import { DonationsChangedService } from './donations-changed.service';
import { TRPCService } from './trpc-service';

/**
 * Donation receipts + year-end statements (`donationReceipts` router). Every procedure is
 * admin/owner-only server-side; the UI hides the actions from other roles rather than letting
 * them collect FORBIDDEN toasts.
 */
@Service()
export class DonationReceiptsService extends TRPCService<'donation_receipts'> {
  /** The Donations list shows each gift's receipt, so it must read again after the four actions below. */
  private readonly donationsChanged = inject(DonationsChangedService);

  public async issueReceipt(payload: IssueReceiptType) {
    const receipt = await this.api.donationReceipts.issueReceipt.mutate(payload);
    this.donationsChanged.notify();
    return receipt;
  }

  public async issueCumulativeReceipt(payload: IssueCumulativeReceiptType) {
    const receipt = await this.api.donationReceipts.issueCumulativeReceipt.mutate(payload);
    this.donationsChanged.notify();
    return receipt;
  }

  public async cancelReceipt(payload: CancelReceiptType) {
    const receipt = await this.api.donationReceipts.cancelReceipt.mutate(payload);
    this.donationsChanged.notify();
    return receipt;
  }

  public async reissueReceipt(payload: ReissueReceiptType) {
    const receipt = await this.api.donationReceipts.reissueReceipt.mutate(payload);
    this.donationsChanged.notify();
    return receipt;
  }

  /** Queue another PDF render for a receipt whose render failed. Stores the file; sends no email. */
  public retryReceiptPdf(payload: RetryReceiptPdfType) {
    return this.api.donationReceipts.retryReceiptPdf.mutate(payload);
  }

  public listReceipts(filters: ListReceiptsType = {}, context?: { skipErrorHandler: boolean }) {
    return this.api.donationReceipts.listReceipts.query(filters, context ? { context } : undefined);
  }

  public getSettingsStatus(context?: { skipErrorHandler: boolean }) {
    return this.api.donationReceipts.getReceiptSettingsStatus.query(undefined, context ? { context } : undefined);
  }

  /** SPECIMEN-watermarked sample PDF (base64) rendered from the current settings. */
  public previewReceipt() {
    return this.api.donationReceipts.previewReceipt.query();
  }

  public runYearEndStatements(year: number) {
    return this.api.donationReceipts.runYearEndStatements.mutate({ year });
  }

  public getStatementRun(runId: string) {
    return this.api.donationReceipts.getStatementRun.query({ runId });
  }

  public listStatementRuns(context?: { skipErrorHandler: boolean }) {
    return this.api.donationReceipts.listStatementRuns.query(undefined, context ? { context } : undefined);
  }
}
