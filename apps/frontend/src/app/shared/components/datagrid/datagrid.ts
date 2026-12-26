//tsco: ignore

import {
  AfterViewInit,
  Component,
  ElementRef,
  Injector,
  OnDestroy,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Tags } from '@experiences/tags/ui/tags';
import { AbstractAPIService } from '@frontend/services/api/abstract-api.service';
import { SEARCH_TYPING_PAUSE_MS, SearchService } from '@frontend/services/api/search-service';
import { CachedPageShownService } from '@frontend/routing/cached-page-shown.service';
import { ConfirmDialogService } from '@frontend/services/shared-dialog.service';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';
import {
  type Cell,
  type Header,
  type HeaderGroup,
  type Row,
  type SortingState,
  type Table,
  ColumnDef as TSColumnDef,
  type Updater,
} from '@tanstack/table-core';
import {
  GRID_FILTER_OPERATORS,
  type GridFilterField,
  type GridFilterFields,
  type GridFilterMenu,
  type GridFilterOption,
  MAX_PAGE_SIZE,
  QueryBuilderGroupNode,
  getAllOptionsType,
  isOfferedGridFilter,
} from '../../../../../../../libs/common/src';
// Virtualizer handled via controller
// Context available for future slices/controllers (not yet used here)
// import { GridContextService } from './state/grid-context.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { CAN_WRITE } from '@uxcommon/write-access';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { DateFormatService } from '../../services/date-format.service';
import { injectHelpDoor } from '../../help-doors';

import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { QueryBuilderComponent, QueryBuilderField } from '../query-builder/query-builder';
import { PinningController } from './controllers/pinning.controller';
import { RecordLinksController } from './controllers/record-links.controller';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG, type DataGridConfig } from './datagrid.tokens';
import { type ColumnDef as ColDef, SELECTION_COLUMN } from './grid-defaults';
import type { GridBulkAction, GridFiltersInForce, GridRow } from './types';
import { DataGridDataService } from './services/data.service';
import { DataGridFiltersService, type SelectEditorOptions } from './services/filters.service';
import { GridAdvancedFilterService } from './services/grid-advanced-filter.service';
import { GridTagFilterService } from './services/grid-tag-filter.service';
import { DataGridNavService } from './services/nav.service';
import { DataGridSelectionService } from './services/selection.service';
import { DataGridTableService } from './services/table.service';
import { TagNamesChangedService, TagOptionsService } from './services/tag-options.service';
import { DataGridUtilsService } from './services/utils.service';
import { DataGridFilterPanelComponent } from './ui/datagrid-filter-panel';
import { DataGridToolbarComponent } from './ui/datagrid-toolbar';
import { DataGridFilterChipsComponent } from './ui/datagrid-filter-chips';
import { DataGridBulkBarComponent } from './ui/datagrid-bulk-bar';
import type { SingleSelectOption } from './ui/singleselect-filter';

/** The most existing tags offered while typing in the bulk tag box. */
const MAX_TAG_SUGGESTIONS = 8;
/** On a phone the pinned name column is no wider than this, so that other columns fit beside it. */
const PHONE_NAME_WIDTH_PX = 150;

/** One removable chip in the active-filters row above the grid. */
export interface GridFilterChip {
  kind: 'narrow' | 'tag' | 'issue' | 'list' | 'column' | 'advanced' | 'search';
  key: string;
  label: string;
}
// Header and inline filters rendered inline in template now
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import DOMPurify from 'dompurify';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BulkActionsController } from './controllers/bulk-actions.controller';
import { ColumnWidthController } from './controllers/column-width.controller';
import { EditingController } from './controllers/editing.controller';
import { FetchController } from './controllers/fetch.controller';
import { FilterAddressController } from './controllers/filter-address.controller';
import { FilterChipsController } from './controllers/filter-chips.controller';
import { KeyboardController } from './controllers/keyboard.controller';
import { ReorderController } from './controllers/reorder.controller';
import { ResizingController } from './controllers/resizing.controller';
import { EditableCellDirective } from './directives/editable-cell.directive';
import { HeaderResizeDirective } from './directives/header-resize.directive';
import { GridStoreService } from './services/grid-store.service';
import { isRecord } from './is-record';
import { rowDisplayName } from './row-display-name';
import { TagCellController } from './controllers/tag-cell.controller';
import { UndoManager } from './undo-redo-mgr';

@Component({
  selector: 'pc-datagrid',
  imports: [
    Icon,
    EmptyState,
    DataGridToolbarComponent,
    DataGridFilterPanelComponent,
    Tags,
    EditableCellDirective,
    HeaderResizeDirective,
    QueryBuilderComponent,
    GridHeaderComponent,
    DataGridFilterChipsComponent,
    DataGridBulkBarComponent,
    ModalShell,
  ],
  templateUrl: './datagrid.html',
  host: { '(document:pointerdown)': 'onDocumentPointerDown($event)' },
  styleUrl: './datagrid.css',
  providers: [
    GridStoreService,
    PinningController,
    ResizingController,
    ReorderController,
    KeyboardController,
    EditingController,
    FetchController,
    ColumnWidthController,
    RecordLinksController,
    BulkActionsController,
    TagCellController,
    FilterAddressController,
    FilterChipsController,
  ],
})
export class DataGrid<T extends keyof Models, U> implements OnInit, AfterViewInit, OnDestroy {
  public readonly config = inject<DataGridConfig>(DATA_GRID_CONFIG, { optional: true }) ?? DEFAULT_DATA_GRID_CONFIG;
  protected readonly dialogs = inject(ConfirmDialogService);
  public readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly searchSvc = inject(SearchService);
  /** Host element handed to the grid-presence registry — see SearchService (REVIEW7 D4). */
  private readonly hostRef = inject(ElementRef);

  // Header resize handled by ResizingController

  //private readonly themeSvc = inject(ThemeService);
  public readonly _loading = createLoadingGate();

  // Persistence
  private _persistKey = 'pcdg';
  // selection width tracked in store
  // Selection resize handled by ResizingController
  // dragColId handled in ReorderController
  // Infinite append state handled by controller
  public readonly gridTable = viewChild<ElementRef<HTMLTableElement>>('gridTable');

  // Sticky pin offsets
  // header widths tracked by PinningController

  // Other State
  private lastRowHovered: string | undefined;
  private oldFilterText = '';
  // pin offsets tracked by PinningController

  // Optional cache placeholder removed (unused in current implementation)
  private readonly scrollerRef = viewChild<ElementRef<HTMLDivElement>>('scroller');
  private tsColumns: TSColumnDef<GridRow, unknown>[] = [];
  public tsTable: Table<GridRow> | undefined;
  private readonly pctrl = inject(PinningController);
  public updateHeaderWidths = () => {
    const table = this.gridTable()?.nativeElement;
    if (!table) return;
    requestAnimationFrame(() => {
      if (!this.pctrl) return;
      this.pctrl.measureHeaderWidths(table);
      const minMap = this.computeHeaderMinWidths(table);
      if (Object.keys(minMap).length > 0) {
        this.headerMinWidths.set(minMap);
        this.enforceWidthMinimums(minMap);
      }
    });
  };
  // Virtualizer disabled for paginated grid

  // Injected Services
  private readonly canWrite = inject(CAN_WRITE);
  public readonly alertSvc = inject(AlertService);
  private readonly dateFormatSvc = inject(DateFormatService);
  private readonly pageShown = inject(CachedPageShownService);
  private readonly dataSvc = inject(DataGridDataService);
  private readonly filtersSvc = inject(DataGridFiltersService);
  private readonly selSvc = inject(DataGridSelectionService);
  private readonly tableSvc = inject(DataGridTableService);
  private readonly navSvc = inject(DataGridNavService);
  private readonly utilsSvc = inject(DataGridUtilsService);
  public readonly store = inject(GridStoreService);
  private readonly rctrl = inject(ResizingController);
  private readonly kctrl = inject(KeyboardController);
  private readonly editingCtrl = inject(EditingController);
  private readonly fetchCtrl = inject(FetchController);
  private readonly widthCtrl = inject(ColumnWidthController);
  private readonly recordLinksCtrl = inject(RecordLinksController);
  private readonly bulkCtrl = inject(BulkActionsController);
  private readonly tagCellCtrl = inject(TagCellController);
  private readonly filterAddressCtrl = inject(FilterAddressController);
  private readonly filterChipsCtrl = inject(FilterChipsController);
  private readonly reorder = inject(ReorderController);
  /** The top search box's text, or nothing in a grid that ignores it. */
  public readonly searchTerm = linkedSignal(() => (this.ignoreGlobalSearch() ? '' : this.searchSvc.searchSignal()));
  private readonly hasEditableColumns = signal(false);
  // A "door" column (e.g. the People Name cell) opens the record on click and
  // replaces the hover open-icon; when present the selection column narrows to 36px.
  protected readonly hasDoorColumn = signal(false);
  public readonly headerMinWidths = signal<Record<string, number>>({});
  private readonly dgListsSvc = inject(ListsService, { optional: true });
  public readonly flashedCells = signal<Set<string>>(new Set());
  protected readonly countRowSelected = computed(() =>
    this.allSelected() ? this.allSelectedCount() : this.selectedIdSet().size,
  );

  private readonly selectionColumnWidthPx = 72;
  public readonly headerAutoSizeBufferPx = 8;

  protected fixedWidthPx(colId: string | null | undefined): number | null {
    if (this.staysOnPhone(colId)) return Math.min(this.widthCtrl.columnWidthPx(colId), PHONE_NAME_WIDTH_PX);
    return this.widthCtrl.fixedWidthPx(colId);
  }

  protected columnMinWidthPx(colId: string | null | undefined): number {
    const min = this.widthCtrl.columnMinWidthPx(colId);
    return this.staysOnPhone(colId) ? Math.min(min, PHONE_NAME_WIDTH_PX) : min;
  }

  protected tableMinWidthPx(): number | null {
    return this.widthCtrl.tableMinWidthPx();
  }

  /** On a phone, whether this is the name column, which stays in place when the grid scrolls sideways. */
  private staysOnPhone(colId: string | null | undefined): boolean {
    return this.pctrl.phone() && !!colId && this.getColDefById(colId)?.doorColumn === true;
  }

  // Computed derivations
  // Page size selection (persisted via GridStoreService)
  protected readonly pageSize = this.store?.pageSize ?? signal(25);
  protected readonly pageSizeChoices = computed(() => {
    const base = [25, 50, 100];
    const current = this.pageSize();
    return base.includes(current) ? base : [current, ...base];
  });
  protected readonly totalPages = computed(() => this.dataSvc.computeTotalPages(this.totalCountAll(), this.pageSize()));
  protected readonly canNext = computed(() => this.pageIndex() + 1 < this.totalPages());
  protected readonly canPrev = computed(() => this.pageIndex() > 0);
  public readonly displayedCount = computed(() => this.rows().length);
  protected readonly isEmptyState = computed(
    () =>
      this.hasLoaded() &&
      !this.isLoading() &&
      !this.showLoadError() &&
      this.totalCountAll() === 0 &&
      !this.anyFilterActive(),
  );
  /**
   * The latest load failed and there are no earlier rows to keep showing. Nothing is known about
   * how many records exist, so the grid offers a retry and states no count.
   */
  protected readonly showLoadError = computed(() => this.fetchCtrl.loadFailed() && this.rows().length === 0);
  protected readonly knownTotal = computed(() =>
    this.hasLoaded() && !this.showLoadError() ? this.totalCountAll() : null,
  );

  public readonly hasActiveFilters = computed(
    () =>
      this.selectedTags().length > 0 ||
      this.selectedIssues().length > 0 ||
      Object.keys(this.filterValues())?.length > 0 ||
      this.hasActiveAdvancedFilters(),
  );

  /** True when a filter other than the search is narrowing the results. */
  private readonly hasOtherFilters = computed(
    () => this.hasActiveFilters() || this.selectedListId() !== null || this.selectedNarrowType() !== null,
  );

  /**
   * True when anything the user chose — a search, a filter or a list — is narrowing the results. The
   * list of a page that shows one list's members (the `listId` input) does not count.
   */
  public readonly anyFilterActive = computed(() => this.hasOtherFilters() || this.searchTerm().trim() !== '');

