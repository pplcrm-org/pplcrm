import { Component, DestroyRef, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Icon } from '@icons/icon';

import { effectivePlanKey, planAllowsGeocoding } from '@common';
import type { DataExportRecordType, ImportListItem } from '../../../../../../../libs/common/src';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';
import { Table } from '@uxcommon/components/table/table';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Notice } from '@uxcommon/components/notice/notice';
import { TagItem } from '@uxcommon/components/tags/tagitem';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { keepSetup } from '../../../layout/setup-return-bar';
import { downloadWithAuthHeader } from '../../../services/api/http-download';
import { TokenService } from '../../../services/api/token-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../../auth/auth-service';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { ExportsService } from '../../exports/services/exports-service';
import { ImportWatchService } from '../services/import-watch.service';
import { ImportsService } from '../services/imports-service';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';

/**
 * Import/export History page (spec §17). Folds the old standalone Exports
 * Manager page into an "Imports N / Exports N" tabbed view — one history
 * surface for both, per the Wave 1E fold noted in sidebar-items.ts.
 */
const HISTORY_TABS = ['imports', 'exports'] as const;

/** How long to wait between history refreshes while an import or export is still running. */
const POLL_INTERVAL_MS = 4000;

/**
 * How long after an import completes the address-locating note stays on the History page. The
 * daily lookup budget spreads a large import's geocoding over days, so the note covers the window
 * in which "why has my map pin not appeared yet" is a live question, then retires.
 */
const GEOCODE_NOTE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

@Component({
  selector: 'pc-imports-page',
  imports: [
    CanWriteDirective,
    EmptyState,
    GridHeaderComponent,
    Icon,
    LoadFailed,
    ModalShell,
    Notice,
    PcNumberPipe,
    ProgressBar,
    StatusBadge,
    TabBar,
    Table,
    TagItem,
  ],
  templateUrl: './imports-page.html',
})
export class ImportsPage {
  protected readonly canWrite = inject(CAN_WRITE);
  private readonly dates = inject(DateFormatService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly alerts = inject(AlertService);
  private readonly imports = inject(ImportsService);
  private readonly importWatch = inject(ImportWatchService);
  private readonly exports = inject(ExportsService);
  private readonly tokenSvc = inject(TokenService);
  private readonly router = inject(Router);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly breadcrumbs = inject(BreadcrumbsService);
  private readonly auth = inject(AuthService);

  /**
   * The signed-in user carries `tenant_plan` (set server-side in sanitizeUser) — the same
   * plan-mirror idiom the sidebar, settings page, and import wizard use.
   */
  private readonly user = this.auth.getUserSignal();

  private readonly tabs = injectTabInAddress(HISTORY_TABS);
  protected readonly tab = this.tabs.tab;

  protected readonly historyTabs = computed<PcTabOption[]>(() => [
    { id: 'imports', label: 'Imports', badge: this.importsLoaded() ? this.itemCount() : undefined },
    { id: 'exports', label: 'Exports', badge: this.exportsLoaded() ? this.exportCount() : undefined },
  ]);

  protected readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  private isLoadActive = false;
  protected readonly deleting = signal(false);
  protected readonly items = signal<ImportListItem[]>([]);
  /** The list was read at least once. Before that no number may be shown, not even zero. */
  protected readonly importsLoaded = signal(false);
  protected readonly itemCount = computed(() => this.items().length);
  protected readonly pendingDelete = signal<ImportListItem | null>(null);
  // The checkboxes of the delete dialog: off again each time it opens or closes.
  protected readonly deletePeople = linkedSignal({ source: this.pendingDelete, computation: () => false });
  protected readonly deleteHouseholds = linkedSignal({ source: this.pendingDelete, computation: () => false });
  protected readonly deleteCompanies = linkedSignal({ source: this.pendingDelete, computation: () => false });
  protected readonly deleteTasks = linkedSignal({ source: this.pendingDelete, computation: () => false });

  // --- History sentence: "N imports this year · X records created · Y duplicates merged" ---
  protected readonly importsThisYear = computed(
    () => this.items().filter((item) => item.processedAt.getFullYear() === new Date().getFullYear()).length,
  );
  protected readonly recordsCreatedThisYear = computed(() =>
    this.items()
      .filter((item) => item.processedAt.getFullYear() === new Date().getFullYear())
      .reduce((sum, item) => sum + item.insertedCount, 0),
  );
  protected readonly duplicatesMergedThisYear = computed(() =>
    this.items()
      .filter((item) => item.processedAt.getFullYear() === new Date().getFullYear())
      .reduce((sum, item) => sum + item.mergedCount, 0),
  );
  protected readonly historySentence = computed(
    () =>
      `${countOf(this.importsThisYear(), 'import')} this year · ` +
      `${countOf(this.recordsCreatedThisYear(), 'record')} created · ` +
      `${countOf(this.duplicatesMergedThisYear(), 'duplicate')} merged`,
  );

  /**
   * Whether the History page shows the address-locating disclosure (Task J) — the same sentence
   * the wizard's completion screen shows, surfaced here because large files take the hand-off
   * path (toast → History) and never render that screen. One quiet line for the whole page, not
   * a per-row badge: it appears while any recently completed people/households import created
   * households (i.e. involved addresses), and only for workspaces whose plan includes address
   * locating (Movement+, mirroring GEOCODING_MIN_PLAN via the shared planAllowsGeocoding;
   * demo workspaces gate as the top tier via effectivePlanKey, matching the backend's geocode
   * queue). Below-Movement workspaces get no note: their imports skip geocoding by design, and
   * we don't advertise the absence. Deliberately number-free, like the wizard's note.
   */
  protected readonly showGeocodePacingNote = computed(() => {
    const user = this.user();
    if (!planAllowsGeocoding(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at))) return false;
    const cutoff = Date.now() - GEOCODE_NOTE_WINDOW_MS;
    return this.items().some(
      (item) =>
        item.status === 'completed' &&
        (item.source === 'persons' || item.source === 'households') &&
        item.householdsCreated > 0 &&
        item.processedAt.getTime() >= cutoff,
    );
  });

