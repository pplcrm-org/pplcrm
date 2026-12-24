import { Component, inject, signal, computed, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TitleCasePipe } from '@angular/common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { TabBar } from '@uxcommon/components/tabs/tabs';
import { Table } from '@uxcommon/components/table/table';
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

@Component({
  selector: 'pc-pledges-grid',
  imports: [CanWriteDirective, EmptyState, RouterLink, TitleCasePipe, TabBar, Table, GridHeaderComponent],
  templateUrl: './pledges-grid.html',
})
export class PledgesGridComponent implements OnInit {
  private readonly donationsSvc = inject(DonationsService);
  private readonly alertSvc = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly donationsChanged = inject(DonationsChangedService);

  /** All / One-time / Monthly pledges are sibling pages — route-linked pills, same bar on each. */
  protected readonly donationTabs = DONATION_TABS;

  protected readonly pledges = signal<any[]>([]);
  protected readonly _loading = createLoadingGate();
  protected readonly cancelling = signal<string | null>(null);
  /**
   * True when the last load threw. Without it a failed fetch left an empty list, and the page said
   * "No pledges yet" — a confident statement about the data that nobody had actually read.
   */
  protected readonly loadFailed = signal(false);

  private readonly loader = createCachedPageLoader({
    gate: this._loading,
    noun: 'monthly pledges',
    changed: () => this.donationsChanged.version(),
    fetch: () => this.donationsSvc.listPledges(),
    apply: (data) => {
      this.pledges.set(data || []);
      this.loadFailed.set(false);
    },
    onError: () => {
      this.loadFailed.set(true);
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

  protected async cancelPledge(pledge: any) {
    const name =
      [pledge.person_first_name, pledge.person_last_name].filter(Boolean).join(' ') ||
      pledge.person_email ||
      'this donor';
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
      this.alertSvc.showError(err instanceof Error && err.message ? err.message : 'Failed to cancel pledge.');
    } finally {
      this.cancelling.set(null);
      release();
    }
  }

  protected formatCurrency(amountCents: number | null | undefined, currency?: string): string {
    return this.money.format(amountCents, currency);
  }

  protected formatDate(dateStr: string | null | undefined): string {
    if (!dateStr) return '—';
    try {
      return new Date(dateStr).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return '';
    }
  }

  /** A calendar day ("YYYY-MM-DD"). Read as local midnight, or the day before shows west of UTC. */
  protected formatDay(day: string | null | undefined): string {
    return this.formatDate(day ? `${day}T00:00:00` : null);
  }

  protected toStr(val: any): string {
    return String(val);
  }

  /**
   * The pledge's billing-address country was stored as a printed name ('Canada') on older pledges
   * and as an ISO code ('CA') since the "Record donation" dialog switched formats. Renders a
   * recognized code as its printed name; anything else (a legacy name, free text) prints unchanged.
   */
  protected readonly countryLabel = countryDisplayName;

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