  /** Every active filter as a named, individually removable chip. */
  public readonly filterChips = computed<GridFilterChip[]>(() => {
    const chips: GridFilterChip[] = [];

    // An active search is filter truth too — surface it as a removable chip (§2), so it lives
    // in one place whether it arrived from the navbar search or the command palette hand-off.
    const search = this.searchTerm().trim();
    if (search) {
      chips.push({ kind: 'search', key: 'search', label: `Search: "${search}"` });
    }

    const narrow = this.selectedNarrowType();
    if (narrow !== null) {
      const option = this.narrowTypeOptions().find((o) => o.value === narrow);
      chips.push({ kind: 'narrow', key: narrow, label: `Type: ${option?.label ?? narrow}` });
    } else {
      // Tags chosen via a narrow-type preset are represented by the narrow chip alone.
      // Selected tags combine with OR and land as a single removable chip (§2).
      const tags = this.selectedTags();
      if (tags.length) {
        chips.push({ kind: 'tag', key: 'tags', label: `Tags: any of ${tags.join(', ')}` });
      }
    }

    // Selected issues combine with OR and land as a single removable chip (§2).
    const issues = this.selectedIssues();
    if (issues.length) {
      chips.push({ kind: 'issue', key: 'issues', label: `Issues: any of ${issues.join(', ')}` });
    }

    const listId = this.selectedListId();
    if (listId !== null) {
      const list = this.availableLists().find((l) => String(l['id'] ?? '') === String(listId));
      // A saved filter or a link can name a list that was deleted since.
      const name = list?.['name'] ?? (this.availableLists().length ? 'no longer available' : 'selected');
      chips.push({ kind: 'list', key: String(listId), label: `List: ${String(name)}` });
    }

    for (const [field, value] of Object.entries(this.filterValues())) {
      const text = this.describeDeclaredFilter(field, value) ?? this.describeFilterValue(value);
      if (!text) continue;
      chips.push({ kind: 'column', key: field, label: `${this.columnLabelFor(field)}: ${text}` });
    }

    if (this.hasActiveAdvancedFilters()) {
      chips.push({ kind: 'advanced', key: 'advanced', label: 'Advanced query' });
    }

    return chips;
  });

  public readonly canSaveAsSmartList = computed(
    () => this.canWrite() && this.saveAsSmartList() !== null && this.filterChips().length > 0,
  );

  public onSaveAsSmartList(): void {
    this.saveAsSmartList()?.(this.filterChipsCtrl.filtersInForce());
  }

  public removeFilterChip(chip: GridFilterChip): void {
    return this.filterChipsCtrl.removeFilterChip(chip);
  }

  public clearAllFilters(): void {
    return this.filterChipsCtrl.clearAllFilters();
  }

  private describeDeclaredFilter(field: string, filter: unknown): string | null {
    return this.filterChipsCtrl.describeDeclaredFilter(field, filter);
  }

  public declaredFilter(field: string, menu: GridFilterMenu): GridFilterField | null {
    return this.filterChipsCtrl.declaredFilter(field, menu);
  }

  public offersFilter(field: string, menu: GridFilterMenu): boolean {
    return this.filterChipsCtrl.offersFilter(field, menu);
  }

  public readonly filterOperatorsFor = (field: string): readonly GridFilterOption[] =>
    GRID_FILTER_OPERATORS[this.declaredFilter(field, 'columns')?.kind ?? 'text'];

  /**
   * The values a column's filter is picked from, or null when the value is typed. With declared
   * columns these are the stored values of a fixed set, or the names of the tags in use.
   */
  protected readonly filterChoicesFor = (field: string): readonly GridFilterOption[] | null => {
    const declared = this.declaredFilter(field, 'columns');
    if (declared?.choices) return declared.choices;
    if (declared && declared.kind !== 'tag') return null;
    return this.panelOptionsFor(field)?.map((option) => ({ value: option, label: option })) ?? null;
  };

  /** The kind of box a typed filter value goes in. */
  public readonly filterInputTypeFor = (field: string): 'number' | 'text' =>
    this.declaredFilter(field, 'columns')?.kind === 'number' ? 'number' : 'text';

  private isUsableFilter(field: string, op: string, value: string): boolean {
    return this.filterChipsCtrl.isUsableFilter(field, op, value);
  }

  public onHeaderFilterChoice(field: string, value: string): void {
    return this.filterChipsCtrl.onHeaderFilterChoice(field, value);
  }

  public buildAdvancedFilterModel(): QueryBuilderGroupNode | undefined {
    return this.filterChipsCtrl.buildAdvancedFilterModel();
  }

  private describeFilterValue(value: unknown): string {
    return this.filterChipsCtrl.describeFilterValue(value);
  }

  // ── "+ Add filter" quick pill — a single field → operator → value entry that lands as one
  //    removable column chip. Reuses the same `filterValues` model the column/panel filters use
  //    (so removal, persistence, and the server filterModel all flow through the existing path);
  //    it does NOT fork a parallel filter representation.
  public readonly addFilterField = signal<string>('');
  public readonly addFilterOp = signal<string>('contains');
  public readonly addFilterValue = signal<string>('');
  public readonly addFilterOperators = computed(() => this.filterOperatorsFor(this.addFilterField()));
  public readonly addFilterChoices = computed(() => {
    const field = this.addFilterField();
    return field ? (this.declaredFilter(field, 'columns')?.choices ?? null) : null;
  });

  public selectAddFilterField(field: string): void {
    return this.filterChipsCtrl.selectAddFilterField(field);
  }

  /** Fields offered in the Add-filter pill — every column the page can filter except the tag/issue
   * columns (those have their own dashed pills) and non-data columns. */
  public readonly addFilterFields = computed<Array<{ field: string; label: string }>>(() =>
    this.colDefs().flatMap((c) =>
      c.field &&
      c.field !== 'actions' &&
      c.field !== 'tags' &&
      c.field !== 'issues' &&
      c.tagColumn !== true &&
      this.offersFilter(c.field, 'columns')
        ? [{ field: c.field, label: c.headerName || c.field }]
        : [],
    ),
  );

  /** Whether the currently-selected operator needs a value (isEmpty/isNotEmpty do not). */
  public readonly addFilterNeedsValue = computed(() => {
    const op = this.addFilterOp();
    return op !== 'isEmpty' && op !== 'isNotEmpty';
  });

  /** Whether the Add-filter pill holds a filter that can be applied. */
  public readonly addFilterReady = computed(
    () =>
      this.addFilterField() !== '' &&
      this.isUsableFilter(this.addFilterField(), this.addFilterOp(), this.addFilterValue().trim()),
  );

  public applyAddFilter(): void {
    return this.filterChipsCtrl.applyAddFilter();
  }

  /** Saved-list options for the dashed "Lists" pill (mirrors the toolbar's mapping). */
  public readonly listOptions = computed<SingleSelectOption[]>(() =>
    this.availableLists().map((l) => ({ value: String(l['id'] ?? ''), label: String(l['name'] ?? '') })),
  );

  public isColFiltered(field: string): boolean {
    return this.filterChipsCtrl.isColFiltered(field);
  }
  // "The first load has finished" comes straight from the loading gate's ungated
  // `loaded` signal — set when a fetch completes (so totalCountAll is already in
  // place), even for a sub-300ms fetch that never trips the delayed spinner.
  public readonly hasLoaded = this._loading.loaded;

  /** Placeholder rows for the first-load skeleton (mirrors pc-table's default of 5). */
  protected readonly skeletonRowList = Array.from({ length: 5 }, (_, i) => i);
  public readonly gridSvc = inject<AbstractAPIService<T, U>>(AbstractAPIService);
  protected readonly hasSelection = computed(() =>
    this.allSelected() ? this.allSelectedCount() > 0 : this.selectedIdSet().size > 0,
  );
  public readonly hasSingleSelection = computed(() =>
    this.allSelected() ? this.allSelectedCount() === 1 : this.selectedIdSet().size === 1,
  );

  // Entity noun for selection/bulk-bar copy (e.g. "person"/"people"); defaults to row/rows.
  public readonly entityNoun = this.config.messages.entityNoun ?? 'row';
  public readonly entityNounPlural = this.config.messages.entityNounPlural ?? 'rows';
  public nounFor(n: number): string {
    return n === 1 ? this.entityNoun : this.entityNounPlural;
  }

  /**
   * The no-data empty state's copy and create action, derived from the same entityNoun the
   * toolbar's create button uses so the two can never disagree ("New person" in both places).
   * Falls back to generic wording when a grid config sets no noun.
   */
  public readonly hasEntityNoun = this.entityNoun !== 'row';
  private readonly emptyText = computed(() =>
    this.archiveMode() ? this.config.messages.archiveEmpty : this.config.messages.empty,
  );
  public readonly emptyStateTitle = computed(() => {
    // The page shows one list's members. The workspace may hold many records that are not in it.
    if (this.listId()) return `No ${this.recordsWord} in this list`;
    return this.emptyText()?.title ?? (this.hasEntityNoun ? `No ${this.entityNounPlural} yet` : 'Nothing here yet');
  });
  public readonly emptyStateHint = computed(() => {
    if (this.listId()) return undefined;
    return (
      this.emptyText()?.hint ??
      (this.hasEntityNoun
        ? `Your ${this.entityNounPlural} will appear here once you add the first one.`
        : 'Records will appear here once you add the first one.')
    );
  });
  private readonly recordsWord = this.hasEntityNoun ? this.entityNounPlural : 'records';
  /** Shown when a search or a filter matched nothing: names the search when there is one. */
  protected readonly noMatchTitle = computed(() => {
    const searched = this.searchTerm() ? this.searchSvc.typedText().trim() || this.searchTerm() : '';
    if (!searched) return `No ${this.recordsWord} match your filters`;
    const alsoFiltered = this.hasOtherFilters() ? ' and your filters' : '';
    return `No ${this.recordsWord} match “${searched}”${alsoFiltered}`;
  });
  protected readonly clearNoMatchLabel = computed(() => {
    if (!this.searchTerm()) return 'Clear all filters';
    return this.hasOtherFilters() ? 'Clear search and filters' : 'Clear search';
  });
  protected readonly loadErrorTitle = this.hasEntityNoun
    ? `We couldn’t load your ${this.entityNounPlural}`
    : 'We couldn’t load this list';
  public readonly addLabel = computed(() => (this.hasEntityNoun ? `New ${this.entityNoun}` : 'New'));

  // Bulk "Add tag" and "Remove tag": one inline field in the bulk action bar (§2).
  public readonly bulkTagMode = signal<'add' | 'remove' | null>(null);
  public readonly bulkTagValue = signal('');
  /** Existing tags that contain the typed text, so that a typing mistake does not make a second tag. */
  public readonly bulkTagSuggestions = computed(() => {
    const typed = this.bulkTagValue().trim().toLowerCase();
    if (!typed) return [];
    return this.allAvailableTags()
      .filter((tag) => tag.toLowerCase().includes(typed) && tag.toLowerCase() !== typed)
      .slice(0, MAX_TAG_SUGGESTIONS);
  });
  public openBulkTag(mode: 'add' | 'remove' = 'add'): void {
    return this.tagCellCtrl.openBulkTag(mode);
  }
  public cancelBulkTag(): void {
    return this.tagCellCtrl.cancelBulkTag();
  }
  public applyBulkTag(): Promise<void> {
    return this.tagCellCtrl.applyBulkTag();
  }

  // Display range helpers (1-based)
  protected readonly displayStartIndex = computed(() => {
    const total = this.totalCountAll();
    if (!total) return 0;
    return this.pageIndex() * this.pageSize() + 1;
  });
  protected readonly displayEndIndex = computed(() => {
    const total = this.totalCountAll();
    if (!total) return 0;
    const end = (this.pageIndex() + 1) * this.pageSize();
    return Math.min(end, total);
  });

  // Pager tooltips: enabled states name the action, disabled states name the
  // unmet condition (§2 pagination honesty / §7.2 acceptance checklist).
  protected readonly firstPageTitle = 'First page';
  protected readonly prevPageTitle = 'Previous page';
  protected readonly nextPageTitle = 'Next page';
  protected readonly lastPageTitle = 'Last page';
  protected readonly onFirstPageTitle = "You're on the first page";
  protected readonly onLastPageTitle = "You're on the last page";

  // Hidden columns list for header menu as a computed
  protected readonly hiddenColumns = computed(() => {
    const v = this.colVisibility();
    return this.colDefsWithEdit.map((c) => c.field as string).filter((f) => !!f && v[f] === false) as string[];
  });
  protected readonly selectedOnPageCount = computed(() => {
    if (this.allSelected()) return 0;
    const set = this.selectedIdSet();
    let cnt = 0;
    for (const r of this.rows()) {
      const id = this.toId(r);
      if (id && set.has(id)) cnt++;
    }
    return cnt;
  });
  public readonly rowNavigatesToDetail = computed(
    () => !this.disableView() && !(this.canWrite() && this.hasEditableColumns()),
  );
  protected readonly isPageFullySelected = computed(() =>
    this.selSvc.isPageFullySelected(this.allSelected(), this.displayedCount(), this.selectedOnPageCount()),
  );

  // State & UI Signals
  // Removed isRowSelected in favor of hasSelection computed
  protected readonly router = inject(Router);
  public readonly undoMgr = new UndoManager();

  private readonly sectionHelp = injectHelpDoor();
  /** Explicit article id wins; otherwise the section's guide, resolved from the URL. */
  protected readonly helpDoor = computed<string>(() => this.helpArticle() ?? this.sectionHelp());

  // Select-all-across-results state
  public readonly allSelected = this.store?.allSelected ?? signal(false);
  public readonly allSelectedCount = this.store?.allSelectedCount ?? signal(0);
  public readonly allSelectedIdSet = this.store?.allSelectedIdSet ?? signal(new Set());
  public readonly allSelectedIds = this.store?.allSelectedIds ?? signal([]);
  public readonly allSelectedMatched = this.store?.allSelectedMatched ?? signal(0);
  public readonly allSelectedCapped = this.store?.allSelectedCapped ?? signal(false);
  public archiveMode = signal(false);
  public colDefsWithEdit: ColDef[] = [SELECTION_COLUMN];
  public colVisibility = this.store?.colVisibility ?? signal({});
  public readonly colWidths = this.store?.colWidths ?? signal({});

