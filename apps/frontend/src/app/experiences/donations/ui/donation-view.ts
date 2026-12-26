import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterModule } from '@angular/router';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createRequestGuard } from '@uxcommon/request-guard';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { DetailLayout } from '@uxcommon/components/detail-layout/detail-layout';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { createLoadingGate } from '@uxcommon/loading-gate';
import {
  DONATION_METHOD_LABELS,
  OFFICIAL_RECEIPT_KINDS,
  RECEIPT_KIND_LABELS,
  countryDisplayName,
  type DonationMethod,
  type ReceiptKind,
} from '@common';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DonationReceiptsService } from '../../../services/api/donation-receipts-service';
import { DonationsService } from '../../../services/api/donations-service';
import { downloadWithAuthHeader } from '../../../services/api/http-download';
import { TokenService } from '../../../services/api/token-service';
import { OrgModeService } from '../../../services/org-mode.service';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { giftStatusBadge, receiptBadge, receiptStateBadge } from './donation-badges';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { DetailItem } from '@uxcommon/components/detail-item/detail-item';

type DonationDetail = Awaited<ReturnType<DonationsService['getDonation']>>;
type ReceiptRowT = Awaited<ReturnType<DonationReceiptsService['listReceipts']>>[number];

/** The page itself says that it could not be loaded. */
const QUIET = { skipErrorHandler: true };

/** Widened copy for comparing against a row's `kind` string: the constant is a readonly tuple. */
const OFFICIAL_KINDS: readonly string[] = OFFICIAL_RECEIPT_KINDS;

/**
 * One gift: amount/method/donor/campaign, its receipt history, and the issue / cancel /
 * cancel-and-replace actions. Receipt actions are admin/owner-only (they span campaigns and
 * legally belong to the workspace's declared signatory), so other roles see status only.
 */
@Component({
  selector: 'pc-donation-view',
  imports: [
    DetailItem,
    Section,
    RecordColumns,
    RouterModule,
    Icon,
    Notice,
    RecordActivities,
    DetailLayout,
    StatusBadge,
  ],
  templateUrl: './donation-view.html',
})
export class DonationViewComponent {
  readonly id = input.required<string>();