  /**
   * What ticking "Also delete people" would take with it, in plain words, or null when those
   * people are attached to nothing else.
   *
   * Event registrations and email consent records are removed with the person (the database
   * cascades them). Donations are not removed — the gift survives, but its link back to the donor
   * is cleared — so they are stated separately rather than folded into the same sentence. An issued
   * receipt does not stop the deletion either: it is kept with its own copy of the donor's details.
   */
  protected peopleDeleteImpact(item: ImportListItem): string | null {
    const removed: string[] = [];
    if (item.eventRegistrationCount > 0) {
      removed.push(this.countLabel(item.eventRegistrationCount, 'event registration'));
    }
    if (item.campaignSubscriptionCount > 0) {
      removed.push(this.countLabel(item.campaignSubscriptionCount, 'email consent record'));
    }

    const sentences: string[] = [];
    if (removed.length > 0) {
      sentences.push(`Deleting these people also deletes ${removed.join(' and ')}.`);
    }
    if (item.donationCount > 0) {
      const gifts = this.countLabel(item.donationCount, 'donation');
      sentences.push(`${gifts} would be kept but would no longer be linked to a donor.`);
    }
    if (item.issuedReceiptCount > 0) {
      const receipts = this.countLabel(item.issuedReceiptCount, 'issued donation receipt');
      sentences.push(`${receipts} would be kept, with the donor’s name and address as issued.`);
    }
    if (item.hasOtherCampaignRecords) {
      sentences.push('These people also have records in other campaigns, which would change too.');
    }
    return sentences.length > 0 ? sentences.join(' ') : null;
  }

  /** "1 donation" / "4 donations" — plural by adding an s, which fits every noun used above. */
  protected countLabel(count: number, noun: string): string {
    return countOf(count, noun);
  }

  /** data_imports.source → the label the Type column shows. */
  protected sourceLabel(source: string): string {
    switch (source) {
      case 'persons':
        return 'People';
      case 'companies':
        return 'Companies';
      case 'households':
        return 'Households';
      case 'tasks':
        return 'Tasks';
      default:
        return source || '—';
    }
  }

  private pollInterval: ReturnType<typeof setInterval> | undefined;

  /** True while any listed import is still being worked on — drives the polling effect. */
  protected readonly hasActiveImports = computed(() =>
    this.items().some((item) => item.status === 'pending' || item.status === 'processing'),
  );

  /** Rows the job has dealt with so far, however each one ended (inserted, skipped, or errored). */
  protected processedCount(item: ImportListItem): number {
    return item.insertedCount + item.skippedCount + item.errorCount;
  }

  /** The File cell's second line: "N rows · 1.2 MB". Row count is left out until the job has counted. */
  protected fileMetaLabel(item: ImportListItem): string {
    const parts: string[] = [];
    if (item.rowCount > 0) parts.push(countOf(item.rowCount, 'row'));
    const size = this.formatFileSize(item.sourceFileSize);
    if (size) parts.push(size);
    return parts.join(' · ');
  }