  // Inline edit state
  /** The cell that last had focus; it is the grid's one tab stop among cells. See cellTabStop(). */
  protected readonly focusedCell = signal<{ rowId: string; colId: string } | null>(null);
  /** The column whose options menu is open. */
  protected readonly openColumnMenu = signal<string | null>(null);
  public editingCell = signal<{ id: string; field: string } | null>(null);
  public editingValue = signal<unknown>('');
  public tagSearch = signal('');
  public filterValues = this.store?.filterValues ?? signal({});
  protected isLoading = this._loading.visible;
  public readonly isRefreshing = signal(false);
  public pageIndex = this.store?.pageIndex ?? signal(0);
  public panelFilters = this.store?.panelFilters ?? signal({});
  protected rowHeight = 36;

  // Table state (TanStack-like minimal state)
  public readonly rows = this.store?.rows ?? signal<GridRow[]>([]);
  protected selectedIdSet = this.store?.selectedIdSet ?? signal(new Set());
  public selectionStickyWidth = this.store?.selectionStickyWidth ?? signal(48);
  protected showFilterPanel = signal(false);
  protected showFilters = signal(false);
  /** The one sort signal, owned by the store (see `GridStoreService.sorting`). */
  public sorting = this.store?.sorting ?? signal<SortingState>([]);
  public suppressHeaderDrag = false;
  public totalCountAll = signal(0);
  // viewport handled by controller

  public readonly importCSV = output<string>();
  /**
   * The grid asks for its rows again because records may have changed: a save or bulk action in this
   * tab, the Refresh button, or this kept page being shown again. A page loads the totals it shows
   * beside the grid on this. A filter, sort or page change does not fire it: it changes no total.
   */
  public readonly reloading = output<void>();
  public readonly showArchiveIcon = input<boolean>(false);
  public readonly archiveIcon = input<PcIconNameType>('archive-box');
  public readonly archiveTip = input<string>('See archived tasks');
  public readonly labelForFn = (f: string) => this.panelLabelFor(f);
  // Header handlers now called directly by pc-dg-header via injection
  // header resize handled by pcHeaderResize directive

  // Inline filters row injects DataGrid directly; no adapters needed

  // Row/cell adapters used by directives/templates
  public readonly toIdFn = (row: unknown) => this.toId(row);
  public readonly inputTypeForFn = (col: ColDef) => this.inputTypeFor(col);
  public readonly createPayloadFn = (row: GridRow, key: string) => this.utilsSvc.createPayload(row, key);
  public readonly updateEditedRowInCachesFn = (
    id: string,
    f: string | undefined,
    v: unknown,
    prev?: unknown,
    tagType?: 'tag' | 'issue',
  ) => this.updateEditedRowInCaches(id, f, v, prev, tagType);
  public readonly updateTableWindowFn = (s: number, e: number) => this.updateTableWindow(s, e);
  // Expose a simple persist method for header/directives
  public requestPersist() {
    this.store?.requestPersist();
  }
  public readonly coerceFn = (c: ColDef, raw: unknown) => this.coerceEditingValue(c, raw);

  public readonly editableCfg = (row: GridRow, col: ColDef) => ({
    row,
    col,
    toId: this.toIdFn,
    coerce: this.coerceFn,
    value: () => {
      const current = this.editingValue();
      return Array.isArray(current) ? [...current] : current;
    },
    setEditingCell: (v: { id: string; field: string } | null) => this.editingCell.set(v),
    setEditingValue: (v: unknown) => this.editingValue.set(v),
    getCellValue: (r: GridRow, c: ColDef) => this.getCellValue(r, c),
    getEditingDisplayValue: (r: GridRow, c: ColDef) => this.getEditingDisplayValue(r, c),
    createPayload: this.createPayloadFn,
    applyEdit: (id: string, data: Partial<GridRow>) =>
      this.gridSvc
        .update(id, data as unknown as U)
        .then(() => true)
        .catch(() => false),
    updateEditedRow: this.updateEditedRowInCachesFn,
    updateWindow: this.updateTableWindowFn,
    startIndex: () => this.startIndex(),
    endIndex: () => this.endIndex(),
    showSuccess: (m: string) => this.alertSvc.showSuccess(m),
    showError: (m: string) => this.alertSvc.showError(m),
    undo: () => this.undoMgr.undo(),
    customCommit: this.isTagColumn(col)
      ? async () => {
          await this.commitTagColumn(row, col);
        }
      : undefined,
    isEditable: () => this.isCellEditable(row, col),
    isEditingCell: () => {
      const ec = this.editingCell();
      return ec !== null && ec.id === this.toIdFn(row) && ec.field === col.field;
    },
  });

  /**
   * What this user is offered. A page turns an action on or off with the inputs below; a Viewer is
   * offered none that change records or start an export, because the server refuses them.
   */
  public readonly canAdd = computed(() => this.canWrite() && !!this.addRoute());
  public readonly canDelete = computed(() => this.canWrite() && !this.disableDelete());
  public readonly canMerge = computed(() => this.canWrite() && !this.disableMerge());
  public readonly canImport = computed(() => this.canWrite() && !this.disableImport());
  public readonly canExport = computed(() => this.canWrite() && !this.disableExport());
  public readonly canEditRows = computed(() => this.canWrite());
  /** Rows are ticked only to do something with them, so there is nothing to tick for a Viewer. */
  public readonly canSelect = computed(() => this.canWrite() && this.enableSelection());

  // Inputs & Outputs
  public addRoute = input<string | null>(null);
  public viewRoute = input<string | null>(null);
  public allowFilter = input<boolean>(true);
  public colDefs = input<ColDef[]>([]);
  /**
   * The columns this page's list query can filter on. Every filter menu offers only these, and a
   * saved filter on any other is dropped. Null offers every column, whether or not the query reads it.
   */
  public filterFields = input<GridFilterFields | null>(null);
  /** What "Save as smart list" beside the filters does. Null leaves the button out. */
  public saveAsSmartList = input<((filters: GridFiltersInForce) => void) | null>(null);
  /** Actions of the page itself in the selection bar, e.g. "Add to list". */
  public bulkActions = input<readonly GridBulkAction[]>([]);
  public disableDelete = input<boolean>(true);
  public disableMerge = input<boolean>(true);
  public disableExport = input<boolean>(false);
  /** A page's own delete flow. See `DeleteOverrideResult` for what its answer means. */
  public confirmDeleteOverride = input<
    ((selected: (Partial<RowOf<T>> & { id: string })[]) => Promise<DeleteOverrideResult>) | null
  >(null);
  public disableImport = input<boolean>(false);
  public disableRefresh = input<boolean>(false);
  public disableView = input<boolean>(true);
  public enableSelection = input<boolean>(true);
  public rowCanSelect = input<(row: GridRow) => boolean>(() => true);
  public limitToTags = input<string[]>([]);
  public limitToIssues = input<string[]>([]);
  public narrowTypeOptions = input<Array<{ label: string; value: string | null; tags: string[]; count?: number }>>([]);
  public plusIcon = input<PcIconNameType>('plus');

  public showToolbar = input<boolean>(true);
  /** Per-column sort/filter/hide dropdown in the header. Off for read-only "reference table" grids. */
  public showColumnMenus = input<boolean>(true);
  /** Toolbar Columns picker (desktop dropdown and the phone "Columns…" row). Off for grids
   * whose column set is deliberately fixed (e.g. Donations). */
  public showColumnsButton = input<boolean>(true);
  /** Advanced-query-builder entry points (desktop and mobile). Off keeps the simple filter
   * panel and chip-row filters while dropping the rule builder. */
  public showQueryBuilder = input<boolean>(true);
  public isCellEditableOverride = input<((row: GridRow, col: ColDef) => boolean) | null>(null);

  public readonly externalAdvancedFilterModel = input<QueryBuilderGroupNode | null>(null);
  /** Set on a grid inside a form: the text in the top search box then does not filter its rows. */
  public readonly ignoreGlobalSearch = input<boolean>(false);
  public listId = input<string | null>(null);
  public title = input<string | null>(null);
  public description = input<string | null>(null);
  public showDescription = input<boolean>(false);

  /**
   * Help Center article behind the header's ⓘ. Left unset it resolves from the route,
   * so every grid page offers its own guide for free; pass '' to suppress the door.
   */
  public helpArticle = input<string | null>(null);

  /**
   * Grain-specific total sentence rendered under the title (spec §5), e.g.
   * "5,012 people total" / "1,890 households across 8 wards" / "611 people in 214 companies".
   * When filters are active the header prefixes it: "43 match your filters · {sentence}".
   */
  public totalSentence = input<string | null>(null);

  /**
   * Grain-tab layout (People/Households/Companies grids, spec §5 + owner screenshot):
   * no in-grid title/ⓘ (redundant with the sidebar + breadcrumb) — the grain tabs and
   * toolbar share one band, and the count sentence renders below the filter row.
   */
  public grainLayout = input<boolean>(false);

  /**
   * Content-fit column sizing. When true, columns render at their content/configured width
   * instead of the browser stretching every column to fill the table, and a blank trailing
   * cell absorbs the leftover width so short columns stay tight and the row still spans full
   * width. Off by default so existing grids keep their proportional-stretch layout.
   */
  public fitColumns = input<boolean>(false);

  private readonly countFormatter = new Intl.NumberFormat();
  /** "5,012" */
  protected formatCount(count: number): string {
    return this.countFormatter.format(count);
  }

  /** The row with the filter buttons is on the page. */
  protected readonly showsFilterRow = computed(
    () =>
      this.showToolbar() &&
      (this.allowFilter() || this.showTagFilter() || this.showIssueFilter() || this.showListFilter()),
  );

  /** The "43 match your filters · 5,012 people total" sentence, rendered below the filter row in grain layout. */
  public readonly countSentence = computed<string | null>(() => {
    const count = this.knownTotal();
    const sentence = this.totalSentence();
    if (count !== null && this.anyFilterActive()) {
      const matched =
        count === 1 ? '1 matches your filters' : `${this.countFormatter.format(count)} match your filters`;
      return sentence ? `${matched} · ${sentence}` : matched;
    }
    if (sentence) return sentence;
    if (count === null) return null;
    return count === 1 ? '1 total' : `${this.countFormatter.format(count)} total`;
  });

  protected readonly dgTagOptionsSvc = inject(TagOptionsService);
  private readonly tagNamesChanged = inject(TagNamesChangedService);

  // ── Tag / Issue filter — delegated to GridTagFilterService ───────────────
  private readonly tagFilter = new GridTagFilterService();

  // Proxy aliases — same public names the toolbar template accesses via grid.*
  public readonly allAvailableTags = this.tagFilter.allAvailableTags;
  public readonly selectedTags = this.tagFilter.selectedTags;
  public readonly tagSearchQuery = this.tagFilter.tagSearchQuery;
  public readonly allAvailableIssues = this.tagFilter.allAvailableIssues;
  public readonly selectedIssues = this.tagFilter.selectedIssues;
  public readonly issueSearchQuery = this.tagFilter.issueSearchQuery;
  public readonly filteredAvailableTags = this.tagFilter.filteredAvailableTags;
  public readonly filteredAvailableIssues = this.tagFilter.filteredAvailableIssues;

  // showTagFilter / showIssueFilter must stay here — they depend on the colDefs input signal
  public readonly showTagFilter = computed(() => {
    const defs = this.colDefs();
    return defs.some((col) => col.field === 'tags' || col.tagColumn === true);
  });

  public readonly showIssueFilter = computed(() => {
    const defs = this.colDefs();
    return defs.some((col) => col.field === 'issues' || col.field === 'issue');
  });

  public readonly showNarrowTypeFilter = computed(() => this.narrowTypeOptions().length > 0);
  public readonly selectedNarrowType = signal<string | null>(null);
  public readonly displayTitle = computed(() => {
    const selected = this.selectedNarrowType();
    if (selected !== null) {
      const option = this.narrowTypeOptions().find((o) => o.value === selected);
      if (option) return option.label;
    }
    return this.title() ?? null;
  });

  public selectNarrowType(value: string | null): void {
    // Already on this view — nothing to fetch.
    if (this.selectedNarrowType() === value) return;
    this.selectedNarrowType.set(value);
    const option = this.narrowTypeOptions().find((o) => o.value === value);
    const tags = option?.tags ?? [];
    this.tagFilter.selectedTags.set([...tags]);
    // A view is a server-side tag filter, so fetch page 1 of the new set — but via
    // the normal loading gate, not doRefresh()'s forced 1s spinner (that's for the
    // manual Refresh button). Feels like filtering, not a hard reload.
    void this.loadPage(0);
  }

