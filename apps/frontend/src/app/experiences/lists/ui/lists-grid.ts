import { Component, OnInit, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { describeListDefinition } from '@experiences/lists/services/list-definition';
import { ListsRefreshService } from '@experiences/lists/services/lists-refresh.service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { provideDataGridConfig } from '@frontend/shared/components/datagrid/datagrid.tokens';
import type { CellParams, ColumnDef as ColDef } from '@frontend/shared/components/datagrid/grid-defaults';
import { Icon } from '@icons/icon';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { createRequestGuard } from '@uxcommon/request-guard';
import { CanWriteDirective } from '@uxcommon/write-access';
import { MAX_PAGE_SIZE, UpdateListType } from '../../../../../../../libs/common/src';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { CustomFieldsService } from '@frontend/services/custom-fields.service';
import { DateFormatService } from '../../../shared/services/date-format.service';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Component({
  selector: 'pc-lists-grid',
  imports: [CanWriteDirective, DataGrid, Icon, GridHeaderComponent],
  host: { class: 'block h-full' },
  template: `
    <!-- The same distance from the edges as a page whose grid draws its own header. -->
    <div class="flex h-full min-h-0 flex-col px-4 pt-4 pb-2 sm:px-6 sm:pt-6">
      <!-- The one header of a list page. The grid's own title and toolbar are switched off below. -->
      <pc-grid-header title="Lists" [totalSentence]="summarySentence()">
        <button *pcCanWrite type="button" class="btn btn-primary btn-sm gap-1.5 shrink-0" (click)="grid.doAdd()">
          <pc-icon name="plus" [size]="4"></pc-icon>
          <span>New list</span>
        </button>
      </pc-grid-header>

      <pc-datagrid
        #grid
        class="min-h-0 flex-1"
        [colDefs]="col"
        [disableDelete]="false"
        [disableView]="false"
        [allowFilter]="false"
        [enableSelection]="false"
        [showToolbar]="false"
        [showColumnMenus]="false"
        addRoute="add"
        i18n-addRoute
        (reloading)="loadCounts()"
      ></pc-datagrid>

      <!-- Footer explainer (verbatim §8): narrates what each list type does. -->
      <p class="mt-3 text-xs leading-relaxed text-muted">
        Smart lists update automatically as people and households change. Static lists keep the original matches. Open a
        list to see its members, newsletters and history.
      </p>
    </div>
  `,
  providers: [
    { provide: AbstractAPIService, useExisting: ListsService },
    provideDataGridConfig({
      messages: {
        entityNoun: 'list',
        entityNounPlural: 'lists',
        exportEntity: 'lists',
        exportFileName: 'lists-export.csv',
      },
    }),
  ],
})
export class ListsGridComponent implements OnInit {
  private readonly dates = inject(DateFormatService);
  private readonly refreshSvc = inject(ListsRefreshService);
  private readonly listsSvc = inject(ListsService);
  private readonly campaignCtx = inject(CampaignContextService);
  private readonly customFields = inject(CustomFieldsService);
  private readonly grid = viewChild<DataGrid<'lists', UpdateListType>>('grid');

  /** The active campaign's word for the seat it contests, or null when it declares no office. */
  private readonly seatLabel = computed<string | null>(() => this.campaignCtx.seatLabel());

  /** Counts for the grain sentence, refreshed alongside the grid. Null until they are read. */
  private readonly counts = signal<{ total: number; smart: number; static: number } | null>(null);

  protected readonly summarySentence = computed<string | null>(() => {
    const counts = this.counts();
    // Not read yet, or could not be read: that is not "No lists yet".
    if (!counts) return null;
    const { total, smart, static: staticCount } = counts;
    if (total === 0) return 'No lists yet · create a smart list that refreshes itself or a static snapshot';
    return `${countOf(total, 'list')} · ${formatNumber(smart)} smart (refresh themselves), ${formatNumber(staticCount)} static (fixed snapshots)`;
  });

  constructor() {
    // The form of a list announces a change through this service, and the page of a list through
    // ListsService, which the grid listens to by itself. The first load covers every earlier change.
    let seen = untracked(this.refreshSvc.refreshCount);
    effect(() => {
      const count = this.refreshSvc.refreshCount();
      if (count === seen) return;
      seen = count;
      untracked(() => void this.grid()?.refresh());
    });
  }

  public ngOnInit(): void {
    void this.campaignCtx.ensureLoaded();
    // Only the names in the "Definition" sentences depend on this, so a failure needs no message.
    this.customFields.load().catch((err: unknown) => console.error('Failed to load the custom fields', err));
    void this.loadCounts();
  }

  private readonly countsGuard = createRequestGuard();

  /** The numbers of the sentence: when the page opens, and each time the grid loads its rows again. */
  protected async loadCounts(): Promise<void> {
    const isCurrent = this.countsGuard.begin();
    try {
      // A full page window, and the total from the response's `count` — a bare getAll() gets the
      // repo's 100-row default, and counting rows.length made the header say "100 lists" for a
      // workspace with 300. The smart/static split still derives from the returned rows, which
      // covers every real workspace (the window is the server's page ceiling).
      const result = await this.listsSvc.getAll({ startRow: 0, endRow: MAX_PAGE_SIZE }, { skipErrorHandler: true });
      if (!isCurrent()) return;
      const rows = isRecord(result) && Array.isArray(result['rows']) ? result['rows'] : [];
      const total = isRecord(result) && typeof result['count'] === 'number' ? result['count'] : rows.length;
      let smart = 0;
      for (const r of rows) {
        if (isRecord(r) && r['is_dynamic'] === true) smart += 1;
      }
      this.counts.set({ total, smart, static: total - smart });
    } catch {
      // The grid below says that the lists could not be loaded. The sentence stays as it was.
    }
  }

  protected col: ColDef[] = [
    {
      // LIST — the name is the door: opens the list's own page at /lists/:id, which
      // shows the members grid, the campaign history and the activity log. `doorColumn`
      // routes the click through the grid's own open path, so the URL names the list
      // AND the detail page gets the filtered prev/next record pager.
      field: 'name',
      doorColumn: true,
      headerName: 'List',
      cellRenderer: (p: CellParams) => {
        const name = String(p?.value ?? p?.data?.['name'] ?? 'Untitled list');
        const link = `<span class="cursor-pointer text-xs font-medium hover:text-primary hover:underline">${escapeHtml(name)}</span>`;
        // Built-in lists (§8) carry the badge rather than a disabled-looking row:
        // say what it is up front instead of only explaining after a failed delete.
        if (p?.data?.['system_key']) {
          return `<span class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">${link}<span class="badge badge-ghost badge-xs whitespace-nowrap font-medium" title="Built in. It is always here and can’t be deleted.">Built in</span></span>`;
        }
        return link;
      },
    },
    {
      field: 'is_dynamic',
      headerName: 'Type',
      cellRenderer: (p: CellParams) => {
        const isSmart = p?.data?.['is_dynamic'] === true;
        return isSmart
          ? `<span class="badge badge-sm border-transparent bg-primary/10 font-medium text-primary">Smart</span>`
          : `<span class="badge badge-ghost badge-sm font-medium">Static</span>`;
      },
    },
    {
      field: 'object',
      headerName: 'Of',
      valueFormatter: (p: CellParams) => {
        const val = p?.value;
        if (val === 'people') return 'People';
        if (val === 'households') return 'Households';
        return typeof val === 'string' && val ? val : '—';
      },
    },
    {
      field: 'definition',
      headerName: 'Definition',
      // The seat label makes an electoral rule read in the campaign's own word ("Ward is 'Ward 4'"),
      // matching what the rule builder offered when the list was written.
      valueFormatter: (p: CellParams) =>
        describeListDefinition(p?.data?.['definition'], this.seatLabel(), this.customFields.fields()),
    },
    {
      field: 'list_size',
      headerName: 'Members',
      // Right-aligned, tabular figures (§1/§8). Populated for both types.
      valueFormatter: (p: CellParams) => formatNumber(Number(p?.value ?? 0)),
    },
    {
      field: 'last_used_in',
      headerName: 'Last used in',
      valueFormatter: (p: CellParams) => {
        const val = p?.value;
        return typeof val === 'string' && val.trim() ? val : 'Not used yet';
      },
    },
    {
      field: 'updated_at',
      headerName: 'Updated',
      valueFormatter: (p: CellParams) => this.dates.formatDateTime(p?.value as Date | string | null, 'compact') || '—',
    },
  ];
}