  // --- Exports tab ---
  protected readonly exportJobs = signal<DataExportRecordType[]>([]);
  /** True while any listed export is still being prepared; see `hasActiveImports`. */
  protected readonly hasActiveExports = computed(() =>
    this.exportJobs().some((job) => job.status === 'pending' || job.status === 'processing'),
  );
  /** Read when the tab is opened for the first time; see `importsLoaded`. */
  protected readonly exportsLoaded = signal(false);
  protected readonly exportCount = computed(() => this.exportJobs().length);
  protected readonly exportsThisYear = computed(
    () => this.exportJobs().filter((job) => new Date(job.created_at).getFullYear() === new Date().getFullYear()).length,
  );
  protected readonly exportsSentence = computed(
    () =>
      `${countOf(this.exportsThisYear(), 'export')} this year · ` +
      `files stay downloadable for 30 days · every export lands in the Activity log`,
  );
  protected readonly exportsLoading = createLoadingGate();
  protected readonly showNewExportInfo = signal(false);

  constructor() {
    void this.load();

    // The navbar crumb IS the active tab — a single "Imports"/"Exports" title
    // (overrides the route's static default; effects flush after NavigationEnd,
    // so this wins).
    effect(() => {
      this.breadcrumbs.setCrumbs([{ label: this.tab() === 'imports' ? 'Imports' : 'Exports' }]);
    });

    // Also when a link opened the tab. The list is read again each time the tab is opened.
    effect(() => {
      if (this.tab() === 'exports') untracked(() => void this.loadExports());
    });

    // Poll only while an import or export is actually running: the effect starts the interval when
    // an active one appears in a list and stops it as soon as none are left, so an idle
    // history page makes no background requests.
    effect(() => {
      if (this.hasActiveImports() || this.hasActiveExports()) this.startPolling();
      else this.stopPolling();
    });

    this.destroyRef.onDestroy(() => {
      this.imports.abort();
      this.stopPolling();
    });
  }

  protected switchTab(tab: string): void {
    this.tabs.open(tab);
  }

  private startPolling() {
    if (this.pollInterval) return;
    this.pollInterval = setInterval(() => void this.pollStep(), POLL_INTERVAL_MS);
  }

  private async pollStep(): Promise<void> {
    if (this.hasActiveExports()) void this.pollExports();
    try {
      const list = await this.imports.list();
      this.items.set(list ?? []);
      this.importWatch.observe(this.items());
    } catch (err) {
      // Transient — the next tick retries; the effect stops the interval once nothing is active.
      console.error('Failed to poll imports status:', err);
    }
  }

  /** Reads the exports again without the progress bar, so a finished file shows its Download button. */
  private async pollExports(): Promise<void> {
    try {
      this.exportJobs.set((await this.exports.list()) ?? []);
    } catch (err) {
      console.error('Failed to poll exports status:', err);
    }
  }