  public toggleTagFilter(tag: string, checked: boolean) {
    this.selectedNarrowType.set(null);
    this.tagFilter.toggleTagFilter(tag, checked);
  }
  public clearTagsFilter() {
    this.selectedNarrowType.set(null);
    this.tagFilter.clearTagsFilter();
  }
  public selectAllTags() {
    this.tagFilter.selectAllTags();
  }
  public clearAllTagsVisible() {
    this.tagFilter.clearAllTagsVisible();
  }
  public toggleIssueFilter(issue: string, checked: boolean) {
    this.tagFilter.toggleIssueFilter(issue, checked);
  }
  public clearIssuesFilter() {
    this.tagFilter.clearIssuesFilter();
  }
  public selectAllIssues() {
    this.tagFilter.selectAllIssues();
  }
  public clearAllIssuesVisible() {
    this.tagFilter.clearAllIssuesVisible();
  }

  public selectedListId = signal<string | null>(null);
  public availableLists = signal<GridRow[]>([]);
  public activeListId = computed(() => this.listId() || this.selectedListId());
  public readonly showListFilter = computed(() => {
    const entity = this.config.messages.exportEntity;
    return (entity === 'persons' || entity === 'households') && !!this.dgListsSvc;
  });

  public selectListFilter(id: string) {
    this.selectedListId.set(id);
    void this.loadPage(0);
  }

  public clearListFilter() {
    this.selectedListId.set(null);
    void this.loadPage(0);
  }

  // ── Advanced Filter Builder — delegated to GridAdvancedFilterService ──────
  public readonly advFilter = new GridAdvancedFilterService();
  protected readonly tagsSvc = inject(TagsService, { optional: true });

  // Proxy aliases — same public names used by the toolbar and datagrid.html
  public readonly showAdvancedFilterBuilder = this.advFilter.showAdvancedFilterBuilder;
  public readonly advFilterRoot = this.advFilter.advFilterRoot;
  protected readonly advFilterDraft = this.advFilter.draftRoot;
  public readonly hasActiveAdvancedFilters = this.advFilter.hasActiveAdvancedFilters;

  protected readonly advancedFilterFields = computed<QueryBuilderField[]>(() => {
    return this.ruleColDefs()
      .filter((c) => c.field && c.field !== 'actions' && c.field !== SELECTION_COLUMN.field)
      .map((c) => {
        const fieldName = c.field ?? '';
        const isTagCol = fieldName === 'tags' || fieldName === 'issues' || c.tagColumn === true;
        const declared = this.declaredFilter(fieldName, 'rules');
        const choices = declared?.choices;
        return {
          name: fieldName,
          label: c.headerName || fieldName,
          operators: [...GRID_FILTER_OPERATORS[declared?.kind ?? 'text']],
          inputType: choices ? ('select' as const) : isTagCol ? ('autocomplete' as const) : ('text' as const),
          ...(choices ? { choices: [...choices] } : {}),
        };
      });
  });

  /** The columns the rule builder offers. */
  private ruleColDefs(): ColDef[] {
    return this.colDefsWithEdit.filter((c) => !c.field || this.offersFilter(c.field, 'rules'));
  }

  public openAdvancedFilterBuilder() {
    this.advFilter.openAdvancedFilterBuilder(() => this.ruleColDefs());
  }
  public switchToAdvancedFilter() {
    this.advFilter.switchToAdvancedFilter(
      () => this.showFilterPanel.set(false),
      () => this.ruleColDefs(),
    );
  }
  public applyAdvancedFilter() {
    this.advFilter.apply(() => void this.loadPage(0));
  }
  public clearAdvancedFilter() {
    this.advFilter.clear(() => void this.loadPage(0));
  }
  public onAdvancedFilterChanged() {
    this.advFilter.draftEdited();
  }

  private _initialized = false;
  private _destroyed = false;
  private _lastPageSize: number | null = null;

  /** Changes when records may have changed: a save in this tab, or this kept page being shown again. */
  private readonly changeMark = computed(() => `${this.gridSvc.refreshCount()}/${this.pageShown.count()}`);
  /** `changeMark` when the newest request for rows was sent, or null when its answer was not used. */
  private loadedMark: string | null = untracked(this.changeMark);
  /** `changeMark` when `reloading` was last fired. */
  private announcedMark = untracked(this.changeMark);
  /** Where the rows were scrolled to. The browser forgets it when a kept page leaves the screen. */
  private scrolledTo = { top: 0, left: 0 };

  constructor() {
    if (this.store) {
      this.store.grid = this;
      // A selection belongs to the rows that match the current search and filters. The store
      // empties it when this text changes; sort and paging are not part of it.
      this.store.setMatchScope(computed(() => this.fetchCtrl.matchScope()));
      this.store.setFilterCheck((field, filter) => {
        if (this.filterFields() === null) return true;
        const declared = this.declaredFilter(field, 'columns');
        return declared !== null && isOfferedGridFilter(declared, isRecord(filter) ? filter : { value: filter });
      });
    }

    // Navbar crumbs for grid pages come from the route's `data.breadcrumb` via
    // BreadcrumbDefaultsService — the grid no longer publishes its own. (Publishing
    // here broke on route-reuse: detached grids never ran their clear-on-destroy.)

    // Records changed elsewhere, or may have while this kept page was off screen: `refreshCount` does
    // not count the saves of colleagues, public forms and jobs. The first load covers every change
    // made before the grid existed. A reload waits until an open cell editor is closed. It is decided
    // a microtask later, so that one load answers several signals and any load they start themselves.
    effect(() => {
      this.changeMark();
      this.editingCell();
      queueMicrotask(() => this.reloadIfChanged());
    });
    effect(() => {
      this.pageShown.count();
      const scroller = this.scrollerRef()?.nativeElement;
      if (!scroller) return;
      scroller.scrollTop = this.scrolledTo.top;
      scroller.scrollLeft = this.scrolledTo.left;
    });

    // A tag or issue was made, renamed or deleted: the Tags and Issues filters must offer it.
    let seenTagNames = untracked(this.tagNamesChanged.version);
    effect(() => {
      const version = this.tagNamesChanged.version();
      if (version === seenTagNames) return;
      seenTagNames = version;
      void this.tagFilter.loadNames(this.dgTagOptionsSvc);
    });

    // Clear the tag search box whenever a different cell enters edit mode
    effect(() => {
      this.editingCell();
      this.tagSearch.set('');
    });

    // This grid's page is on screen, for the first time or again from the cache: a search typed for
    // another list does not apply here.
    effect(() => {
      this.pageShown.count();
      if (!this.ignoreGlobalSearch()) untracked(() => this.searchSvc.showList());
    });

    // React to global search (SSRM: trigger server-side filter)
    effect(() => {
      const quickFilterText = this.searchTerm();

      // Keep track of the old filter text to avoid unnecessary roundtrip
      if (quickFilterText !== this.oldFilterText) {
        this.oldFilterText = quickFilterText;
        void this.loadPage(0);
      }
    });
    // When page size changes, go back to first page (after init)
    effect(() => {
      const size = this.pageSize();
      if (!this._initialized) {
        this._lastPageSize = size;
        return;
      }
      if (this._lastPageSize === size) return;
      this._lastPageSize = size;
      void this.loadPage(0);
    });
    // Keep table data + selection synced when rows change (the store syncs the sort)
    effect(() => {
      this.tableSvc.setTableData(this.tsTable, this.rows(), this.buildRowSelectionForCurrentData());
    });

    // The three effects below react to inputs that change WHICH rows match. Each loads the first
    // page directly: doRefresh() is for the Refresh button only — it keeps the current page and
    // ignores a call made while it is still running, which dropped these changes. A change made
    // before the first load has ended is picked up by ngOnInit.
    // One effect for both inputs, so a host that changes them together causes one load.
    // The values the grid starts with are set in ngOnInit, before the saved filters are restored.
    let seenTags: string[] | null = null;
    let seenIssues: string[] | null = null;
    effect(() => {
      const tags = this.limitToTags();
      const issues = this.limitToIssues();

      untracked(() => {
        if (seenTags && tags !== seenTags) this.tagFilter.selectedTags.set([...tags]);
        if (seenIssues && issues !== seenIssues) this.tagFilter.selectedIssues.set([...issues]);
        seenTags = tags;
        seenIssues = issues;
        if (this._initialized) {
          void this.loadPage(0);
        }
      });
    });

    effect(() => {
      this.externalAdvancedFilterModel();
      untracked(() => {
        if (this._initialized) {
          void this.loadPage(0);
        }
      });
    });

    effect(() => {
      this.listId();
      untracked(() => {
        if (this._initialized) {
          void this.loadPage(0);
        }
      });
    });
    // Virtualizer count sync handled by controller
    // Pin offsets recompute centralized in PinningController
  }

  public getCountRowSelected() {
    return this.countRowSelected();
  }

  public getDefinition(): getAllOptionsType {
    return {
      searchStr: this.searchSvc.getFilterText(),
      sortModel: this.sorting().map((s) => ({ colId: s.id, sort: s.desc ? 'desc' : 'asc' })),
      filterModel: this.buildFilterModel(),
      tags: this.tagFilter.selectedTags(),
      issues: this.tagFilter.selectedIssues(),
    } as getAllOptionsType;
  }

  public ngAfterViewInit() {
    if (!this.store) {
      return;
    }
    // Virtualizer disabled for paged grid; no attach
    const el = this.scrollerRef()?.nativeElement;
    void el; // reserved for future use
    // Attach controllers to the table once
    this.pctrl.attachTable(this.tsTable);
    this.pctrl.init({
      getColWidth: (id) => this.getColWidth(id),
      getSelectionWidth: () => this.selectionStickyWidth(),
      getPinState: () => {
        const pin = this.tsTable?.getState().columnPinning;
        return { left: pin?.left ?? [], right: pin?.right ?? [] };
      },
    });
    // Measure header widths initially and on resize
    this.updateHeaderWidths();
    window.addEventListener('resize', this.updateHeaderWidths);
  }

  public ngOnDestroy(): void {
    this.cancelTypedFilterLoad();
    if (!this.store) {
      return;
    }
    // The navbar's ⌘K falls back to the command palette once no grid is listening.
    this.searchSvc.unregisterGridConsumer(this.hostRef.nativeElement);
    this._destroyed = true;
    this.fetchCtrl.dispose();
    this.tsTable = undefined;
    window.removeEventListener('resize', this.updateHeaderWidths);
  }

  public ngOnInit() {
    if (!this.store) {
      return;
    }

    // Tell the navbar a grid is consuming the search term on this page (⌘K = filter).
    if (!this.ignoreGlobalSearch()) {
      this.searchSvc.registerGridConsumer(this.hostRef.nativeElement);
      this.searchSvc.showList();
    }

    void (async () => {
      this.undoMgr.initialize(this);

      // The tag, issue and list names only fill the pickers; no request for rows reads them. So
      // they are not awaited, and the rows do not wait for them.
      void this.tagFilter.init({
        limitToTags: this.limitToTags(),
        limitToIssues: this.limitToIssues(),
        tagOptionsSvc: this.dgTagOptionsSvc,
        // Every tag/issue filter action calls this. A filter change loads the first page of the
        // new result; it must not go through doRefresh() (see the comment on that method).
        doRefresh: () => {
          void this.loadPage(0);
        },
      });

      void this.loadListNames();

      this.selectionStickyWidth.set(this.selectionColumnWidthPx);

      // Initialize persistence key
      const urlKey = typeof window !== 'undefined' ? window.location?.pathname || '' : '';
      this._persistKey = `pcdg:${urlKey}`;

      // Attempt to read saved column order before table creation
      let savedColumnOrder: string[] | undefined;
      try {
        const raw = localStorage.getItem(this._persistKey);
        if (raw) {
          const data = JSON.parse(raw || '{}') as { order?: string[] };
          if (Array.isArray(data?.order)) savedColumnOrder = data.order;
        }
      } catch {}

      // Note: allowFilter input retained for API compatibility (filter UI uses signals)
      const selectionCols = this.canSelect() ? [SELECTION_COLUMN] : [];
      this.colDefsWithEdit = [...selectionCols, ...this.colDefs()];
      this.hasEditableColumns.set(this.colDefsWithEdit.some((col) => !!col?.editable));
      this.hasDoorColumn.set(this.colDefsWithEdit.some((col) => !!col?.doorColumn));

      // Initialize column visibility defaults
      const vis: Record<string, boolean> = {};
      for (const c of this.colDefsWithEdit) if (c.field) vis[c.field] = c.hide !== true;
      this.colVisibility.set(vis);

      // Build TanStack columns
      this.tsColumns = this.tableSvc.buildTsColumns(this.colDefsWithEdit);
      this.tsTable = this.tableSvc.createGridTable({
        rows: this.rows(),
        columns: this.tsColumns,
        getRowId: (row: GridRow) => this.toId(row),
        state: {
          sorting: this.sorting(),
          columnVisibility: this.colVisibility(),
          rowSelection: this.buildRowSelectionForCurrentData(),
          columnPinning: { left: [], right: [] },
          columnSizing: {},
          columnOrder: savedColumnOrder || [],
        },
        onStateChange: () => this.syncSignalsFromTable(),
        onSortingChange: (updater: Updater<SortingState>) => {
          // Every sort action arrives here: header click, shift-click, column menu. Writing the
          // signal also saves the sort and updates the table and the header arrows.
          this.sorting.update((current) => (typeof updater === 'function' ? updater(current) : updater));
          void this.loadPage(0);
        },
        onRowSelectionChange: (updater: Updater<Record<string, boolean>>) => {
          const current = this.tsTable?.getState().rowSelection ?? {};
          const next = typeof updater === 'function' ? updater(current) : updater;
          const set = new Set(this.selectedIdSet());
          const canSelectFn = this.rowCanSelect();
          for (const row of this.rows()) {
            const id = this.toId(row);
            if (!id) continue;
            if (canSelectFn && !canSelectFn(row)) {
              set.delete(id);
              continue;
            }
            if (next[id]) set.add(id);
            else set.delete(id);
          }
          this.selectedIdSet.set(set);
        },
        onColumnSizingChange: (updater: Updater<Record<string, number>>) => {
          const current = this.tsTable?.getState().columnSizing ?? {};
          const next = typeof updater === 'function' ? updater(current) : updater;
          this.colWidths.set({ ...next });
          this.tsTable?.setOptions((prev) => ({ ...prev, state: { ...prev.state, columnSizing: next } }));
          this.store.requestPersist();
        },
      });

      // Attach to store for syncing & persistence
      try {
        this.store.attachTable(this.tsTable);
        this.store.setPersistKey(this._persistKey);
        this.store.setGetRowId((row: GridRow) => this.toId(row));
      } catch {}

      // Load persisted state and apply to table before first load
      if (this.config.pageSize && this.config.pageSize > 0) this.store.pageSize.set(this.config.pageSize);
      this.store.loadState();
      this.filterAddressCtrl.start();
      // A door column replaces the open-icon, so the selection column only needs
      // to fit the checkbox (36px); without one it also holds the open-icon (72px).
      this.selectionStickyWidth.set(this.hasDoorColumn() ? 36 : this.selectionColumnWidthPx);

      // This load sends the current search text, so the search effect has nothing to add.
      this.oldFilterText = this.searchTerm();
      await this.loadPage(0);
      this._initialized = true;
      this._lastPageSize = this.pageSize();
      // Until here, the effects on the page size and on the filter inputs only took note.
      if (!this._destroyed && !this.fetchCtrl.isUpToDate()) await this.loadPage(0);
    })();
  }

