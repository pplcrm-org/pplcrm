import { Injectable, computed, effect, signal, untracked, linkedSignal } from '@angular/core';
import type { Signal } from '@angular/core';
import { MAX_PAGE_SIZE } from '../../../../../../../../libs/common/src';
import type { SortingState, Table } from '@tanstack/table-core';
import type { GridHost, GridRow, GridSnapshot } from '../types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Reads and puts back the filters that are saved beside the column filters. */
export interface MoreFilters {
  read: () => Record<string, unknown> | undefined;
  restore: (saved: unknown) => void;
}

@Injectable()
export class GridStoreService {
  public grid?: GridHost;
  readonly rows = signal<GridRow[]>([]);
  /**
   * The grid's sort, and the only place it is held. Header clicks, the column menu, the saved
   * state and undo all write it; requests, the header arrows and the saved state all read it. The
   * table is given a copy (the effect below) because it works out what the next click on a header
   * does. Never take the sort from the table's state: a second owner is how a restored sort came
   * to override every later click.
   */
  readonly sorting = signal<SortingState>([]);
  readonly colVisibility = signal<Record<string, boolean>>({});
  readonly colWidths = signal<Record<string, number>>({});
  readonly filterValues = signal<Record<string, unknown>>({});
  readonly panelFilters = signal<Record<string, { op: string; value: unknown }>>({});
  /**
   * Every input that decides WHICH rows match (search text, tag, issue, list, column and advanced
   * filters, archive mode) as one string; sort and paging are not part of it. The grid registers
   * it in its constructor (`FetchController.matchScope()`). Null when the store is built alone.
   */
  private readonly _matchScope = signal<Signal<string> | null>(null);
  /**
   * What every selection signal below belongs to. Each one is emptied when this changes, so a
   * bulk action cannot act on rows that were ticked, or fetched by "select all matching", under
   * an earlier search or filter and are no longer on screen. The scope is compared as text, so a
   * sort, a page turn, a page-size change or a reload leaves the selection alone. `filterValues`
   * is also read directly, as it was before the scope existed: every write to the column filters
   * empties the selection, the undo manager's restore included.
   */
  private readonly selectionScope = (): string => {
    this.filterValues();
    return this._matchScope()?.() ?? '';
  };
  readonly selectedIdSet = linkedSignal<string, Set<string>>({
    source: this.selectionScope,
    computation: () => new Set<string>(),
  });
  readonly allSelected = linkedSignal<string, boolean>({
    source: this.selectionScope,
    computation: () => false,
  });
  readonly allSelectedIdSet = linkedSignal<string, Set<string>>({
    source: this.selectionScope,
    computation: () => new Set<string>(),
  });
  readonly allSelectedIds = linkedSignal<string, string[]>({
    source: this.selectionScope,
    computation: () => [],
  });
  readonly allSelectedCount = linkedSignal<string, number>({
    source: this.selectionScope,
    computation: () => 0,
  });
  /** True matched total behind a "select all matching" answer (may exceed the ids held). */
  readonly allSelectedMatched = linkedSignal<string, number>({
    source: this.selectionScope,
    computation: () => 0,
  });
  /** True when the held ids are only the first server-capped window of the matching set. */
  readonly allSelectedCapped = linkedSignal<string, boolean>({
    source: this.selectionScope,
    computation: () => false,
  });
  readonly selectionStickyWidth = signal<number>(48);
  readonly pageIndex = signal<number>(0);
  readonly pageSize = signal<number>(25);

  readonly displayedCount = computed(() => this.rows().length);

  readonly editCommitCount = signal<number>(0);
  private _lastSnapshot: GridSnapshot | null = null;

  public recordSnapshotBeforeCommit(
    id: string,
    field: string,
    prevValue: unknown,
    newValue: unknown,
    tagType?: 'tag' | 'issue',
  ) {
    let rowsCopy: GridRow[];
    try {
      rowsCopy = JSON.parse(JSON.stringify(this.rows() || [])) as GridRow[];
    } catch {
      rowsCopy = (this.rows() || []).map((r) => {
        const copy: GridRow = { ...r };
        if (Array.isArray(r['tags'])) copy['tags'] = [...(r['tags'] as unknown[])];
        if (Array.isArray(r['issues'])) copy['issues'] = [...(r['issues'] as unknown[])];
        return copy;
      });
    }

    const getRowId = this._getRowId || ((r: GridRow) => String(r?.['id'] || ''));
    rowsCopy = rowsCopy.map((r) => {
      if (getRowId(r) === id) {
        return { ...r, [field]: prevValue };
      }
      return r;
    });

    this._lastSnapshot = {
      rows: rowsCopy,
      selectedIdSet: new Set(this.selectedIdSet()),
      filterValues: { ...this.filterValues() },
      sorting: [...this.sorting()],
      pageIndex: this.pageIndex(),
      pageSize: this.pageSize(),
      editMeta: {
        id,
        field,
        prevValue,
        newValue,
        tagType,
      },
    };
    this.editCommitCount.update((c) => c + 1);
  }