  private readonly dates = inject(DateFormatService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly receiptsSvc = inject(DonationReceiptsService);
  private readonly alertSvc = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly auth = inject(AuthService);
  private readonly tokenSvc = inject(TokenService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly orgMode = inject(OrgModeService);

  protected readonly giftStatusBadge = giftStatusBadge;
  protected readonly receiptBadge = receiptBadge;
  protected readonly reissueRequired = receiptStateBadge('reissue_required');

  protected readonly _loading = createLoadingGate();
  protected readonly donation = signal<DonationDetail | null>(null);
  protected readonly receipts = signal<ReceiptRowT[]>([]);
  protected readonly acting = signal(false);

  protected readonly isAdmin = computed(() => {
    const role = this.auth.getUser()?.role;
    return role === 'admin' || role === 'owner';
  });

  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: this.orgMode.term('nav.donations'), route: '/donations' },
    { label: this.donorName() || 'Gift' },
  ]);

  protected readonly donorName = computed(() => {
    const d = this.donation();
    return d ? `${d.person_first_name ?? ''} ${d.person_last_name ?? ''}`.trim() : '';
  });

  /**
   * The address-at-gift-time country was stored as a printed name ('Canada') on older gifts and as
   * an ISO code ('CA') on gifts recorded since the "Record donation" dialog switched formats. This
   * renders a recognized code as its printed name; anything else (a legacy name, free text) prints
   * unchanged.
   */
  protected readonly countryLabel = countryDisplayName;

  /**
   * The acknowledgement — the plain thank-you every gift gets, sent automatically. Kept apart from
   * the tax receipts below so it cannot be mistaken for one, and so it never suppresses the "Issue
   * receipt" button: a gift that has been acknowledged still has no tax receipt.
   */
  protected readonly acknowledgement = computed(
    () => this.receipts().find((r) => r.kind === 'acknowledgement' && r.status === 'issued') ?? null,
  );

  /** An acknowledgement cancelled by a partial refund, waiting for staff to issue its replacement. */
  protected readonly acknowledgementToReissue = computed(
    () => this.receipts().find((r) => r.kind === 'acknowledgement' && r.reissue_required) ?? null,
  );

  /** Part of the gift was given back. What remains still counts, so its receipt must be reissued. */
  protected readonly partlyRefunded = computed(() => {
    const d = this.donation();
    return d != null && d.status !== 'refunded' && d.refunded_amount > 0;
  });

  protected readonly needsReissue = computed(
    () => this.donation()?.status === 'succeeded' && this.donation()?.receipt_status === 'reissue_required',
  );

  /**
   * Official tax receipts only (per_gift and cumulative), issued and cancelled alike — the same
   * predicate the backend guard uses. A year-end giving statement covers this gift too, but it
   * belongs to the donor's whole year: cancelling or replacing it from here would void that whole
   * document, so statements are listed separately and read-only below.
   */
  protected readonly taxReceipts = computed(() => this.receipts().filter((r) => OFFICIAL_KINDS.includes(r.kind)));

  /** Year-end giving statements that cover this gift. Shown for reference only — no actions. */
  protected readonly coveringStatements = computed(() => this.receipts().filter((r) => r.kind === 'statement'));

  /** The live (issued) official tax receipt, when one exists. */
  protected readonly liveReceipt = computed(() => this.taxReceipts().find((r) => r.status === 'issued') ?? null);
  protected readonly canIssue = computed(
    () => this.isAdmin() && this.donation()?.status === 'succeeded' && !this.liveReceipt(),
  );

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => void this.load(id));
    });
  }

  /** In the currency the gift was charged in. */
  protected formatCurrency(cents: number | null | undefined): string {
    return this.money.format(cents, this.donation()?.currency);
  }

  protected methodLabel(method: string): string {
    return method in DONATION_METHOD_LABELS ? DONATION_METHOD_LABELS[method as DonationMethod] : method;
  }

  protected kindLabel(kind: string): string {
    return kind in RECEIPT_KIND_LABELS ? RECEIPT_KIND_LABELS[kind as ReceiptKind] : kind;
  }

  protected formatDate(date: Date | string | null | undefined): string {
    return this.dates.format(date, 'compact');
  }

  protected async issueReceipt(): Promise<void> {
    const d = this.donation();
    if (!d) return;
    const confirmed = await this.dialogs.confirm({
      title: 'Issue an official receipt?',
      message:
        `A numbered receipt for ${this.formatCurrency(d.kept_amount)} will be issued to ` +
        `${this.donorName() || 'this donor'}, saved as a PDF, and emailed to them if they have an ` +
        `email on file. You cannot change an issued receipt. You can only cancel and replace it.`,
      confirmText: 'Issue receipt',
      cancelText: 'Not yet',
    });
    if (!confirmed) return;
    await this.runAction(async () => {
      const receipt = await this.receiptsSvc.issueReceipt({ donationId: d.id });
      this.alertSvc.showSuccess(`Receipt ${receipt.receipt_number} issued. The PDF and email are on their way.`);
    });
  }

  protected async cancelReceipt(receipt: ReceiptRowT): Promise<void> {
    const reason = await this.dialogs.prompt({
      title: `Cancel receipt ${receipt.receipt_number}?`,
      message:
        'The receipt is kept and marked cancelled, because tax rules require cancelled receipts to be ' +
        'retained. Give a short reason; it is recorded on the receipt.',
      inputPlaceholder: 'e.g. Wrong donor address',
      confirmText: 'Cancel receipt',
      cancelText: 'Keep receipt',
      variant: 'danger',
    });
    if (!reason?.trim()) return;
    await this.runAction(async () => {
      await this.receiptsSvc.cancelReceipt({ receiptId: receipt.id, reason: reason.trim() });
      this.alertSvc.showSuccess(`Receipt ${receipt.receipt_number} cancelled.`);
    });
  }

  protected async reissueReceipt(receipt: ReceiptRowT): Promise<void> {
    let reason: string | undefined;
    if (receipt.status === 'issued') {
      const answer = await this.dialogs.prompt({
        title: `Replace receipt ${receipt.receipt_number}?`,
        message:
          'The current receipt is cancelled and a new one is issued in its place. The new PDF ' +
          "states which receipt it cancels and replaces. It uses the name on the donor's record and the " +
          'address on their household as they are now, so correct those first. Give a short reason.',
        inputPlaceholder: 'e.g. Donor name was misspelled',
        confirmText: 'Cancel and replace',
        cancelText: 'Keep receipt',
      });
      if (!answer?.trim()) return;
      reason = answer.trim();
    } else {
      // A cancelled receipt needs no reason, but reissuing still burns a serial and mails the
      // donor an official document, so it must never happen on a single click.
      const confirmed = await this.dialogs.confirm({
        title: `Reissue receipt ${receipt.receipt_number}?`,
        message:
          'A new numbered receipt replaces this cancelled one, is saved as a PDF, and is emailed to ' +
          "the donor if they have an email address on file. It uses the name on the donor's record and the " +
          'address on their household as they are now. You cannot change an issued receipt. ' +
          'You can only cancel and replace it.',
        confirmText: 'Reissue receipt',
        cancelText: 'Not now',
      });
      if (!confirmed) return;
    }
    await this.runAction(async () => {
      const successor = await this.receiptsSvc.reissueReceipt({ receiptId: receipt.id, reason });
      this.alertSvc.showSuccess(`Receipt ${successor.receipt_number} issued, replacing ${receipt.receipt_number}.`);
    });
  }

  /**
   * Ask for the PDF again after a render failed. The receipt is untouched — it keeps its number and
   * its contents; only the document is regenerated. Nothing is emailed to the donor.
   */
  protected async retryPdf(receipt: ReceiptRowT): Promise<void> {
    await this.runAction(async () => {
      await this.receiptsSvc.retryReceiptPdf({ receiptId: receipt.id });
      this.alertSvc.showSuccess('The PDF is being made again. Refresh in a moment to download it.');
    });
  }

  protected downloadReceipt(receipt: ReceiptRowT): void {
    if (!receipt.file_id) {
      this.alertSvc.showInfo(
        receipt.pdf_failed_at
          ? 'We couldn’t make this PDF. Press Retry PDF to try again.'
          : 'The PDF is still being made. Try again in a moment.',
      );
      return;
    }
    const filename =
      receipt.kind === 'statement'
        ? `Giving-statement-${receipt.year}.pdf`
        : `Receipt-${receipt.receipt_number ?? receipt.id}.pdf`;
    void downloadWithAuthHeader(
      `${environment.apiUrl}/api/files/download/${receipt.file_id}`,
      this.tokenSvc,
      filename,
    ).catch((err: unknown) => {
      console.error('Download failed', err);
      this.alertSvc.showError('We couldn’t download the file. Check your connection and try again.');
    });
  }

  private async runAction(action: () => Promise<void>): Promise<void> {
    if (this.acting()) return;
    this.acting.set(true);
    try {
      await action();
      await this.load(this.id());
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t make that change. Try again.'));
    } finally {
      this.acting.set(false);
    }
  }

  private readonly loadGuard = createRequestGuard();

  protected retry(): void {
    void this.load(this.id());
  }

  private async load(id: string): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    using _ = this._loading.begin();
    try {
      const donation = await this.donationsSvc.getDonation(id, QUIET);
      if (!isCurrent()) return; // the user has moved to another gift
      // listReceipts is admin/owner-only server-side; other roles get status from the row itself.
      if (this.isAdmin()) {
        const receipts = await this.receiptsSvc.listReceipts({ donationId: id }, QUIET);
        if (!isCurrent()) return;
        this.receipts.set(receipts);
      }
      // Last, so that a gift is never shown with the receipts missing or those of another gift.
      this.donation.set(donation);
    } catch (err) {
      if (!isCurrent()) return;
      // A failed reload keeps this gift on screen; another gift must not stand under this address.
      if (this.donation()?.id !== id) this.donation.set(null);
      const missing = getServerErrorCode(err) === 'NOT_FOUND';
      if (missing) this.donation.set(null);
      else this._loading.fail(loadFailureReason(err));
      if (this.donation()) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t refresh this gift. Try again.'));
      }
    }
  }
}