  /** The saved lists the Lists filter offers. */
  private async loadListNames(): Promise<void> {
    if (!this.showListFilter() || !this.dgListsSvc) return;
    try {
      const listsResult: unknown = await this.dgListsSvc.getAll({ startRow: 0, endRow: MAX_PAGE_SIZE });
      const entity = this.config.messages.exportEntity;
      const expectedObject = entity === 'persons' ? 'people' : 'households';
      const listRows: unknown[] = Array.isArray(listsResult)
        ? listsResult
        : isRecord(listsResult) && Array.isArray(listsResult['rows'])
          ? listsResult['rows']
          : [];
      const filtered = listRows.filter((l): l is GridRow => isRecord(l) && l['object'] === expectedObject);
      this.availableLists.set(filtered);
    } catch (err) {
      console.error('Failed to load lists for filter:', err);
    }
  }

  public triggerFilterChanged() {
    void this.loadPage(0);
  }

  protected add() {
    this.navSvc.navigateIfValid(this.router, this.route, this.addRoute());
  }
  public doAdd() {
    this.add();
  }

  protected async cloneSelected(): Promise<void> {
    if (!this.hasSingleSelection()) return;
    const id = this.getSelectedRows()[0]?.id;
    if (!id) return;
    // A row ticked on another page is held as an id only, so its record is read again.
    const cloneData = this.rows().find((r) => this.toId(r) === id) ?? (await this.readRecord(id));
    if (cloneData === null) return;
    await this.router.navigate([this.addRoute()], { relativeTo: this.route, state: { cloneData } });
  }

  public runBulkAction(action: GridBulkAction): void {
    const ids = this.getSelectedRows().map((row) => row.id);
    if (ids.length) action.run(ids);
  }

  public doClone() {
    void this.cloneSelected();
  }

  /** One record from the server, or null when there is none to use: not readable, or the person left the page. */
  public async readRecord(id: string): Promise<GridRow | null> {
    const { url } = this.router;
    const end = this._loading.begin();
    try {
      const record = await this.gridSvc.getById(id);
      if (this._destroyed || this.router.url !== url) return null;
      if (isRecord(record)) return record;
    } catch {
      if (this._destroyed) return null;
    } finally {
      end();
    }
    this.alertSvc.showError('We couldn’t read the selected row. Try again.');
    return null;
  }

  protected applyPanelFilters() {
    const raw = this.panelFilters();
    const cleaned: Record<string, { op: string; value: unknown }> = {};
    for (const [k, v] of Object.entries(raw)) {
      const op = v?.op ?? 'contains';
      if (op === 'in' && Array.isArray(v?.value)) {
        // Chosen in the column header; the panel cannot show several values, so it keeps them.
        if (v.value.length) cleaned[k] = { op, value: v.value };
        continue;
      }
      const sv = String(v?.value ?? '').trim();
      if (op === 'isEmpty' || op === 'isNotEmpty') {
        cleaned[k] = { op, value: '' };
      } else if (this.isUsableFilter(k, op, sv)) {
        cleaned[k] = { op, value: sv };
      }
    }
    this.filterValues.set(cleaned);
    this.showFilterPanel.set(false);
    void this.loadPage(0);
  }

  public ariaSortHeader(h: Header<GridRow, unknown>): 'ascending' | 'descending' | 'none' {
    const s = this.sortDirectionOf(h);
    if (s === 'asc') return 'ascending';
    if (s === 'desc') return 'descending';
    return 'none';
  }

  /** How this column is sorted now, read from the sort signal so the header follows every change. */
  private sortDirectionOf(h: Header<GridRow, unknown>): 'asc' | 'desc' | null {
    const entry = this.sorting().find((s) => s.id === h.column.id);
    if (!entry) return null;
    return entry.desc ? 'desc' : 'asc';
  }

  public autoSizeColumn(h: Header<GridRow, unknown>) {
    return this.widthCtrl.autoSizeColumn(h);
  }

  // Virtualizer padding not used in paginated mode

  // Build a compact filter model from current UI filter values
  public buildFilterModel(): Record<string, unknown> {
    return this.filtersSvc.buildFilterModel(this.filterValues());
  }

  protected readonly sanitizer = inject(DomSanitizer);

  // Memoized sanitized cell HTML. callCellRenderer runs inside a template binding, so
  // it re-fires on every change-detection pass for every visible cell; without this it
  // would re-run the renderer AND DOMPurify O(rows × cols) times per CD cycle. Keyed by
  // the (stable) ColDef then the row data object — both WeakMap keys, so entries are
  // evicted automatically when a column or row is garbage-collected — and invalidated
  // when the cell's value changes.
  private readonly cellHtmlCache = new WeakMap<object, WeakMap<object, { value: unknown; html: SafeHtml }>>();
  private readonly emptyCellHtml: SafeHtml = this.sanitizer.bypassSecurityTrustHtml('');

  protected callCellRenderer(row: GridRow, col: ColDef): SafeHtml {
    const fn = col.cellRenderer;
    if (typeof fn !== 'function') {
      // Empty string is still valid SafeHtml
      return this.emptyCellHtml;
    }

    const value = this.hasValueFormatter(col) ? this.callValueFormatter(row, col) : this.getCellValue(row, col);

    let byRow = this.cellHtmlCache.get(col);
    if (!byRow) {
      byRow = new WeakMap<object, { value: unknown; html: SafeHtml }>();
      this.cellHtmlCache.set(col, byRow);
    }
    const cached = byRow.get(row);
    if (cached && Object.is(cached.value, value)) {
      return cached.html;
    }

    const raw = fn({ data: row, value, colDef: col });

    // Renderer strings may interpolate row data, so they are never trusted as-is:
    // DOMPurify strips script/event-handler payloads while keeping the markup
    // (class/style/img) renderers legitimately produce. SafeHtml is returned as-is.
    const html: SafeHtml =
      typeof raw === 'string' ? this.sanitizer.bypassSecurityTrustHtml(DOMPurify.sanitize(raw)) : (raw as SafeHtml);

    byRow.set(row, { value, html });
    return html;
  }

  protected callValueFormatter(row: GridRow, col: ColDef): unknown {
    const fn = col.valueFormatter;
    if (typeof fn === 'function') {
      return fn({ data: row, value: this.getCellValue(row, col), colDef: col });
    }
    return this.getCellValue(row, col);
  }

  /** Muted second line under a door cell (e.g. "3 people" under a household address). */
  protected callDoorSubtitle(row: GridRow, col: ColDef): string | null {
    const fn = col.doorSubtitle;
    if (typeof fn !== 'function') return null;
    return fn({ data: row, value: this.getCellValue(row, col), colDef: col });
  }

  /** The background class of the coloured dot before a cell's text, or null for a cell without one. */
  protected dotClassFor(row: GridRow, col: ColDef): string | null {
    return col.dot?.(this.getCellValue(row, col)) ?? null;
  }

  /** The first letters of the first and the last word of a name. */
  protected initialsOf(name: unknown): string {
    const words = typeof name === 'string' ? name.trim().split(/\s+/).filter(Boolean) : [];
    const last = words.length > 1 ? words[words.length - 1] : '';
    return `${words[0]?.charAt(0) ?? '?'}${last?.charAt(0) ?? ''}`.toUpperCase();
  }

  // canNext/canPrev are computed
  protected cancelEdit() {
    this.editingCell.set(null);
  }

  public clearAllSelection() {
    this.selectedIdSet.set(new Set());
    this.allSelected.set(false);
    this.allSelectedIds.set([]);
    this.allSelectedIdSet.set(new Set());
    this.allSelectedCount.set(0);
    this.allSelectedMatched.set(0);
    this.allSelectedCapped.set(false);
  }

  public clearHeaderFilter(field: string) {
    const next = { ...this.filterValues() };
    delete next[field];
    this.filterValues.set(next);
    void this.loadPage(0);
    this.store?.requestPersist();
  }

  protected clearPanelFilters() {
    this.panelFilters.set({});
  }

  public clearSort(h: Header<GridRow, unknown>) {
    h.column.clearSorting();
  }

  protected closePanel() {
    this.showFilterPanel.set(false);
  }

  public columnLabelFor(id: string): string {
    const c = this.colDefsWithEdit.find((x) => x.field === id);
    return c?.headerName || id;
  }

  /** Close the editor of one cell. A save that took a while must not close the cell opened since. */
  public closeEditor(id: string, field: string | undefined) {
    const open = this.editingCell();
    if (open?.id === id && open.field === field) this.editingCell.set(null);
  }

  protected async commitEdit(row: GridRow, col: ColDef) {
    if (!col.field) return;
    const id = this.toId(row);

    if (this.isTagColumn(col)) {
      await this.commitTagColumn(row, col);
      return;
    }

    const value = this.editingValue();
    if (this.editingCtrl) {
      await this.editingCtrl.commitSingleCell(row, col, this.coerceEditingValue(col, value));
    }
    this.closeEditor(id, col.field);
  }

  protected confirmMerge() {
    return this.bulkCtrl.confirmMerge();
  }

  protected confirmDelete(selectedRows?: (Partial<RowOf<T>> & { id: string })[]): Promise<boolean | void> {
    return this.bulkCtrl.confirmDelete(selectedRows);
  }
  public doConfirmDelete() {
    return this.bulkCtrl.doConfirmDelete();
  }

  public doConfirmMerge() {
    return this.bulkCtrl.doConfirmMerge();
  }
  public doConfirmExport() {
    return this.bulkCtrl.doConfirmExport();
  }
  public doExportSelected() {
    void this.bulkCtrl.exportSelected();
  }

  protected cyclePin(h: Header<GridRow, unknown>) {
    const current = this.pinState(h);
    const next = current === 'left' ? 'right' : current === 'right' ? false : 'left';
    const pin = h?.column?.pin;
    if (typeof pin === 'function') pin.call(h.column, next);
    this.store?.requestPersist();
  }

  public doImportCSV() {
    // Emit a simple signal so consumers can open their import UI
    this.importCSV.emit('open');
  }

  public endIndex(): number {
    return this.rows().length;
  }

  // exportToCSV removed (legacy path)
  public filter() {
    // Open right-side filter panel and seed with current filters
    const current = this.filterValues();
    this.panelFilters.set(this.filtersSvc.preparePanelFilters(current));
    this.showFilterPanel.set(true);
  }

  // Helpers for template-safe access to dynamic fields/formatters/renderers
  public getCellValue(row: GridRow, col: ColDef): unknown {
    const field = col.field ?? '';
    // Prefer valueGetter when provided
    const vget = col.valueGetter;
    if (typeof vget === 'function') {
      try {
        return vget({ data: row, colDef: col, value: field ? row[field] : undefined });
      } catch {
        // fall through to field lookup
      }
    }
    return field ? row[field] : undefined;
  }