  private _persistKey = signal<string>('');
  private _persistTick = signal<number>(0);
  private _table: Table<GridRow> | null = null;
  private _getRowId: ((row: GridRow) => string) | null = null;
  private _filterCheck: ((field: string, filter: unknown) => boolean) | null = null;
  private _moreFilters: MoreFilters | null = null;

  constructor() {
    effect(() => {
      const count = this.editCommitCount();
      if (count === 0) return;

      untracked(() => {
        if (this._lastSnapshot && this.grid?.undoMgr) {
          this.grid.undoMgr.pushUndo(this._lastSnapshot);
          this._lastSnapshot = null;
        }
      });
    });

    effect(() => {
      const key = this._persistKey();
      const sorting = this.sorting();
      this.colVisibility();
      this.filterValues();
      this.selectionStickyWidth();
      this.colWidths();
      this.pageSize();
      this._persistTick();
      if (!key) return;
      try {
        const state = this._table?.getState();
        const st = {
          columnVisibility: state?.columnVisibility,
          columnPinning: state?.columnPinning,
          columnSizing: state?.columnSizing,
          columnOrder: state?.columnOrder,
        };
        const data = {
          sorting,
          visibility: st.columnVisibility || this.colVisibility(),
          pinning: st.columnPinning || { left: [], right: [] },
          sizing: st.columnSizing || this.colWidths(),
          order: st.columnOrder || [],
          filters: this.filterValues() || {},
          moreFilters: this._moreFilters?.read(),
          selectionWidth: this.selectionStickyWidth(),
          pageSize: this.pageSize(),
        };
        localStorage.setItem(key, JSON.stringify(data));
      } catch {}
    });

    // Attempt to load persisted state whenever key changes
    effect(() => {
      const key = this._persistKey();
      if (!key) return;
      this._loadFromStorage(key);
    });

    effect(() => {
      const v = this.colVisibility();
      if (this._table) {
        try {
          this._table.setOptions((prev) => ({ ...prev, state: { ...prev.state, columnVisibility: v } }));
        } catch {}
      }
    });

    // Sync sorting state
    effect(() => {
      const s = this.sorting();
      if (this._table) {
        try {
          this._table.setOptions((prev) => ({
            ...prev,
            state: { ...prev.state, sorting: s },
          }));
        } catch {}
      }
    });

    // Sync column sizing
    effect(() => {
      const sizing = this.colWidths();
      if (this._table) {
        try {
          this._table.setOptions((prev) => ({ ...prev, state: { ...prev.state, columnSizing: sizing } }));
        } catch {}
      }
    });

    // Sync data
    effect(() => {
      const r = this.rows();
      if (this._table) {
        try {
          this._table.setOptions((prev) => ({ ...prev, data: r }));
        } catch {}
      }
    });

    // Sync row selection map for current rows
    effect(() => {
      const rows = this.rows();
      const ids = this.selectedIdSet();
      if (!this._table || !this._getRowId) return;
      try {
        const map: Record<string, boolean> = {};
        for (const r of rows) {
          const id = this._getRowId(r);
          if (id && ids.has(id)) map[id] = true;
        }
        this._table.setOptions((prev) => ({ ...prev, state: { ...prev.state, rowSelection: map } }));
      } catch {}
    });
  }

  /** Register the which-rows-match scope the selection belongs to (see `selectionScope`). */
  setMatchScope(scope: Signal<string>) {
    this._matchScope.set(scope);
  }

  /**
   * Register which saved column filters may be restored. Any other is dropped on load, so a filter
   * on a column the page no longer offers, or no longer understands, cannot stay active unseen.
   */
  setFilterCheck(check: (field: string, filter: unknown) => boolean) {
    this._filterCheck = check;
  }

  /** Register the tag, issue, list and rule filters, which the grid holds and this store saves. */
  setMoreFilters(filters: MoreFilters) {
    this._moreFilters = filters;
  }

  /** The column filters that may be restored: on a column of this grid, and passing its own check. */
  usableFilters(filters: Record<string, unknown>): Record<string, unknown> {
    const known = this._knownColumnIds();
    return Object.fromEntries(
      Object.entries(filters).filter(
        ([id, filter]) => (known == null || known.has(id)) && (this._filterCheck?.(id, filter) ?? true),
      ),
    );
  }

  setPersistKey(key: string) {
    this._persistKey.set(key || '');
  }