  private stopPolling() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = undefined;
    }
  }

  protected formatDate(value: Date | string) {
    return this.dates.formatDateTime(value, 'compact') || '—';
  }

  protected formatFileSize(bytes: number | null): string | null {
    if (bytes == null) return null;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  protected startNewImport(): void {
    void this.router.navigate(['/imports/new'], { queryParams: keepSetup(this.router) });
  }

  protected openDeleteDialog(item: ImportListItem, dialog: ModalShell) {
    if (this.deleting()) return;
    this.pendingDelete.set(item);
    dialog.show();
  }

  protected closeDeleteDialog(dialog: ModalShell) {
    dialog.close();
    this.pendingDelete.set(null);
  }

  protected async confirmDelete(dialog: ModalShell) {
    const item = this.pendingDelete();
    if (!item || this.deleting()) return;

    this.deleting.set(true);
    try {
      const withRecords = {
        deletePeople: this.deletePeople(),
        deleteHouseholds: this.deleteHouseholds(),
        deleteCompanies: this.deleteCompanies(),
        deleteTasks: this.deleteTasks(),
      };
      await this.imports.delete(item.id, withRecords);
      this.importWatch.recordsDeleted(withRecords);
      this.alerts.showSuccess('Import deleted');
      await this.load();
      this.closeDeleteDialog(dialog);
    } catch (err) {
      const message = getUserErrorMessage(err, 'We couldn’t delete the import. Try again.');
      this.alerts.showError(message);
    } finally {
      this.deleting.set(false);
    }
  }

  protected downloadSource(item: ImportListItem): void {
    void downloadWithAuthHeader(
      `${environment.apiUrl}/api/imports/download/${item.id}/source`,
      this.tokenSvc,
      item.fileName,
    ).catch((err: unknown) => {
      console.error('Download failed', err);
      this.alerts.showError('We couldn’t download the file. Check your connection and try again.');
    });
  }

  protected downloadSkipped(item: ImportListItem): void {
    void downloadWithAuthHeader(
      `${environment.apiUrl}/api/imports/download/${item.id}/skipped`,
      this.tokenSvc,
      `${item.fileName.replace(/\.csv$/i, '')}-skipped-rows.csv`,
    ).catch((err: unknown) => {
      console.error('Download failed', err);
      this.alerts.showError('We couldn’t download the file. Check your connection and try again.');
    });
  }

  protected async load(): Promise<void> {
    if (this.isLoadActive) return;
    this.isLoadActive = true;
    using _ = this._loading.begin();
    try {
      const list = await this.imports.list();
      this.items.set(list ?? []);
      this.importWatch.observe(this.items());
      this.importsLoaded.set(true);
    } catch (err) {
      this._loading.fail(loadFailureReason(err));
      // With nothing on screen the page itself says it, with a way to try again.
      if (this.importsLoaded()) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh your imports. Reload the page.'));
      }
    } finally {
      this.isLoadActive = false;
    }
  }

  /** The line under the title for the open tab, once its numbers are known. */
  protected readonly totalSentence = computed<string | null>(() => {
    if (this.tab() === 'imports') return this.importsLoaded() ? this.historySentence() : null;
    return this.exportsLoaded() ? this.exportsSentence() : null;
  });

  // --- Exports tab ---

  protected toggleNewExportInfo(): void {
    this.showNewExportInfo.update((v) => !v);
  }

  protected goToPeopleGrid(): void {
    void this.router.navigate(['/people']);
  }

  /** "1,204 people": what a finished export holds. */
  protected exportContents(job: DataExportRecordType): string {
    const what = this.exportLabel(job.entity);
    return job.row_count == null ? what : `${formatNumber(job.row_count)} ${what}`;
  }

  private exportLabel(entity: string): string {
    if (entity === 'donations_quickbooks') return 'QuickBooks journal lines';
    return this.sourceLabel(entity).replace(/_/g, ' ').toLowerCase();
  }

  protected formatExportDate(dateStr: string) {
    return this.formatDate(dateStr);
  }

  /**
   * Tooltip for the "Owner only" marker on a colleague's export. The download route and the
   * delete mutation both accept only the member who requested the export, plus admins and
   * owners, so the row states the rule and names the owner instead of offering an action the
   * server refuses.
   */
  protected ownerOnlyHint(job: DataExportRecordType): string {
    const owner = job.createdBy?.name?.trim() || job.createdBy?.email?.trim();
    return owner
      ? `Only ${owner}, or a workspace admin, can download or delete this export.`
      : 'Only the member who requested this export, or a workspace admin, can download or delete it.';
  }

  /** The same rule for a colleague's import. */
  protected importOwnerOnlyHint(item: ImportListItem): string {
    const owner = item.createdBy?.name?.trim() || item.createdBy?.email?.trim() || 'the person who ran this import';
    return `Only ${owner}, or an Admin or Owner, can download or delete this import.`;
  }

  protected isExpired(job: DataExportRecordType): boolean {
    const EXPIRE_MS = 30 * 24 * 60 * 60 * 1000;
    return Date.now() - new Date(job.created_at).getTime() > EXPIRE_MS;
  }

  protected async downloadExportJob(job: DataExportRecordType) {
    if (this.isExpired(job)) {
      this.alerts.showError('This export has expired. Exports are kept for 30 days. Export again to get a new file.');
      return;
    }
    if (job.status !== 'completed') {
      this.alerts.showError('Export is not ready yet.');
      return;
    }
    try {
      await downloadWithAuthHeader(
        `${environment.apiUrl}/api/exports/download/${job.id}`,
        this.tokenSvc,
        job.file_name,
      );
    } catch {
      this.alerts.showError('We couldn’t download the export. Try again.');
    }
  }

  protected async deleteExportJob(job: DataExportRecordType) {
    const confirmed = await this.dialogs.confirm({
      title: 'Delete export',
      message: `Delete "${job.file_name}"? This removes the file from the server. It cannot be undone.`,
      variant: 'danger',
    });
    if (!confirmed) return;

    try {
      await this.exports.delete(job.id);
      this.alerts.showSuccess('Export deleted.');
      await this.loadExports();
    } catch {
      this.alerts.showError('We couldn’t delete the export. Try again.');
    }
  }

  protected async loadExports(): Promise<void> {
    using _ = this.exportsLoading.begin();
    try {
      const list = await this.exports.list();
      this.exportJobs.set(list ?? []);
      this.exportsLoaded.set(true);
    } catch (err) {
      this.exportsLoading.fail(loadFailureReason(err));
      if (this.exportsLoaded()) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh your exports. Reload the page.'));
      }
    }
  }
}
