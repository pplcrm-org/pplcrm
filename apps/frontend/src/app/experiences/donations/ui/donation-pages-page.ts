import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FormDetail, FormsService } from '@experiences/forms/services/forms-service';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { type PcStatusType, StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { Table } from '@uxcommon/components/table/table';
import { SortHeader, TableFilter, TableNoMatch } from '@uxcommon/components/table/table-controls';
import { createTableView } from '@uxcommon/components/table/table-view';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf } from '@uxcommon/number-text';
import { SentenceLabelPipe } from '@uxcommon/pipes/sentence-label.pipe';
import { CanWriteDirective } from '@uxcommon/write-access';

import { AuthService } from '../../../auth/auth-service';
import { createCachedPageLoader } from '../../../routing/cached-page-loader';
import { DonationsService, type DonationPageTotals } from '../../../services/api/donations-service';
import { loadFailureReason } from '../../../services/api/user-message';
import { donationPageUrl } from '../../../shared/public-pages';
import { WorkspaceCurrencyService } from '../../../shared/services/currency.service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { DonationsHeader } from './donations-header';

const STATUS_TYPES: Record<FormDetail['status'], PcStatusType> = {
  draft: 'neutral',
  published: 'success',
  archived: 'warning',
};

/**
 * The Donation pages tab of Donations: every public page that takes gifts by card. Until 2026-12 they
 * were rows of the Forms list; they are made, opened and edited under `/donation-pages`, so they are
 * listed where their gifts are.
 */