  attachTable(table: Table<GridRow> | undefined) {
    this._table = table ?? null;
  }

  setGetRowId(fn: (row: GridRow) => string) {
    this._getRowId = fn;
  }

  requestPersist() {
    this._persistTick.update((v) => (v + 1) | 0);
  }

  loadState() {
    const key = this._persistKey();
    if (!key) return;
    const moreFilters = this._loadFromStorage(key);
    this._moreFilters?.restore(moreFilters);
  }

  /**
   * Column ids the attached table actually has. Null when no table is attached yet — the grid
   * attaches the table before setting the persist key (datagrid.ts ngOnInit), so restores normally
   * have it; a null just skips validation rather than dropping everything.
   */
  private _knownColumnIds(): Set<string> | null {
    const cols = this._table?.getAllLeafColumns();
    if (!cols || cols.length === 0) return null;
    return new Set(cols.map((c) => c.id));
  }

  /** @returns the saved filters that the grid holds itself, for `loadState` to give back to it. */
  private _loadFromStorage(key: string): unknown {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return undefined;
      type Persisted = {
        sorting?: unknown[];
        visibility?: Record<string, boolean>;
        filters?: Record<string, unknown>;
        moreFilters?: unknown;
        selectionWidth?: number;
        sizing?: Record<string, number>;
        pinning?: { left: string[]; right: string[] };
        order?: string[];
        pageSize?: number;
      };
      const parsed: unknown = JSON.parse(raw || '{}');
      const data: Persisted = isRecord(parsed) ? parsed : {};

      // Saved state can name columns this grid no longer registers (a saved sort on the removed
      // `ward` column, for example). Restoring such an entry verbatim would send an unknown colId
      // to the backend, whose query then fails and the grid never loads — so anything naming an
      // unknown column is dropped here, not carried along.
      const known = this._knownColumnIds();
      const keepId = (id: unknown): boolean => typeof id === 'string' && (known == null || known.has(id));
      const dropUnknownKeys = <V>(obj: Record<string, V> | undefined): Record<string, V> | undefined => {
        if (!obj) return obj;
        return Object.fromEntries(Object.entries(obj).filter(([id]) => keepId(id)));
      };
      // A column that no longer sorts keeps its other saved settings, but not its saved sort.
      const unsortable = new Set(
        this._table
          ?.getAllLeafColumns()
          .filter((column) => column.columnDef?.enableSorting === false)
          .map((column) => column.id),
      );
      const sorting = Array.isArray(data.sorting)
        ? data.sorting.flatMap((entry) => {
            if (!isRecord(entry)) return [];
            const id = entry['id'];
            return typeof id === 'string' && keepId(id) && !unsortable.has(id)
              ? [{ id, desc: entry['desc'] === true }]
              : [];
          })
        : undefined;
      const visibility = dropUnknownKeys(data.visibility);
      const filters = data.filters && this.usableFilters(data.filters);
      const order = Array.isArray(data.order) ? data.order.filter((id) => keepId(id)) : undefined;

      if (sorting) this.sorting.set(sorting);
      const pinning = data.pinning && {
        left: (data.pinning.left ?? []).filter(keepId),
        right: (data.pinning.right ?? []).filter(keepId),
      };
      const sizing = dropUnknownKeys(data.sizing);
      // Saved choices over the grid's defaults, so a column added since the save keeps its default.
      const mergedVisibility = visibility && { ...untracked(() => this.colVisibility()), ...visibility };
      if (mergedVisibility) this.colVisibility.set(mergedVisibility);
      if (filters) this.filterValues.set(filters);
      if (typeof data.selectionWidth === 'number') this.selectionStickyWidth.set(data.selectionWidth);
      // Clamp the restored page size: a persisted value above the server's page cap made every
      // fetch fail input validation, so the grid showed "Could not load the data" until the
      // user cleared localStorage by hand.
      if (typeof data.pageSize === 'number' && data.pageSize > 0) {
        this.pageSize.set(Math.min(Math.floor(data.pageSize), MAX_PAGE_SIZE));
      }
      if (sizing) this.colWidths.set(sizing);
      // Applied now, not in a microtask: the persist effect runs before any microtask and saves what
      // the table holds, so a later restore would first be overwritten with the defaults.
      this._table?.setOptions((prev) => ({
        ...prev,
        state: {
          ...prev.state,
          columnVisibility: mergedVisibility || prev.state?.columnVisibility,
          columnPinning: pinning || prev.state?.columnPinning,
          columnSizing: sizing || prev.state?.columnSizing,
          columnOrder: order || prev.state?.columnOrder,
        },
      }));
      return data.moreFilters;
    } catch {
      return undefined;
    }
  }
}
