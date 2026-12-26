import { loadFailureReason } from '@frontend/services/api/user-message';
import { Component, OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { statusBadgeClass } from '@uxcommon/components/status-badge/status-badge';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { TabBar } from '@uxcommon/components/tabs/tabs';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { provideDataGridConfig } from '@frontend/shared/components/datagrid/datagrid.tokens';
import { SECONDARY_CELL_CLASS } from '@frontend/shared/components/datagrid/grid-defaults';
import {
  DONATION_FILTER_FIELDS,
  DONATION_METHOD_LABELS,
  type DonationMethod,
} from '../../../../../../../libs/common/src';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DonationsChangedService } from '../../../services/api/donations-changed.service';
import { DonationsService, type DonationLedgerSummary } from '../../../services/api/donations-service';
import { AddressParams } from '../../../shared/address-params.service';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { receiptStateBadge } from './donation-badges';
import { DONATION_TABS, type DonationsScope } from './donation-tabs';
import { RecordDonationDialog } from './record-donation-dialog';

import type { CellParams, ColumnDef as ColDef } from '@frontend/shared/components/datagrid/grid-defaults';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';

/** Escape user data before it lands inside a cellRenderer HTML string. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Component({
  selector: 'pc-donations-grid',
  imports: [
    StatCard,
    CanWriteDirective,
    DataGrid,
    GridHeaderComponent,
    Icon,
    LoadFailed,
    RecordDonationDialog,
    RouterLink,
    TabBar,
  ],
  templateUrl: './donations-grid.html',
  host: { class: 'block h-full' },
  providers: [
    // Component-scoped service instance: each tab fixes its own `listScope` (all vs one-time),
    // so the route-reuse strategy can keep both pages alive without them sharing a mutable scope.
    DonationsService,
    { provide: AbstractAPIService, useExisting: DonationsService },
    provideDataGridConfig({
      messages: {
        loadFailed: 'We couldn’t load your donations. Refresh the page to try again.',
        entityNoun: 'gift',
        entityNounPlural: 'gifts',
        exportEntity: 'donations',
        exportFileName: 'donations-export.csv',
      },
      exportOnServer: true,
    }),
  ],
})
export class DonationsGridComponent implements OnInit {
  private readonly dates = inject(DateFormatService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly donationsChanged = inject(DonationsChangedService);
  private readonly alertSvc = inject(AlertService);
  private readonly route = inject(ActivatedRoute);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly address = inject(AddressParams);
  private readonly canWrite = inject(CAN_WRITE);
  private readonly params = toSignal(this.route.queryParamMap);

  private readonly recordDialog = viewChild(RecordDonationDialog);

  /** All / One-time / Monthly pledges are sibling pages — route-linked pills, same bar on each. */
  protected readonly donationTabs = DONATION_TABS;

  /** Which tab rendered this instance. Each route has its own reuse key, so the snapshot
   * value is fixed for the lifetime of the component — no need to track route changes. */
  protected readonly scope: DonationsScope = this.route.snapshot.data['scope'] === 'one-time' ? 'one-time' : 'all';

  protected readonly filterFields = DONATION_FILTER_FIELDS;

  protected readonly _loading = createLoadingGate();

  /** Header-tile aggregates, computed server-side — the grid only ever holds one page of rows,
   * so totals can no longer be summed client-side. Null until the first totals have arrived: the
   * page states no number then, because zeros would read as "you have raised nothing". */
  protected readonly summary = signal<DonationLedgerSummary | null>(null);

  /**
   * True when there are no totals because they could not be read. Without it the tiles stayed at zero
   * dollars and zero gifts, which reads as "you have raised nothing". Older totals stay on screen.
   */
  protected readonly summaryFailed = computed(() => this._loading.failed() && !this.summary());

  /** A gift keeps the currency it was charged in, so each currency is added up by itself. */
  private readonly byCurrency = computed(() => this.summary()?.byCurrency ?? []);
  protected readonly hasSeveralCurrencies = computed(() => this.byCurrency().length > 1);

  protected readonly totalRaised = computed(() =>
    this.money.formatTotals(this.byCurrency().map((row) => ({ currency: row.currency, cents: row.totalCents }))),
  );
  protected readonly totalGiftCount = computed(() => this.summary()?.totalCount ?? 0);
  protected readonly thisMonthTotal = computed(() =>
    this.money.formatTotals(this.byCurrency().map((row) => ({ currency: row.currency, cents: row.thisMonthCents }))),
  );
  protected readonly thisMonthCount = computed(() => this.summary()?.thisMonthCount ?? 0);
  protected readonly monthlyDonorCount = computed(() => this.summary()?.activePledgeCount ?? 0);
  protected readonly acknowledgedThisMonth = computed(() => this.summary()?.acknowledgedThisMonth ?? 0);

  /** "+18% vs April"-style delta. Null when there's no prior-month baseline to compare against, or
   * when the gifts are in more than one currency and have no single total. */
  protected readonly monthOverMonthDelta = computed(() => {
    const [only] = this.byCurrency();
    if (!only || this.hasSeveralCurrencies() || only.lastMonthCents <= 0) return null;
    return Math.round(((only.thisMonthCents - only.lastMonthCents) / only.lastMonthCents) * 100);
  });

  /** The average gift this month, one for each currency. */
  protected readonly averageGift = computed(
    () =>
      this.byCurrency()
        .filter((row) => row.thisMonthCount > 0)
        .map((row) => this.money.format(row.thisMonthCents / row.thisMonthCount, row.currency))
        .join(' · ') || this.money.format(0, this.byCurrency()[0]?.currency),
  );

  /** The All tab answers "how much have we raised?" for good — the one-time tab stays on the
   * month, which is the number that moves there. */
  protected readonly headerSentence = computed(() => {
    if (this.summaryFailed()) return 'We couldn’t load the donation totals';
    if (!this.summary()) return null;
    const allTime = this.scope === 'all';
    const count = allTime ? this.totalGiftCount() : this.thisMonthCount();
    const formattedTotal = allTime ? this.totalRaised() : this.thisMonthTotal();
    const gifts = `${count} ${count === 1 ? 'gift' : 'gifts'}`;
    if (count === 0) return allTime ? 'No donations recorded yet' : 'No gifts recorded yet this month';
    return allTime
      ? `${formattedTotal} raised in total across ${gifts}`
      : `${formattedTotal} raised this month across ${gifts}`;
  });

  /** The ledger columns. Nothing is editable inline — amounts and receipt state have legal
   * side effects (gap-free receipt numbering), so all edits go through the gift page. */
  protected readonly col: ColDef[] = [
    {
      // The door: opens the gift, not the donor — a row in a list of gifts is about the gift,
      // and the donor's own page is one further click from there.
      field: 'donor_name',
      headerName: 'Donor',
      editable: false,
      doorColumn: true,
      noHide: true,
      flex: true,
      minWidth: 200,
      valueGetter: (params: CellParams) => {
        const data = params?.data;
        if (!data) return '';
        return [data['person_first_name'], data['person_last_name']]
          .filter((p) => typeof p === 'string' && p.trim().length)
          .join(' ')
          .trim();
      },
      doorSubtitle: (params: CellParams) => {
        const email = params?.data?.['person_email'];
        return typeof email === 'string' && email.trim() ? email : null;
      },
    },
    // Hidden by default (the door subtitle already shows it) but filterable/sortable on demand.
    { field: 'person_email', headerName: 'Email', editable: false, hide: true, width: 220 },
    {
      field: 'amount',
      headerName: 'Amount',
      editable: false,
      width: 130,
      alignRight: true,
      cellClass: 'text-right font-bold tabular-nums',
      // The amount kept. A partly refunded gift says how much went back.
      cellRenderer: (params: CellParams) => {
        const currency = String(params?.data?.['currency'] ?? '');
        const kept = escapeHtml(this.money.format(Number(params.value ?? 0), currency));
        const refunded = Number(params?.data?.['refunded_amount'] ?? 0);
        if (refunded <= 0) return kept;
        return `${kept}<span class="block text-xs font-normal text-base-content/60">${escapeHtml(this.money.format(refunded, currency))} refunded</span>`;
      },
    },
    {
      field: 'method',
      headerName: 'Method',
      editable: false,
      width: 170,
      cellRenderer: (params: CellParams) => {
        const label = escapeHtml(this.methodLabel(String(params.value ?? '')));
        const badge = `<span class="badge badge-ghost text-xs font-semibold px-2.5 py-1 capitalize">${label}</span>`;
        // An installment of a monthly pledge, so the All tab does not read as all one-time gifts.
        const monthly = params?.data?.['pledge_id']
          ? `<span class="badge badge-outline badge-primary text-xs font-semibold px-2.5 py-1">Monthly</span>`
          : '';
        return `<span class="inline-flex flex-wrap items-center gap-1.5">${badge}${monthly}</span>`;
      },
    },
    {
      field: 'created_at',
      headerName: 'Date',
      editable: false,
      width: 200,
      cellClass: `${SECONDARY_CELL_CLASS} tabular-nums`,
      valueFormatter: (params: CellParams) => this.formatDate(params.value as Date | string),
    },
    {
      field: 'receipt_status',
      headerName: 'Receipt',
      editable: false,
      sortable: false,
      width: 170,
      cellRenderer: (params: CellParams) => {
        const badge = receiptStateBadge(params.value, params?.data?.['receipt_number']);
        const title = badge.hint ? ` title="${escapeHtml(badge.hint)}"` : '';
        return `<span class="${statusBadgeClass(badge.type)}"${title}>${escapeHtml(badge.label)}</span>`;
      },
    },
  ];

  constructor() {
    // Fix this instance's slice of the ledger before the child grid's first fetch.
    this.donationsSvc.listScope = this.scope;

    // `?record=1` opens the form. It is taken out of the address, so the same link works again.
    effect(() => {
      const dialog = this.recordDialog();
      if (!dialog || !this.params()?.has('record')) return;
      untracked(() => {
        if (this.canWrite()) dialog.open();
        void this.address.write(this.route, { record: null });
      });
    });

    // Reload whenever a gift or pledge is written anywhere in the app — this page's own Record
    // donation dialog, the sibling All/One-time tab, or a person's page. Both tabs stay alive in
    // the route-reuse cache, so a page that did not do the recording kept its old rows until the
    // browser reloaded; a page that is detached right now reacts when it is shown again.
    // The first load covers every gift written before this page existed.
    let seen = untracked(this.donationsChanged.version);
    effect(() => {
      const version = this.donationsChanged.version();
      if (version === seen) return;
      seen = version;
      // The grid listens to the service's refresh signal and re-fetches its current page. It also says
      // so, on which the template loads the totals again.
      untracked(() => this.donationsSvc.triggerRefresh());
    });
  }

  ngOnInit(): void {
    void this.loadSummary();
  }

  protected openRecordDonation(): void {
    this.recordDialog()?.open();
  }

  protected formatDate(date: Date | string): string {
    return this.dates.formatDateTime(date, 'compact');
  }

  /** Safe lookup into the fixed method → label map — `method` is a checked DB text column, not a
   * TS-narrowed union, so this guards with `in` rather than asserting the type. */
  protected methodLabel(method: string): string {
    return method in DONATION_METHOD_LABELS ? DONATION_METHOD_LABELS[method as DonationMethod] : method;
  }

  /** The retry button on the totals-failed state, and every time the grid loads its rows again. */
  protected retrySummary(): void {
    void this.loadSummary();
  }

  private readonly summaryGuard = createRequestGuard();

  private async loadSummary(): Promise<void> {
    const isCurrent = this.summaryGuard.begin();
    const end = this._loading.begin();
    try {
      const summary = await this.donationsSvc.getLedgerSummary(this.scope);
      if (!isCurrent()) return;
      this.summary.set(summary);
    } catch (_err) {
      if (!isCurrent()) return;
      this._loading.fail(loadFailureReason(_err));
      if (this.summary()) this.alertSvc.showError('We couldn’t refresh the donation totals. Try again.');
    } finally {
      end();
    }
  }
}