@Component({
  selector: 'pc-donation-pages-page',
  imports: [
    CanWriteDirective,
    DonationsHeader,
    EmptyState,
    Icon,
    LoadFailed,
    RouterLink,
    SentenceLabelPipe,
    SortHeader,
    StatusBadge,
    Table,
    TableFilter,
    TableNoMatch,
  ],
  template: `
    <div class="pc-page">
      <pc-donations-header
        description="Public pages that take one-time and monthly gifts by card."
        [sentence]="_loading.loaded() && !loadFailed() ? countOf(pages().length, 'donation page') : null"
      />

      @if (loadFailed()) {
        <pc-load-failed
          message="We couldn’t load your donation pages."
          [reason]="_loading.failedReason()"
          [busy]="_loading.active()"
          (retry)="retry()"
        />
      } @else if (_loading.loaded() && pages().length === 0) {
        <pc-empty-state
          icon="document-currency-dollar"
          title="No donation pages yet"
          hint="A donation page takes gifts by card and records each one here."
        >
          <a *pcCanWrite routerLink="/donation-pages/add" class="btn btn-primary btn-sm">New donation page</a>
        </pc-empty-state>
      } @else {
        @if (pages().length > 0) {
          <pc-table-filter class="mb-3 block" noun="donation pages" [view]="view" />
        }
        <pc-table [columns]="7" [loading]="!_loading.loaded()">
          <ng-container pcTableHead>
            <th pcSortHeader="name" [view]="view">Page</th>
            <th pcSortHeader="gift" [view]="view">Gift</th>
            <th pcSortHeader="status" [view]="view">Status</th>
            <th pcSortHeader="gifts" [view]="view" class="text-right">Gifts</th>
            <th pcSortHeader="raised" [view]="view" class="text-right">Raised</th>
            <th pcSortHeader="updated" [view]="view">Updated</th>
            <th class="text-right">Actions</th>
          </ng-container>

          @if (view.filtering() && view.shown() === 0) {
            <tr>
              <td colspan="7" class="px-6"><pc-table-no-match noun="donation pages" [view]="view" /></td>
            </tr>
          }
          @for (page of view.rows(); track page.id) {
            <tr>
              <td>
                <a [routerLink]="['/donation-pages', page.id]" class="font-semibold text-primary hover:underline">
                  {{ page.name }}
                </a>
              </td>
              <td class="text-base-content/70">{{ giftLabel(page) }}</td>
              <td>
                <pc-status-badge size="sm" [type]="statusType(page)">{{ page.status | sentenceLabel }}</pc-status-badge>
              </td>
              <td class="text-right tabular-nums">{{ giftCount(page) ?? '—' }}</td>
              <td class="text-right tabular-nums">{{ raised(page) }}</td>
              <td class="text-base-content/70">{{ updated(page) }}</td>
              <td class="text-right">
                @if (page.status === 'published' && page.slug) {
                  <button type="button" class="btn btn-ghost btn-xs gap-1 text-primary" (click)="copyLink(page.slug)">
                    <pc-icon name="document-duplicate" [size]="3"></pc-icon>
                    Copy link
                  </button>
                }
                <a
                  *pcCanWrite
                  [routerLink]="['/donation-pages', page.id, 'edit']"
                  class="btn btn-ghost btn-xs gap-1 text-primary"
                >
                  <pc-icon name="pencil-square" [size]="3"></pc-icon>
                  Edit
                </a>
              </td>
            </tr>
          }
        </pc-table>
        @if (pages().length > 0) {
          <p class="mt-2 text-xs text-base-content/70">
            Counts gifts made through each page. Gifts from before pages were tracked are not included.
          </p>
        }
      }
    </div>
  `,
})
export class DonationPagesPageComponent implements OnInit {
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly dates = inject(DateFormatService);
  private readonly donationsSvc = inject(DonationsService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly formsSvc = inject(FormsService);

  protected readonly countOf = countOf;
  protected readonly pages = signal<FormDetail[]>([]);
  /** By page id. Null until read, and when it could not be read: zero would be a claim. */
  private readonly totals = signal<ReadonlyMap<string, DonationPageTotals> | null>(null);
  protected readonly _loading = createLoadingGate();
  /** A failed load with nothing on screen is not "no donation pages yet". */
  protected readonly loadFailed = computed(() => this._loading.failed() && this.pages().length === 0);

  protected readonly view = createTableView({
    rows: this.pages,
    search: (page) => [page.name, this.giftLabel(page), page.status],
    sort: {
      name: (page) => page.name,
      gift: (page) => this.giftLabel(page),
      status: (page) => page.status,
      gifts: (page) => this.giftCount(page),
      // Gifts in two currencies have no single total; their cents together still order the rows.
      raised: (page) => this.raisedCents(page),
      updated: (page) => new Date(page.updated_at),
    },
  });

  private readonly loader = createCachedPageLoader({
    gate: this._loading,
    noun: 'donation pages',
    changed: () => this.formsSvc.refreshCount(),
    fetch: () => this.formsSvc.listForms(),
    apply: (rows) => {
      this.pages.set(rows.filter((row) => row.form_type !== 'standard'));
      // Not waited for: the list is shown whether or not the totals arrive.
      void this.loadTotals();
    },
    onError: (err) => {
      this._loading.fail(loadFailureReason(err));
      if (this.pages().length > 0)
        this.alerts.showError('We couldn’t refresh your donation pages. The list may be out of date.');
    },
  });

  public ngOnInit(): void {
    void this.loader.load();
  }

  protected giftLabel(page: FormDetail): string {
    return page.form_type === 'recurring_donation' ? 'Monthly' : 'One-time';
  }

  protected giftCount(page: FormDetail): number | null {
    const totals = this.totals();
    return totals ? (totals.get(page.id)?.giftCount ?? 0) : null;
  }

  protected raised(page: FormDetail): string {
    const totals = this.totals();
    if (!totals) return '—';
    const byCurrency = totals.get(page.id)?.byCurrency ?? [];
    return this.money.formatTotals(byCurrency.map((row) => ({ currency: row.currency, cents: row.totalCents })));
  }

  private raisedCents(page: FormDetail): number | null {
    const totals = this.totals();
    if (!totals) return null;
    return (totals.get(page.id)?.byCurrency ?? []).reduce((sum, row) => sum + row.totalCents, 0);
  }

  private async loadTotals(): Promise<void> {
    try {
      const rows = await this.donationsSvc.getPageTotals();
      this.totals.set(new Map(rows.map((row) => [row.webFormId, row])));
    } catch {
      this.totals.set(null);
    }
  }

  protected statusType(page: FormDetail): PcStatusType {
    return STATUS_TYPES[page.status];
  }

  protected updated(page: FormDetail): string {
    return this.dates.format(page.updated_at, 'compact') || '—';
  }

  protected copyLink(slug: string): void {
    const url = donationPageUrl(this.auth.getUser()?.tenant_slug, slug);
    void this.writeLink(url);
  }

  private async writeLink(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      this.alerts.showSuccess('Link copied');
    } catch {
      this.alerts.showError('We couldn’t copy the link. Open the page and copy it from there.');
    }
  }

  protected retry(): void {
    void this.loader.load();
  }
}
