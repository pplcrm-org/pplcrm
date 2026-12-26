import { Component, inject, signal, computed, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { TabBar } from '@uxcommon/components/tabs/tabs';
import { Table } from '@uxcommon/components/table/table';
import { SortHeader, TableFilter, TableNoMatch } from '@uxcommon/components/table/table-controls';
import { createTableView } from '@uxcommon/components/table/table-view';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { DonationsChangedService } from '../../../services/api/donations-changed.service';
import { DonationsService } from '../../../services/api/donations-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DONATION_TABS } from './donation-tabs';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { CanWriteDirective } from '@uxcommon/write-access';
import { countryDisplayName } from '@common';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';

type Pledge = Awaited<ReturnType<DonationsService['listPledges']>>[number];

@Component({
  selector: 'pc-pledges-grid',
  imports: [
    LoadFailed,
    StatCard,
    CanWriteDirective,
    EmptyState,
    RouterLink,
    TabBar,
    Table,
    SortHeader,
    TableFilter,
    TableNoMatch,
    GridHeaderComponent,
  ],
  templateUrl: './pledges-grid.html',
})
export class PledgesGridComponent implements OnInit {
  private readonly dates = inject(DateFormatService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly alertSvc = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly donationsChanged = inject(DonationsChangedService);

  /** All / One-time / Monthly pledges are sibling pages — route-linked pills, same bar on each. */
  protected readonly donationTabs = DONATION_TABS;

  protected readonly pledges = signal<Pledge[]>([]);
  protected readonly _loading = createLoadingGate();
  protected readonly cancelling = signal<string | null>(null);
  /**
   * True when the pledges could not be loaded and none are on screen. Without it a failed fetch left an empty list, and the page said
   * "No pledges yet" — a confident statement about the data that nobody had actually read.
   */
  protected readonly loadFailed = computed(() => this._loading.failed() && this.pledges().length === 0);

  /** The server sends every pledge at once, so the filter and the headings work on the whole list. */
  protected readonly view = createTableView({
    rows: this.pledges,
    search: (p) => [this.donorName(p), p.person_email, this.statusLabel(p.status), this.regionLabel(p)],
    sort: {
      donor: (p) => this.donorName(p) || p.person_email,
      monthly: (p) => Number(p.monthly_amount || 0),
      status: (p) => this.statusLabel(p.status),
      started: (p) => (p.started_at ? new Date(p.started_at) : null),
      nextBilling: (p) => (p.next_billing_date ? new Date(p.next_billing_date) : null),
      region: (p) => this.regionLabel(p),
    },
  });

  private readonly loader = createCachedPageLoader({
    gate: this._loading,
    noun: 'monthly pledges',
    changed: () => this.donationsChanged.version(),
    fetch: () => this.donationsSvc.listPledges(),
    apply: (data) => {
      this.pledges.set(data || []);
    },
    onError: (err) => {
      this._loading.fail(loadFailureReason(err));
      if (this.pledges().length > 0)
        this.alertSvc.showError('We couldn’t refresh monthly pledges. The list may be out of date.');
    },
  });

  protected readonly activePledgeCount = computed(() => this.pledges().filter((p) => p.status === 'active').length);

  /** A pledge keeps the currency it is charged in, so each currency is added up by itself. */
  protected readonly totalMonthlyCommitted = computed(() =>
    this.money.formatTotals(
      this.pledges()
        .filter((p) => p.status === 'active')
        .map((p) => ({ currency: p.currency, cents: Number(p.monthly_amount || 0) })),
    ),
  );

  ngOnInit() {
    void this.load();
  }

  protected async cancelPledge(pledge: Pledge) {
    const name = this.donorName(pledge) || pledge.person_email || 'this donor';
    const confirmed = await this.dialogs.confirm({
      title: `Cancel pledge for ${name}?`,
      message: `This will stop the ${this.formatCurrency(pledge.monthly_amount, pledge.currency)}/month recurring donation immediately. This cannot be undone.`,
      confirmText: 'Cancel pledge',
      cancelText: 'Keep pledge',
      variant: 'danger',
    });
    if (!confirmed) return;

    const release = this.loader.hold();
    this.cancelling.set(String(pledge.id));
    try {
      await this.donationsSvc.cancelPledge(String(pledge.id));
      this.alertSvc.showSuccess('Pledge cancelled.');
      await this.load();
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t cancel the pledge. Try again.'));
    } finally {
      this.cancelling.set(null);
      release();
    }
  }

  protected formatCurrency(amountCents: number | null | undefined, currency?: string): string {
    return this.money.format(amountCents, currency);
  }

  protected formatDate(dateStr: Date | string | null | undefined): string {
    return this.dates.format(dateStr, 'compact') || '—';
  }

  /** A calendar day ("YYYY-MM-DD"), the same day in every time zone. */
  protected formatDay(day: string | null | undefined): string {
    return this.dates.formatDay(day, 'compact') || '—';
  }

  protected toStr(val: unknown): string {
    return String(val);
  }

  protected donorName(pledge: { person_first_name?: string | null; person_last_name?: string | null }): string {
    return [pledge.person_first_name, pledge.person_last_name].filter(Boolean).join(' ');
  }

  /** "past_due" reads "Past due". */
  protected statusLabel(status: string | null | undefined): string {
    const text = (status ?? '').replace(/_/g, ' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  /**
   * The state and the country, e.g. "ON, Canada". Older pledges hold the country as a printed name
   * ('Canada'), newer ones as an ISO code ('CA'). A recognized code is shown as its printed name;
   * anything else (a printed name, free text) is shown unchanged.
   */
  protected regionLabel(pledge: { state?: string | null; country?: string | null }): string {
    return [pledge.state, countryDisplayName(pledge.country)].filter(Boolean).join(', ');
  }

  protected statusBadgeClass(status: string): string {
    const map: Record<string, string> = {
      active: 'badge-success',
      past_due: 'badge-warning',
      cancelled: 'badge-ghost',
      unpaid: 'badge-error',
    };
    return map[status] ?? 'badge-neutral';
  }

  /** Retry button on the load-failure state. */
  protected retry(): void {
    void this.load();
  }

  private load(): Promise<void> {
    return this.loader.load();
  }
}
