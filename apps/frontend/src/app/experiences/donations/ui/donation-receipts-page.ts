import { Component, computed, inject, signal, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Notice, type NoticeTone } from '@uxcommon/components/notice/notice';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { Table } from '@uxcommon/components/table/table';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { RECEIPT_KIND_LABELS, type ReceiptKind } from '@common';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../../auth/auth-service';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { DonationsChangedService } from '../../../services/api/donations-changed.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DonationReceiptsService } from '../../../services/api/donation-receipts-service';
import { downloadWithAuthHeader } from '../../../services/api/http-download';
import { TokenService } from '../../../services/api/token-service';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { reloadWhile } from '../../../shared/reload-while';
import { DonationsHeader } from './donations-header';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';

type ReceiptRowT = Awaited<ReturnType<DonationReceiptsService['listReceipts']>>[number];
type StatementRun = Awaited<ReturnType<DonationReceiptsService['listStatementRuns']>>[number];
type SettingsStatus = Awaited<ReturnType<DonationReceiptsService['getSettingsStatus']>>;

/** This page shows a failure itself: in place of the list, or as a message when the list stays. */
const QUIET = { skipErrorHandler: true };

/** While a year-end run is active, its counts are read again this often. */
const RUN_RELOAD_MS = 5000;

const isActive = (run: StatementRun): boolean => run.status === 'running';

/** How many prior years the statement year picker offers. */
const STATEMENT_YEARS_BACK = 5;

/**
 * The most rows the ledger asks for — also the server's own maximum. There is no paging yet, so a
 * full page is a truncated page, and the list says so.
 */
const RECEIPT_ROW_CAP = 200;

interface SetupNotice {
  tone: NoticeTone;
  heading?: string;
  text: string;
  hasSettingsLink: boolean;
}

/**
 * Receipts & year-end statements — the workspace-wide receipts ledger (official receipts and
 * giving statements), the needs-attention filter, and the batch statement runs. Admin/owner
 * only: the server refuses everyone else, and this page explains that instead of erroring.
 */