  protected getEditingDisplayValue(row: GridRow, col: ColDef): unknown {
    return this.getCellValue(row, col);
  }

  public getColDefById(id: string): ColDef | undefined {
    return this.colDefsWithEdit.find((c) => c.field === id);
  }

  public getColWidth(id: string): number | null {
    return this.widthCtrl.getColWidth(id);
  }

  // displayedCount is computed
  public getFieldFromHeader(h: Header<GridRow, unknown>): string | null {
    const id = h?.column?.id;
    return typeof id === 'string' ? id : null;
  }

  protected getFilterArray(field: string): string[] {
    return this.filtersSvc.getFilterArray(this.filterValues(), field);
  }

  // Helper to derive filter select options from a column definition
  public getFilterOptionsForCol(col: ColDef): string[] | null {
    return this.filtersSvc.getFilterOptionsForCol(col);
  }

  public selectEditorOptions(col: ColDef): SelectEditorOptions | null {
    return this.filtersSvc.getSelectEditorOptions(col);
  }

  protected async onSelectChange(row: GridRow, col: ColDef, newValue: unknown) {
    const resolvedValue = Array.isArray(newValue) ? newValue[0] : newValue;
    // Update the editing value first so commitEdit reads the correct value
    this.editingValue.set(resolvedValue);
    await this.commitEdit(row, col);
  }

  /** Current editing value normalized for a text `[value]` binding (`null`/`undefined` → empty string). */
  protected editingValueText(): string {
    const v = this.editingValue();
    return v == null ? '' : String(v);
  }

  /**
   * Whether a single-select editor option matches the current editing value.
   * String comparison mirrors how the native `<option [value]>` stringifies values in the DOM.
   */
  protected isEditorOptionSelected(value: unknown): boolean {
    const raw = this.editingValue();
    const current = Array.isArray(raw) ? raw[0] : raw;
    return String(current ?? '') === String(value ?? '');
  }

  /** Whether a multi-select editor option is part of the current editing value array. */
  protected isEditorOptionMultiSelected(value: unknown): boolean {
    const raw = this.editingValue();
    if (!Array.isArray(raw)) return false;
    return raw.some((entry) => String(entry ?? '') === String(value ?? ''));
  }

  /** Multi-select editor change: editing value = the string values of all selected options. */
  protected onMultiSelectEditorChange(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    this.editingValue.set(Array.from(target.selectedOptions).map((opt) => opt.value));
  }

  protected tagsAsStrings(value: unknown): string[] {
    return this.tagCellCtrl.tagsAsStrings(value);
  }

  protected handleTagRemoved(row: GridRow, col: ColDef, tagName: string) {
    return this.tagCellCtrl.handleTagRemoved(row, col, tagName);
  }

  protected isTagColumn(col: ColDef): boolean {
    return this.tagCellCtrl.isTagColumn(col);
  }

  protected commitTagColumn(row: GridRow, col: ColDef) {
    return this.tagCellCtrl.commitTagColumn(row, col);
  }

  protected filteredTagChoices(col: ColDef): string[] {
    return this.tagCellCtrl.filteredTagChoices(col);
  }

  protected isTagChecked(tag: string): boolean {
    return this.tagCellCtrl.isTagChecked(tag);
  }

  protected toggleTagInEditor(tag: string, checked: boolean) {
    return this.tagCellCtrl.toggleTagInEditor(tag, checked);
  }

  protected tagTypeFor(col?: ColDef): 'tag' | 'issue' {
    return this.tagCellCtrl.tagTypeFor(col);
  }

  protected multiSelectHeight(options: SelectEditorOptions | null): string | null {
    if (!options?.multiple) return null;
    const rows = options.size && options.size > 0 ? Math.floor(options.size) : 5;
    const rowHeightRem = 1.6;
    const paddingRem = 0.75;
    return `${rows * rowHeightRem + paddingRem}rem`;
  }

  protected getTextEditorConfig(col: ColDef): { textarea: boolean; rows: number } {
    const params = this.resolveEditorParams(col);
    const multilineFlag = Boolean(params?.['textarea'] ?? params?.['multiline']);
    const rowsRaw = params?.['rows'] ?? params?.['textareaRows'] ?? params?.['lines'];
    const rowsNum = Number(rowsRaw);
    const rows = Number.isFinite(rowsNum) && rowsNum > 0 ? Math.floor(rowsNum) : 5;
    return { textarea: multilineFlag, rows: multilineFlag ? rows : 1 };
  }

  public getFilterValue(field: string): string {
    return this.filtersSvc.getFilterValue(this.filterValues(), field);
  }

  public getSelectedRows(): (Partial<RowOf<T>> & { id: string })[] {
    const currentRows = this.rows();
    const rowById = new Map<string, GridRow>();
    for (const row of currentRows) {
      const id = this.toId(row);
      if (id) rowById.set(id, row);
    }

    const toRow = (id: string): GridRow & { id: string } => {
      const fromPage = rowById.get(id);
      if (fromPage) {
        return { ...fromPage, id };
      }
      return { id };
    };

    if (this.allSelected()) {
      const ids = this.allSelectedIds();
      return ids.map((id) => toRow(id)) as unknown as (Partial<RowOf<T>> & { id: string })[];
    }
    const ids = this.selectedIdSet();
    return Array.from(ids).map((id) => toRow(id)) as unknown as (Partial<RowOf<T>> & { id: string })[];
  }

  /** Names a row's checkbox after the record, by the text of the column that opens it. */
  protected rowSelectLabel(row: GridRow): string {
    const door = this.colDefsWithEdit.find((col) => col.doorColumn);
    const shown = door ? this.getCellValue(row, door) : null;
    return `Select ${typeof shown === 'string' && shown.trim() ? shown.trim() : rowDisplayName(row)}`;
  }

  protected handleCellClick(row: GridRow, col: ColDef, event?: Event) {
    if (col.isCellInteractive && !col.isCellInteractive(row)) return;
    // The door cell (e.g. Name) opens the record, routing through view() so the
    // filtered record-navigation context (prev/next, "N of M") is captured.
    if (col.doorColumn) {
      const id = this.toId(row);
      if (id) this.openEdit(id);
      return;
    }
    if (typeof col.onCellClicked === 'function') {
      col.onCellClicked({ data: row, colDef: col, event });
    }
  }

  protected handleCellDblClick(row: GridRow, col: ColDef) {
    if (col.isCellInteractive && !col.isCellInteractive(row)) return;
    if (this.isCellEditable(row, col)) {
      this.startEdit(row, col);
      return;
    }
    if (typeof col.onCellDoubleClicked === 'function') {
      col.onCellDoubleClicked({ data: row, colDef: col });
    } else {
      this.openEditOnDoubleClick(row);
    }
  }

  protected hasCellRenderer(col: ColDef): boolean {
    return !!col.cellRenderer;
  }

  /** Resolves a column's optional `cellClass` (static string or per-row function) for the cell `<td>`. */
  protected cellClassFor(col: ColDef, row: GridRow): string {
    const cc = col.cellClass;
    if (!cc) return '';
    return (typeof cc === 'function' ? cc({ data: row, colDef: col }) : cc) ?? '';
  }

  protected hasValueFormatter(col: ColDef): boolean {
    return typeof col.valueFormatter === 'function';
  }

  // headerClick removed; using explicit header API bindings instead

  protected headerGroups(): HeaderGroup<GridRow>[] {
    return this.tsTable?.getHeaderGroups() ?? [];
  }

  protected hideAllCols() {
    const v = { ...this.colVisibility() };
    for (const c of this.colDefsWithEdit) if (c.field && !c.noHide) v[c.field] = false;
    this.colVisibility.set(v);
    if (this.tsTable) this.tsTable.setOptions((prev) => ({ ...prev, state: { ...prev.state, columnVisibility: v } }));
  }
  public hideAllColsPublic() {
    this.hideAllCols();
  }

  public hideColumn(h: Header<GridRow, unknown>) {
    const id = this.getFieldFromHeader(h);
    if (!id) return;
    this.toggleCol(id, false);
    if (typeof h?.column?.toggleVisibility === 'function') h.column.toggleVisibility(false);
  }

  // Inline filter row helpers for multi-select label
  public inlineFilterLabel(field: string): string {
    return this.filtersSvc.inlineFilterLabel(this.filterValues(), field);
  }

  protected inputTypeFor(col: ColDef): 'text' | 'number' | 'date' | 'color' {
    const t = String(col?.cellDataType || '').toLowerCase();
    if (t === 'number' || t === 'numeric') return 'number';
    if (t === 'date' || t === 'datetime' || t === 'dateonly') return 'date';
    if (t === 'color' || t === 'colour') return 'color';
    return 'text';
  }

  /**
   * Renders a raw cell value, applying the tenant's configured date format to date-typed columns that
   * don't define their own valueFormatter. Non-date columns are returned unchanged.
   */
  protected formatGridCell(col: ColDef, value: unknown): unknown {
    if (this.inputTypeFor(col) === 'date') {
      const formatted =
        typeof value === 'string' || typeof value === 'number' || value instanceof Date || value == null
          ? this.dateFormatSvc.format(value)
          : '';
      return formatted || value;
    }
    return value;
  }

  // Toolbar helpers
  public canUndo() {
    return !!this.undoMgr.canUndo();
  }
  public canRedo() {
    return !!this.undoMgr.canRedo();
  }
  public undo() {
    void this.undoMgr.undo();
  }
  public redo() {
    void this.undoMgr.redo();
  }
  public showFiltersState() {
    return this.showFilterPanel() || this.showFilters();
  }
  public archiveModeState() {
    return this.archiveMode();
  }
  public hasSelectionState() {
    return this.hasSelection();
  }
  public getColDefsForToolbar() {
    // Identity columns (noHide) are omitted from the visibility toggle list.
    return this.colDefsWithEdit.filter((c) => !c.noHide);
  }
  public getColVisibilityMap() {
    return this.colVisibility();
  }

  protected isColVisible(c: ColDef): boolean {
    const v = this.colVisibility();
    if (!c.field) return true;
    return v[c.field] !== false;
  }

  // Inline edit helpers
  protected isEditable(col: ColDef): boolean {
    return this.canWrite() && !!col?.editable;
  }

  public isCellEditable(row: GridRow, col: ColDef): boolean {
    if (!this.canWrite()) return false;
    const override = this.isCellEditableOverride();
    if (override) {
      return override(row, col);
    }
    if (!this.isEditable(col)) return false;
    const canSelectFn = this.rowCanSelect();
    if (canSelectFn && !canSelectFn(row)) return false;
    return true;
  }

  protected isCellPointerInteractive(row: GridRow, col: ColDef | undefined): boolean {
    if (!col) return false;
    if (col.isCellInteractive && !col.isCellInteractive(row)) return false;
    if (this.isCellEditable(row, col)) return false;
    if (typeof col.onCellDoubleClicked === 'function') return true;
    if (typeof col.onCellClicked === 'function') return true;
    return !this.disableView();
  }

  protected isPointerInteractive(col: ColDef | undefined): boolean {
    if (!col) return false;
    if (this.isEditable(col)) return false;
    if (typeof col.onCellDoubleClicked === 'function') return true;
    if (typeof col.onCellClicked === 'function') return true;
    return !this.disableView();
  }

  public isOptionChecked(field: string, option: string): boolean {
    return this.getFilterArray(field).includes(option);
  }

  // isPageFullySelected is computed
  protected isRowChecked(id: string): boolean {
    return this.allSelected() ? this.allSelectedIdSet().has(id) : this.selectedIdSet().has(id);
  }

  // Theme no-op (unused)

  // Sorting
  protected isSortable(col: ColDef | undefined): boolean {
    return !!col?.field && col.sortable !== false;
  }

  // TanStack helpers
  public leafHeaders(): Header<GridRow, unknown>[] {
    // Flat headers correspond to leaf columns
    return this.tsTable?.getFlatHeaders().filter((h) => h.column.getIsVisible()) ?? [];
  }

  public leftOffsetPx(colId: string): number {
    if (this.staysOnPhone(colId)) return this.canSelect() ? this.selectionStickyWidth() : 0;
    return this.pctrl?.leftOffsetPx(colId) ?? 0;
  }

  // merge action removed

  // Button-driven next page: replace current data
  protected async nextPage() {
    if (!this.canNext()) return;
    await this.loadPage(this.pageIndex() + 1, false);
  }

  // First/Last page navigation
  protected async firstPage() {
    if (!this.canPrev()) return;
    await this.loadPage(0, false);
  }
  protected async lastPage() {
    const last = Math.max(0, this.totalPages() - 1);
    if (this.pageIndex() >= last) return;
    await this.loadPage(last, false);
  }

  // Keyboard navigation between cells
  protected onCellKeydown(ev: KeyboardEvent) {
    // Ignore key handling when an input/select inside the cell is focused
    const tag = (ev.target as HTMLElement)?.tagName?.toLowerCase?.() || '';
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    this.kctrl?.handleCellKeydown(ev, {
      getColDefById: (id) => this.getColDefById(id),
      activate: (row, col, cell) => this.activateCell(row, col, cell, ev),
      rows: () => this.rows(),
    });
  }