@Component({
  selector: 'pc-donation-receipts-page',
  imports: [
    DonationsHeader,
    EmptyState,
    Icon,
    LoadFailed,
    Notice,
    PcNumberPipe,
    ProgressBar,
    RouterLink,
    StatusBadge,
    Table,
  ],
  templateUrl: './donation-receipts-page.html',
})
export class DonationReceiptsPageComponent implements OnInit {
  private readonly dates = inject(DateFormatService);
  private readonly receiptsSvc = inject(DonationReceiptsService);
  private readonly alertSvc = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly auth = inject(AuthService);
  private readonly tokenSvc = inject(TokenService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly donationsChanged = inject(DonationsChangedService);

  protected readonly _loading = createLoadingGate();

  protected readonly receipts = signal<ReceiptRowT[]>([]);
  protected readonly runs = signal<StatementRun[]>([]);
  protected readonly settingsStatus = signal<SettingsStatus | null>(null);
  protected readonly needsAttentionOnly = signal(false);
  /**
   * Off by default. Every gift produces an acknowledgement, so including them here would bury the
   * tax receipts and statements this page exists for under one row per gift.
   */
  protected readonly showAcknowledgements = signal(false);
  protected readonly running = signal(false);
  protected readonly retrying = signal(false);

  private readonly loader = createCachedPageLoader({
    gate: this._loading,
    noun: 'receipts',
    changed: () => this.donationsChanged.version(),
    fetch: () =>
      Promise.all([
        this.receiptsSvc.listReceipts(
          {
            limit: RECEIPT_ROW_CAP,
            needsAttention: this.needsAttentionOnly() || undefined,
            // An acknowledgement that needs attention is listed, though the others are hidden.
            kinds:
              this.showAcknowledgements() || this.needsAttentionOnly()
                ? ['acknowledgement', 'per_gift', 'cumulative', 'statement']
                : ['per_gift', 'cumulative', 'statement'],
          },
          QUIET,
        ),
        this.receiptsSvc.listStatementRuns(QUIET),
        this.receiptsSvc.getSettingsStatus(QUIET),
      ]),
    apply: ([receipts, runs, status]) => {
      this.receipts.set(receipts);
      this.runs.set(runs);
      this.settingsStatus.set(status);
    },
    onError: (err) => {
      this._loading.fail(loadFailureReason(err));
      // With nothing on screen the page itself says it.
      if (this.receipts().length > 0) {
        this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t refresh the receipts. Try again.'));
      }
    },
  });

  protected readonly loadFailed = computed(() => this._loading.failed() && this.receipts().length === 0);

  protected readonly isAdmin = computed(() => {
    const role = this.auth.getUser()?.role;
    return role === 'admin' || role === 'owner';
  });

  /** Year-end statements cover finished years; last year is the default pick. */
  protected readonly statementYears = (() => {
    const lastYear = new Date().getFullYear() - 1;
    return Array.from({ length: STATEMENT_YEARS_BACK }, (_, i) => lastYear - i);
  })();
  protected readonly statementYear = signal(new Date().getFullYear() - 1);

  protected readonly rowCap = RECEIPT_ROW_CAP;

  /** A full page means older documents exist that this list is not showing. */
  protected readonly atRowCap = computed(() => this.receipts().length >= RECEIPT_ROW_CAP);

  protected readonly countSentence = computed<string | null>(() => {
    if (!this.isAdmin() || !this._loading.loaded() || this.loadFailed()) return null;
    return this.atRowCap() ? `The newest ${RECEIPT_ROW_CAP} documents` : countOf(this.receipts().length, 'document');
  });

  /** What the author of the receipts must know about their setup, or null when there is nothing to say. */
  protected readonly setupNotice = computed<SetupNotice | null>(() => {
    const status = this.settingsStatus();
    if (!status) return null;
    if (status.externalIssuance) {
      return status.message ? { tone: 'info', text: status.message, hasSettingsLink: false } : null;
    }
    // Not a fault: a municipal campaign, for example, has no tax receipt to issue.
    if (!status.regime) {
      return {
        tone: 'info',
        heading: 'This workspace does not issue tax receipts',
        text:
          'Donors still get an email for every gift, and a giving summary at the end of the year. ' +
          'If your organization issues tax receipts, set them up first.',
        hasSettingsLink: true,
      };
    }
    if (!status.complete) {
      return {
        tone: 'warning',
        heading: 'Tax receipts are not fully set up',
        text: `Still missing: ${status.missing.join(', ')}. Donors still get an email for every gift.`,
        hasSettingsLink: true,
      };
    }
    if (status.advisory.length === 0) return null;
    return {
      tone: 'info',
      text: `Your receipts are sent without a ${status.advisory.join(', ')}. Add it if you want it printed on them.`,
      hasSettingsLink: true,
    };
  });

  constructor() {
    reloadWhile(
      () => this.runs().some(isActive),
      RUN_RELOAD_MS,
      () => this.refreshRuns(),
    );
  }

  ngOnInit(): void {
    if (this.isAdmin()) void this.load();
  }

  protected refresh(): void {
    void this.load();
  }

  /**
   * Server-side filter, so reloading is the point: filtering the fetched rows would have hidden
   * every flagged receipt older than the newest {@link RECEIPT_ROW_CAP} documents. The rows of the
   * other filter go first: they must not stand under this one when the load fails.
   */
  protected toggleNeedsAttention(): void {
    this.needsAttentionOnly.update((v) => !v);
    this.receipts.set([]);
    void this.load();
  }

  /** Server-side filter, so reloading is the point — the excluded rows were never fetched. */
  protected toggleAcknowledgements(): void {
    this.showAcknowledgements.update((v) => !v);
    this.receipts.set([]);
    void this.load();
  }

  protected setStatementYear(value: string): void {
    const year = Number(value);
    if (this.statementYears.includes(year)) this.statementYear.set(year);
  }

  protected kindLabel(kind: string): string {
    return kind in RECEIPT_KIND_LABELS ? RECEIPT_KIND_LABELS[kind as ReceiptKind] : kind;
  }

  /** In the currency stated on the document. */
  protected formatCurrency(cents: number | null | undefined, currency: string): string {
    return this.money.format(cents, currency);
  }

  protected formatDate(date: Date | string | null | undefined): string {
    return this.dates.format(date, 'compact');
  }

  /**
   * Ask for the PDF again after a render failed. The receipt keeps its number and contents — only
   * the document is regenerated, and nothing is emailed to the donor.
   */
  protected async retryPdf(receipt: ReceiptRowT): Promise<void> {
    if (this.retrying()) return;
    this.retrying.set(true);
    try {
      await this.receiptsSvc.retryReceiptPdf({ receiptId: receipt.id });
      this.alertSvc.showSuccess('The PDF is being made again. Refresh in a moment to download it.');
      await this.load();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t make the PDF. Try again.'));
    } finally {
      this.retrying.set(false);
    }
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
    const base =
      receipt.kind === 'statement' ? `Giving-statement-${receipt.year}` : `Receipt-${receipt.receipt_number}`;
    void downloadWithAuthHeader(
      `${environment.apiUrl}/api/files/download/${receipt.file_id}`,
      this.tokenSvc,
      `${base}.pdf`,
    ).catch((err: unknown) => {
      console.error('Download failed', err);
      this.alertSvc.showError('We couldn’t download the file. Check your connection and try again.');
    });
  }

  protected async runStatements(): Promise<void> {
    const year = this.statementYear();
    const confirmed = await this.dialogs.confirm({
      title: `Send ${year} year-end documents?`,
      message:
        `Record every gift from ${year} before you continue. If you add one later, running ${year} ` +
        `again skips donors who already have their document. ` +
        `Every donor with a successful gift in ${year} gets one document: an official tax receipt ` +
        `where this workspace can issue one and the donor has a mailing address on file or gave one ` +
        `with a gift, otherwise a giving summary. An official receipt also needs a name on the donor's record; ` +
        `a giving summary for a donor without a name shows their email address instead. A donor with neither ` +
        `gets no document, and the finished run says who was left out. Donors with an email address get theirs by email; the rest are marked ` +
        `for you to print. Large batches send in waves and can take a few hours — you'll be ` +
        `notified when it finishes.`,
      confirmText: 'Run year-end',
      cancelText: 'Not now',
    });
    if (!confirmed) return;
    this.running.set(true);
    try {
      await this.receiptsSvc.runYearEndStatements(year);
      this.alertSvc.showSuccess(`${year} year-end run started. You get a notification when it is finished.`);
      await this.load();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t start the year-end run. Try again.'));
    } finally {
      this.running.set(false);
    }
  }

  /** Read the counts of the year-end runs. When a run has ended, its documents are in the list below. */
  private async refreshRuns(): Promise<void> {
    const activeIds = this.runs()
      .filter(isActive)
      .map((run) => run.id);
    const runs = await this.receiptsSvc.listStatementRuns(QUIET);
    this.runs.set(runs);
    const hasEnded = activeIds.some((id) => !runs.some((run) => run.id === id && isActive(run)));
    if (hasEnded) await this.load();
  }

  private load(): Promise<void> {
    return this.loader.load();
  }
}