  /** Enter on a cell: edit it if it can be edited, otherwise do what the mouse does there. */
  private activateCell(row: GridRow, col: ColDef, cell: HTMLElement, ev: Event) {
    if (this.isCellEditable(row, col)) {
      this.startEdit(row, col);
      // `autofocus` does nothing while the cell itself has focus, so move focus into the editor.
      afterNextRender(
        () => cell.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true }),
        { injector: this.injector },
      );
      return;
    }
    if (col.doorColumn || typeof col.onCellClicked === 'function') this.handleCellClick(row, col, ev);
    else this.handleCellDblClick(row, col);
  }

  protected cellKey(rowId: string, colId: string): string {
    return `${rowId}:${colId}`;
  }

  /**
   * The one cell Tab stops at; arrow keys reach the others. It is the cell last focused, or the
   * first row's first cell that is not the record link (that link is a tab stop already).
   */
  protected cellTabStop(): string | null {
    const rows = this.visibleTableRows();
    const last = this.focusedCell();
    if (last) {
      const row = rows.find((r) => this.toId(r.original) === last.rowId);
      if (row?.getVisibleCells().some((c) => c.column.id === last.colId)) return this.cellKey(last.rowId, last.colId);
    }
    const first = rows[0];
    const cell = first?.getVisibleCells().find((c) => {
      const col = this.getColDefById(c.column.id);
      return !!col && this.isColVisible(col) && !col.doorColumn;
    });
    return first && cell ? this.cellKey(this.toId(first.original), cell.column.id) : null;
  }

  protected recordLinkBase(): string | null {
    return this.recordLinksCtrl.recordLinkBase();
  }

  protected recordHref(base: string | null, id: string): string | null {
    return this.recordLinksCtrl.recordHref(base, id);
  }

  protected onDoorLinkClick(ev: MouseEvent) {
    return this.recordLinksCtrl.onDoorLinkClick(ev);
  }

  protected onOpenDetailClick(id: string, ev: MouseEvent) {
    return this.recordLinksCtrl.onOpenDetailClick(id, ev);
  }

  protected onCellMouseOver(row: GridRow) {
    this.lastRowHovered = this.toId(row) || undefined;
  }

  // Handle filter input changes
  protected onFilterInput(field: string, value: unknown) {
    const next = { ...this.filterValues() };
    if (value === undefined || value === null || String(value).trim() === '') delete next[field];
    else next[field] = value;
    this.filterValues.set(next);
    this.loadAfterTyping();
  }

  public onHeaderCheckbox(checked: boolean) {
    if (this.allSelected()) this.allSelected.set(false);
    this.tsTable?.toggleAllRowsSelected(checked);
  }

  public onHeaderDragOver(_h: Header<GridRow, unknown>, ev: DragEvent) {
    this.reorder?.onDragOver(ev);
  }

  // Column reordering (drag-and-drop)
  public onHeaderDragStart(h: Header<GridRow, unknown>, ev: DragEvent) {
    this.configureReorder();
    this.reorder?.onDragStart(h, ev);
  }

  private configureReorder(): void {
    this.reorder?.configure({
      suppressHeaderDrag: () => this.suppressHeaderDrag,
      requestPersist: () => this.store?.requestPersist(),
    });
  }

  protected canMoveColumn(h: Header<GridRow, unknown>, step: -1 | 1): boolean {
    const ids = this.leafHeaders().map((header) => header.column.id);
    return ids[ids.indexOf(h.column.id) + step] !== undefined;
  }

  /** The column menu's "Move left" and "Move right". The menu stays open, so the action can be repeated. */
  protected moveColumn(h: Header<GridRow, unknown>, step: -1 | 1, ev: Event): void {
    this.configureReorder();
    this.reorder.move(h.column.id, step, this.tsTable);
    // Moving the heading in the page takes the focus away, so give it back.
    const pressed = ev.currentTarget;
    if (!(pressed instanceof HTMLButtonElement)) return;
    afterNextRender(
      () => (pressed.disabled ? pressed.closest('[data-column-menu]')?.querySelector('button') : pressed)?.focus(),
      { injector: this.injector },
    );
  }

  public onHeaderDrop(h: Header<GridRow, unknown>, ev: DragEvent) {
    this.reorder?.onDrop(h, ev, this.tsTable);
  }

  public onHeaderFilterInput(field: string, value: unknown) {
    const v = String(value ?? '').trim();
    const next = { ...this.filterValues() };
    const op = this.filterInputTypeFor(field) === 'number' ? 'equals' : 'contains';
    if (!v || (op === 'equals' && !this.isUsableFilter(field, op, v))) delete next[field];
    else next[field] = { op, value: v };
    this.filterValues.set(next);
    this.loadAfterTyping();
    this.store?.requestPersist();
  }

  // header resize is handled via HeaderResizeDirective

  protected onPanelOpChange(field: string, op: string) {
    const next = { ...this.panelFilters() };
    const prev = next[field] || { op: this.filterOperatorsFor(field)[0]?.value ?? 'contains', value: '' };
    // Several values only go with "any of these"; the panel shows "Any" for them.
    next[field] = { op, value: Array.isArray(prev.value) ? '' : prev.value };
    this.panelFilters.set(next);
  }

  protected onPanelValueChange(field: string, value: unknown) {
    const next = { ...this.panelFilters() };
    const prev = next[field] || { op: this.filterOperatorsFor(field)[0]?.value ?? 'contains', value: '' };
    next[field] = { ...prev, value };
    this.panelFilters.set(next);
  }

  protected onRowCheckboxChange(row: Row<GridRow>, checked: boolean) {
    if (this.allSelected()) {
      const id = this.toId(row.original);
      if (!id) return;
      const canSelectFn = this.rowCanSelect();
      if (canSelectFn && !canSelectFn(row.original)) {
        return;
      }
      this.setHeldInAllSelected(id, checked);
      return;
    }
    if (typeof row?.toggleSelected === 'function') {
      const canSelectFn = this.rowCanSelect();
      if (canSelectFn && !canSelectFn(row.original)) {
        return;
      }
      row.toggleSelected(checked);
    }
  }

  // Virtualization helpers
  protected onScroll(event: Event) {
    if (!(event.target instanceof HTMLElement)) return;
    this.scrolledTo = { top: event.target.scrollTop, left: event.target.scrollLeft };
  }

  // Prevent drag-reorder when grabbing selection resizer
  public onSelectionResizeDragStart(ev: DragEvent) {
    try {
      ev.preventDefault();
    } catch {}
    ev.stopPropagation();
  }

  // Selection column resize
  public onSelectionResizeMouseDown(ev: MouseEvent) {
    ev.stopPropagation();
    const startW = this.selectionStickyWidth();
    this.rctrl?.beginSelectionResize(
      ev.clientX,
      startW,
      (w) => {
        this.selectionStickyWidth.set(w);
      },
      () => this.store?.requestPersist(),
    );
  }

  public onSelectionResizeTouchStart(ev: TouchEvent) {
    ev.stopPropagation();
    const x = ev.touches?.[0]?.clientX ?? 0;
    const startW = this.selectionStickyWidth();
    this.rctrl?.beginSelectionResizeTouch(
      x,
      startW,
      (w) => {
        this.selectionStickyWidth.set(w);
      },
      () => this.store?.requestPersist(),
    );
  }

  public onToggleFilterOption(field: string, option: string, checked: boolean) {
    const current = this.getFilterArray(field);
    let nextArr: string[] = current.slice();
    if (checked && !nextArr.includes(option)) nextArr.push(option);
    if (!checked) nextArr = nextArr.filter((o) => o !== option);
    const next = { ...this.filterValues() };
    if (nextArr.length === 0) delete next[field];
    else next[field] = { op: 'in', value: nextArr };
    this.filterValues.set(next);
    void this.loadPage(0);
    this.store?.requestPersist();
  }

  public openEdit(id: string) {
    return this.view(id);
  }

  public openEditOnDoubleClick(row: GridRow) {
    this.openEdit(this.toId(row));
  }

  // Filter panel actions
  protected panelFields(): string[] {
    return this.colDefsWithEdit.flatMap((c) => (c.field && this.offersFilter(c.field, 'columns') ? [c.field] : []));
  }

  protected panelLabelFor(field: string): string {
    const col = this.colDefsWithEdit.find((c) => c.field === field);
    return col?.headerName || field;
  }

  protected panelOptionsFor(field: string): string[] | null {
    const col = this.colDefsWithEdit.find((c) => c.field === field);
    if (!col) return null;
    return this.getFilterOptionsForCol(col);
  }

  public pinLeft(h: Header<GridRow, unknown>) {
    const pin = h?.column?.pin;
    if (typeof pin === 'function') pin.call(h.column, 'left');
    this.store?.requestPersist();
  }

  public pinRight(h: Header<GridRow, unknown>) {
    const pin = h?.column?.pin;
    if (typeof pin === 'function') pin.call(h.column, 'right');
    this.store?.requestPersist();
  }

  // Column pinning helpers
  public pinState(h: Header<GridRow, unknown> | Cell<GridRow, unknown>): 'left' | 'right' | false {
    if (this.staysOnPhone(h?.column?.id)) return 'left';
    const fn = h?.column?.getIsPinned;
    return typeof fn === 'function' ? fn.call(h.column) : false;
  }

  protected async prevPage() {
    if (!this.canPrev()) return;
    await this.loadPage(this.pageIndex() - 1);
  }

  /** Ask for the page on screen again, because records may have changed. Filters, sort and selection stay. */
  public async refresh(): Promise<void> {
    this.announceReload();
    await this.reloadRows();
  }

  private announceReload(): void {
    this.announcedMark = untracked(this.changeMark);
    if (!this._destroyed) this.reloading.emit();
  }

  private reloadIfChanged(): void {
    if (this._destroyed || this.editingCell()) return;
    const mark = this.changeMark();
    if (mark !== this.announcedMark) this.announceReload();
    if (mark !== this.loadedMark) void this.reloadRows();
  }

  /**
   * An answer that arrives while a cell is edited, or after a cell was saved, may hold the values from
   * before that edit. It is not shown; the rows are asked for again once no cell is being edited.
   */
  private async reloadRows(): Promise<void> {
    const saves = this.store.editCommitCount();
    let unused = false;
    await this.loadPage(this.fetchCtrl.pageToReload(), false, () => {
      unused = this.editingCell() !== null || this.store.editCommitCount() !== saves;
      return unused;
    });
    if (unused) {
      this.loadedMark = null;
      this.reloadIfChanged();
    } else {
      await this.fetchCtrl.dropMissingFromSelection();
    }
  }

  /**
   * Load the rows again after a bulk action. The action goes on when its page is removed; the list
   * that is open by then is another grid of the same service, so that one is told instead.
   */
  public async reloadAfterChange(): Promise<void> {
    if (this._destroyed) this.gridSvc.triggerRefresh();
    else await this.refresh();
  }

  /** True once the page this grid was on is gone for good, not merely kept off screen. */
  public isDestroyed(): boolean {
    return this._destroyed;
  }
  /**
   * The toolbar Refresh button: reload the page on screen and keep the icon spinning for at
   * least a second. A call made while one is still running is ignored, so nothing that changes
   * which rows match (search, tag, issue, list, column or advanced filter, or a filter input) may
   * call this — those call `loadPage(0)`, and FetchController's `loadSeq` discards the response
   * to any request that a newer one has replaced.
   */
  public async doRefresh() {
    if (this.isRefreshing()) return;
    this.isRefreshing.set(true);
    const start = Date.now();
    try {
      await this.refresh();
    } finally {
      const elapsed = Date.now() - start;
      const minSpin = 1000; // spin at least once (1 second minimum)
      if (elapsed < minSpin) {
        await new Promise((resolve) => setTimeout(resolve, minSpin - elapsed));
      }
      this.isRefreshing.set(false);
    }
  }

  protected resetAllWidths() {
    return this.widthCtrl.resetAllWidths();
  }

  // A pinned cell needs its own background, or the cells scrolling under it show through.
  public resetAllWidthsPublic() {
    this.resetAllWidths();
  }

  protected headerResizeConfig(h: Header<GridRow, unknown>) {
    return this.widthCtrl.headerResizeConfig(h);
  }

  protected onPageSizeChange(val: string | number) {
    const n = typeof val === 'number' ? val : parseInt(String(val), 10);
    const size = isNaN(n) || n <= 0 ? 25 : n;
    if (size === this.pageSize()) return;
    this.pageSize.set(size);
    // loadPage(0) is triggered by effect on pageSize
  }

  public resetColWidth(h: Header<GridRow, unknown>) {
    return this.widthCtrl.resetColWidth(h);
  }

  public rightOffsetPx(colId: string): number {
    return this.pctrl?.rightOffsetPx(colId) ?? 0;
  }

  protected selectAllMatching() {
    return this.bulkCtrl.selectAllMatching();
  }

  private computeHeaderMinWidths(table: HTMLTableElement): Record<string, number> {
    return this.widthCtrl.computeHeaderMinWidths(table);
  }

  private enforceWidthMinimums(mins: Record<string, number>) {
    return this.widthCtrl.enforceWidthMinimums(mins);
  }

  // Column visibility bulk actions
  protected showAllCols() {
    const v = { ...this.colVisibility() };
    for (const c of this.colDefsWithEdit) if (c.field) v[c.field] = true;
    this.colVisibility.set(v);
    if (this.tsTable) this.tsTable.setOptions((prev) => ({ ...prev, state: { ...prev.state, columnVisibility: v } }));
  }
  public showAllColsPublic() {
    this.showAllCols();
  }

  public showColumnById(id: string) {
    this.toggleCol(id, true);
    const col = this.tsTable?.getColumn?.(id);
    if (col?.toggleVisibility) col.toggleVisibility(true);
  }

  // Header menu actions
  public sortAsc(h: Header<GridRow, unknown>) {
    if (this.sortDirectionOf(h) !== 'asc') {
      const fn = h?.column?.toggleSorting;
      if (typeof fn === 'function') fn.call(h.column, false, false);
    }
  }

  public sortDesc(h: Header<GridRow, unknown>) {
    if (this.sortDirectionOf(h) !== 'desc') {
      const fn = h?.column?.toggleSorting;
      if (typeof fn === 'function') fn.call(h.column, true, false);
    }
  }

  public sortIndicatorForHeader(h: Header<GridRow, unknown>): PcIconNameType {
    const s = this.sortDirectionOf(h);
    if (s === 'asc') return 'chevron-up';
    if (s === 'desc') return 'chevron-down';
    return 'none';
  }

  protected startEdit(row: GridRow, col: ColDef) {
    if (!this.isCellEditable(row, col) || !col.field) return;
    const id = this.toId(row);
    if (!id) return;
    // Already being edited (a double-click inside the editor): keep the typed text.
    const open = this.editingCell();
    if (open?.id === id && open.field === col.field) return;
    this.editingCell.set({ id, field: col.field });
    const value = this.getEditingDisplayValue(row, col);
    this.editingValue.set(Array.isArray(value) ? [...value] : value);
  }

  public startIndex(): number {
    return 0;
  }

  // Row selection helpers (TanStack-driven)
  public tableAllPageSelected(): boolean {
    const rows = this.rows();
    if (!rows.length) return false;
    const canSelectFn = this.rowCanSelect();
    const ids = this.selectedIdSet();
    let selectableCount = 0;
    let selectedSelectableCount = 0;
    for (const r of rows) {
      const id = this.toId(r);
      if (!id) continue;
      if (canSelectFn && !canSelectFn(r)) {
        continue;
      }
      selectableCount++;
      if (ids.has(id)) {
        selectedSelectableCount++;
      }
    }
    return selectableCount > 0 && selectedSelectableCount === selectableCount;
  }

  public tableSomePageSelected(): boolean {
    if (this.tableAllPageSelected()) return false;
    const rows = this.rows();
    const canSelectFn = this.rowCanSelect();
    const ids = this.selectedIdSet();
    for (const r of rows) {
      const id = this.toId(r);
      if (!id) continue;
      if (canSelectFn && !canSelectFn(r)) {
        continue;
      }
      if (ids.has(id)) {
        return true;
      }
    }
    return false;
  }

  public toId(row: unknown): string {
    const id = isRecord(row) ? row['id'] : undefined;
    return id == null ? '' : String(id);
  }

  protected toggleArchiveMode() {
    this.archiveMode.set(!this.archiveMode());
    // Clear any prior selection context when switching datasets
    this.clearAllSelection();
    // Reload first page
    void this.loadPage(0);
  }
  public toggleArchiveModePublic() {
    this.toggleArchiveMode();
  }

  protected toggleCol(field: string, checked: boolean) {
    // Identity columns (noHide) can never be hidden.
    if (!checked && this.colDefsWithEdit.some((c) => c.field === field && c.noHide)) return;
    const v = { ...this.colVisibility() };
    v[field] = checked;
    this.colVisibility.set(v);
    if (this.tsTable) {
      this.tsTable.setOptions((prev) => ({
        ...prev,
        state: { ...prev.state, columnVisibility: v },
      }));
    }
    this.store?.requestPersist();
  }
  public toggleColPublic(field: string, checked: boolean) {
    this.toggleCol(field, checked);
  }

  protected toggleColumnMenu(colId: string) {
    this.openColumnMenu.update((open) => (open === colId ? null : colId));
  }

  /** Escape in a column menu: close it and go back to the button that opened it. */
  protected closeColumnMenu(ev: Event) {
    if (this.openColumnMenu() === null) return;
    ev.stopPropagation();
    if (ev.currentTarget instanceof HTMLElement) ev.currentTarget.querySelector('button')?.focus();
    this.openColumnMenu.set(null);
  }

  /** Tabbing out closes the menu. Focus going nowhere is a mouse click, handled by the next method. */
  protected onColumnMenuFocusOut(ev: FocusEvent) {
    const next = ev.relatedTarget;
    if (!(next instanceof Node) || !(ev.currentTarget instanceof HTMLElement)) return;
    if (!ev.currentTarget.contains(next)) this.openColumnMenu.set(null);
  }

  protected onDocumentPointerDown(ev: Event) {
    if (this.openColumnMenu() === null) return;
    if (ev.target instanceof Element && ev.target.closest('[data-column-menu]')) return;
    this.openColumnMenu.set(null);
  }

  public toggleHeaderSort(h: Header<GridRow, unknown>, ev?: MouseEvent) {
    const fn = h?.column?.toggleSorting;
    if (typeof fn === 'function') fn.call(h.column, undefined, !!ev?.shiftKey);
  }

  protected togglePageChecked(checked: boolean) {
    if (this.allSelected()) this.allSelected.set(false);
    const nextSet = this.selSvc.togglePageSelectionSet(this.selectedIdSet(), this.rows(), checked);
    this.selectedIdSet.set(nextSet);
  }

  /**
   * Adds or removes one row while "Select all matching" is on. The id list, the lookup set and
   * the count are three signals that must agree: the checkboxes read the set, bulk actions read
   * the list, and the banner reads the count. Unticking the last held row ends the mode.
   */
  private setHeldInAllSelected(id: string, held: boolean): void {
    const ids = this.allSelectedIds().filter((heldId) => heldId !== id);
    if (held) ids.push(id);
    if (ids.length === 0) {
      this.clearAllSelection();
      return;
    }
    this.allSelectedIds.set(ids);
    this.allSelectedIdSet.set(new Set(ids));
    this.allSelectedCount.set(ids.length);
  }

  protected toggleRowChecked(id: string, checked: boolean) {
    if (this.allSelected()) {
      this.setHeldInAllSelected(id, checked);
    } else {
      const set = new Set(this.selectedIdSet());
      if (checked) set.add(id);
      else set.delete(id);
      this.selectedIdSet.set(set);
    }
  }

  // topPadHeight not used without virtualizer

  // Pagination
  // totalPages is computed
  public unpin(h: Header<GridRow, unknown>) {
    const pin = h?.column?.pin;
    if (typeof pin === 'function') pin.call(h.column, false);
    this.store?.requestPersist();
  }

  // visibleCount not used without virtualizer

  protected visibleTableRows(): Row<GridRow>[] {
    // The table object is not a signal, so reading it does not redraw the grid. Reading the rows does.
    this.rows();
    return this.tsTable?.getRowModel().rows ?? [];
  }

  // Build TanStack rowSelection snapshot for current data from our global selected set
  private buildRowSelectionForCurrentData(): Record<string, boolean> {
    const ids = this.selectedIdSet();
    const map: Record<string, boolean> = {};
    for (const r of this.rows()) {
      const id = this.toId(r);
      if (id && ids.has(id)) map[id] = true;
    }
    return map;
  }

  private coerceEditingValue(col: ColDef, raw: unknown): unknown {
    const editorCfg = this.selectEditorOptions(col);
    let val = raw;
    if (editorCfg && !editorCfg.multiple && Array.isArray(raw)) {
      val = raw[0];
    }
    const t = this.inputTypeFor(col);
    if (t === 'number') {
      const n = typeof val === 'number' ? val : parseFloat(String(val ?? '').trim());
      return isNaN(n) ? null : n;
    }
    if (t === 'date') {
      const v = String(val ?? '').trim();
      // normalize to YYYY-MM-DD if possible
      return v.length > 10 ? v.slice(0, 10) : v;
    }
    if (t === 'color') {
      const v = String(val ?? '').trim();
      const pattern = /^#([0-9a-fA-F]{6})$/;
      return pattern.test(v) ? v.toLowerCase() : null;
    }
    return val;
  }

  private resolveEditorParams(col: ColDef): Record<string, unknown> | null {
    const cep: unknown = col?.cellEditorParams;
    if (!cep) return null;
    try {
      const resolved: unknown = typeof cep === 'function' ? cep() : cep;
      return isRecord(resolved) ? resolved : null;
    } catch {
      return null;
    }
  }

  // selection resize handled by ResizingController

  public async loadPage(index: number, append = false, isUnusable?: () => boolean) {
    if (!this.fetchCtrl) return;
    this.loadedMark = untracked(this.changeMark);
    // This request already carries a typed filter that was still waiting, so the waiting load is
    // dropped. A page number chosen before that filter applied belongs to the earlier result.
    if (this.cancelTypedFilterLoad()) await this.fetchCtrl.loadPage(0, false, isUnusable);
    else await this.fetchCtrl.loadPage(index, append, isUnusable);
  }

  private typedFilterTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Load the first page once typing in a column filter pauses. The filter itself is stored at once
   * and read when the request is built, so the request always holds the latest text.
   */
  private loadAfterTyping(): void {
    this.cancelTypedFilterLoad();
    this.typedFilterTimer = setTimeout(() => void this.loadPage(0), SEARCH_TYPING_PAUSE_MS);
  }

  /** Returns whether a load was waiting. */
  private cancelTypedFilterLoad(): boolean {
    if (this.typedFilterTimer === null) return false;
    clearTimeout(this.typedFilterTimer);
    this.typedFilterTimer = null;
    return true;
  }

  // Persistence handled by GridStoreService

  // header resize handled by ResizingController

  // onCellValueChanged handled by EditingController

  // saveState removed (consolidated into GridStoreService)

  // shouldBlockEdit handled by EditingController

  private syncSignalsFromTable() {
    const st = this.tsTable?.getState();
    if (st?.columnVisibility) this.colVisibility.set(st.columnVisibility);
    // Notify pin-state change so controller effect recomputes offsets
    this.pctrl?.notifyPinStateChanged();
    this.store?.requestPersist();
  }

  public triggerCellFlash(rowId: string, field: string): void {
    const key = `${rowId}:${field}`;
    this.flashedCells.update((s) => {
      const n = new Set(s);
      n.add(key);
      return n;
    });
    setTimeout(() => {
      this.flashedCells.update((s) => {
        const n = new Set(s);
        n.delete(key);
        return n;
      });
    }, 1300);
  }

  public updateEditedRowInCaches(
    id: string,
    field: string | undefined,
    value: unknown,
    prevValue?: unknown,
    tagType?: 'tag' | 'issue',
  ) {
    if (!field) return;
    if (this.store) {
      const targetRow = this.rows().find((r) => String(this.toId(r)) === id);
      const prev = prevValue !== undefined ? prevValue : targetRow ? targetRow[field] : undefined;
      this.store.recordSnapshotBeforeCommit(id, field, prev, value, tagType);
    }
    // Update visible rows array
    this.rows.update((curr) => curr.map((r) => (this.toId(r) === id ? { ...r, [field]: value } : r)));
    // Trigger green flash on the updated cell
    this.triggerCellFlash(id, field);
  }

  // pin offsets handled by PinningController

  // Update table data with current visible window
  public updateTableWindow(start: number, end: number) {
    this.tableSvc.updateTableWindow(this.tsTable, this.rows(), start, end, this.buildRowSelectionForCurrentData());
  }

  private view(id?: string) {
    const targetId = id || this.lastRowHovered;
    if (!targetId || this.disableView()) return;

    const vr = this.viewRoute();
    if (vr) {
      this.captureRecordNavContext(vr);
      if (vr.startsWith('/')) {
        void this.router.navigate([vr, targetId]);
      } else {
        void this.router.navigate([vr, targetId], { relativeTo: this.route });
      }
    } else {
      this.captureRecordNavContext(this.currentListPath());
      void this.navSvc.viewIfAllowed({
        id: targetId,
        lastRowHovered: this.lastRowHovered,
        disableView: this.disableView(),
        navigate: (path) => this.navSvc.navigateIfValid(this.router, this.route, path),
      });
    }
  }

  private currentListPath(): string {
    return this.recordLinksCtrl.currentListPath();
  }

  private captureRecordNavContext(entityKey: string): void {
    return this.recordLinksCtrl.captureRecordNavContext(entityKey);
  }
}

export type RowOf<K extends keyof Models> = Models[K];

/**
 * What a page's own delete flow did: `false` hands over to the grid's standard flow, `'cancelled'`
 * means nothing was sent and the selection stays, anything else means records may be gone.
 */
export type DeleteOverrideResult = boolean | void | 'cancelled';
