import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import type { QueryBuilderGroupNode } from '@common';
import { ConfirmDialogService } from '@frontend/services/shared-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataGrid } from './datagrid';
import type { GridFilterChip } from './datagrid';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { SEARCH_TYPING_PAUSE_MS } from '../../../services/api/search-service';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import { TagOptionsService } from './services/tag-options.service';
import type { ColumnDef } from './grid-defaults';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

type Page = { rows: Record<string, unknown>[]; count: number };
type MatchingIds = { ids: string[]; count: number; capped: boolean };

/** The parts of one request these tests read. */
type RequestOptions = {
  tags?: string[];
  issues?: string[];
  searchStr?: string;
  listId?: string;
  startRow?: number;
  endRow?: number;
  sortModel?: Array<{ colId: string; sort: string }>;
};

/** The grid's non-public members these tests call or read. */
type GridInternals = {
  tsTable: { setSorting: (sorting: Array<{ id: string; desc: boolean }>) => void } | undefined;
  pageIndex: () => number;
  allSelected: () => boolean;
  allSelectedIds: () => string[];
  selectedIdSet: () => Set<string>;
  panelFilters: { set: (v: Record<string, { op: string; value: unknown }>) => void };
  searchSvc: { doSearchImmediate: (value: string) => void };
  alertSvc: { showInfo: (m: string) => void };
  editingCtrl: { commitSingleCell: (row: Record<string, unknown>, col: ColumnDef, value: unknown) => Promise<boolean> };
  confirmDelete: () => Promise<boolean | void>;
  removeFilterChip: (chip: GridFilterChip) => void;
  clearAllFilters: () => void;
  applyPanelFilters: () => void;
  onFilterInput: (field: string, value: unknown) => void;
  onPageSizeChange: (value: number) => void;
  nextPage: () => Promise<void>;
  prevPage: () => Promise<void>;
  firstPage: () => Promise<void>;
  lastPage: () => Promise<void>;
};

class MockGridSvc {
  refreshCount = signal(0);
  getAll = vi.fn();
  getAllArchived = vi.fn();
  getMatchingIds = vi.fn();
  abort = vi.fn();
  update = vi.fn().mockResolvedValue(undefined);
  deleteMany = vi.fn().mockResolvedValue(true);
  attachTagToMany = vi.fn().mockResolvedValue(undefined);
}

/** The fake server reports this many matching rows for every query: four pages of 25. */
const TOTAL = 100;
/** It returns only this many rows per page, which is enough to tick and keeps the DOM small. */
const ROWS_SENT_PER_PAGE = 2;

/** Two rows whose ids name the first row of the page they belong to. */
function pageOf(o: RequestOptions): Page {
  const start = o.startRow ?? 0;
  return {
    rows: Array.from({ length: ROWS_SENT_PER_PAGE }, (_, i) => ({ id: `row-${start + i}`, name: `Name ${start + i}` })),
    count: TOTAL,
  };
}

/** The ids-only answer to "select all matching": 100 ids whose prefix names the search they answer. */
function matchingIdsFor(o: RequestOptions): MatchingIds {
  const prefix = o.searchStr ? `search:${o.searchStr}` : 'all';
  return { ids: Array.from({ length: TOTAL }, (_, i) => `${prefix}-${i}`), count: TOTAL, capped: false };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const nameRule: QueryBuilderGroupNode = {
  kind: 'group',
  id: 'root',
  conjunction: 'AND',
  rules: [{ kind: 'rule', id: 'r1', field: 'name', op: 'contains', value: 'ali' }],
};

const narrowTypes = [
  { label: 'All', value: null, tags: [] },
  { label: 'Donors', value: 'donors', tags: ['donor'] },
];

// UXC-13 (REVIEW8.md / REVIEW10.md). A selection is either ids ticked by hand (`selectedIdSet`) or
// the id list that "Select all N rows" fetched once (`allSelected` + `allSelectedIds`). Both were
// emptied only when a COLUMN filter changed. After a search, tag, issue, list, advanced-filter or
// archive change the grid showed the new rows while the bar still said "100 selected", and Delete
// or Add tag acted on the 100 earlier rows. Both kinds of selection are now emptied whenever an
// input that decides which rows match changes, and are kept on sort, paging and reloads.
describe('DataGrid selection when the search or a filter changes', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let component: DataGrid<'persons', unknown>;
  let svc: MockGridSvc;

  const colDefs: ColumnDef[] = [{ field: 'name', headerName: 'Name' }];

  beforeEach(async () => {
    // The grid restores column filters, sort and page size from localStorage on init.
    localStorage.clear();

    svc = new MockGridSvc();
    svc.getAll.mockImplementation((o: RequestOptions) => Promise.resolve(pageOf(o)));
    // The archived view has no ids-only endpoint: "select all matching" asks getAllArchived for
    // full rows with no page window, so that request is answered with all 100 rows.
    svc.getAllArchived.mockImplementation((o: RequestOptions) =>
      Promise.resolve(
        o.endRow === undefined ? { rows: matchingIdsFor(o).ids.map((id) => ({ id })), count: TOTAL } : pageOf(o),
      ),
    );
    svc.getMatchingIds.mockImplementation((o: RequestOptions) => Promise.resolve(matchingIdsFor(o)));

    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        { provide: AbstractAPIService, useValue: svc },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        // The delete confirmation is answered "yes" so that only the selection decides what is sent.
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        {
          provide: TagOptionsService,
          useValue: {
            getTagNames: vi.fn((type: string) =>
              Promise.resolve(type === 'issue' ? ['housing', 'transit'] : ['donor', 'volunteer']),
            ),
            invalidate: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('colDefs', colDefs);
    fixture.componentRef.setInput('disableDelete', false);

    // Same init flush as datagrid.refresh.spec.ts (real timers), then fake timers so the Refresh
    // button's one-second minimum spinner never depends on real time.
    fixture.detectChanges();
    await fixture.whenStable();
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);
  const pastSpinner = () => vi.advanceTimersByTimeAsync(1500);
  const internals = () => component as unknown as GridInternals;
  const host = () => fixture.nativeElement as HTMLElement;
  const textOf = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const requestCount = () => svc.getAll.mock.calls.length + svc.getAllArchived.mock.calls.length;
  const lastOptions = () => svc.getAll.mock.calls.at(-1)?.[0] as RequestOptions;
  const rowIds = () => component.rows().map((r) => r['id']);

  /** Run the grid's effects, then let every request that is not held by a deferred promise finish. */
  const settle = async () => {
    for (let i = 0; i < 2; i++) {
      fixture.detectChanges();
      await flush();
    }
    fixture.detectChanges();
  };

  /** The number the bulk action bar states ("100 selected"), or null when the bar is not shown. */
  const bulkBarCount = (): number | null => {
    fixture.detectChanges();
    for (const el of Array.from(host().querySelectorAll('span.tabular-nums'))) {
      const count = /^([\d,]+) selected$/.exec(textOf(el))?.[1];
      if (count !== undefined) return Number(count.replace(/,/g, ''));
    }
    return null;
  };

  /** The selection banners above the rows ("All 100 rows are selected." and the like). */
  const banners = () => {
    fixture.detectChanges();
    return Array.from(host().querySelectorAll('pc-notice')).map(textOf).join(' | ');
  };

  const tickedRowBoxes = () => {
    fixture.detectChanges();
    return Array.from(host().querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]')).filter(
      (box) => box.checked,
    ).length;
  };

  /** What the user does: tick the header checkbox, then click "Select all 100 rows" in the banner. */
  const selectAllMatching = async () => {
    host().querySelector<HTMLInputElement>('thead input[type="checkbox"]')?.click();
    await settle();
    const link = Array.from(host().querySelectorAll('button')).find((a) => textOf(a).startsWith('Select all'));
    expect(link, 'the "Select all 100 rows" link').toBeDefined();
    link?.click();
    await settle();

    expect(internals().allSelected()).toBe(true);
    expect(internals().allSelectedIds()).toHaveLength(TOTAL);
    expect(bulkBarCount()).toBe(TOTAL);
    expect(banners()).toContain(`All ${TOTAL} rows are selected.`);
  };

  /** What the user does: tick the checkbox of the first row on screen. Returns that row's id. */
  const tickFirstRow = async (): Promise<string> => {
    const id = String(component.rows()[0]?.['id'] ?? '');
    host().querySelector<HTMLInputElement>('tbody input[type="checkbox"]')?.click();
    await settle();

    expect(Array.from(internals().selectedIdSet())).toEqual([id]);
    expect(bulkBarCount()).toBe(1);
    return id;
  };

  const expectNoSelection = () => {
    expect(internals().allSelected()).toBe(false);
    expect(internals().allSelectedIds()).toEqual([]);
    expect(internals().selectedIdSet().size).toBe(0);
    expect(component.getSelectedRows()).toEqual([]);
    expect(component.getCountRowSelected()).toBe(0);
    expect(component.hasSelectionState()).toBe(false);
    // What the user sees: no bulk action bar, no "… selected" banner, no ticked row.
    expect(bulkBarCount()).toBeNull();
    expect(banners()).not.toContain('selected');
    expect(tickedRowBoxes()).toBe(0);
  };

  /** Run the two bulk actions that send ids to the server and check that neither sent any. */
  const expectBulkActionsSendNothing = async () => {
    component.bulkTagValue.set('vip');
    await component.applyBulkTag();
    await internals().confirmDelete();
    await settle();

    expect(svc.attachTagToMany).not.toHaveBeenCalled();
    expect(svc.deleteMany).not.toHaveBeenCalled();
  };

  type FilterChange = {
    name: string;
    /** State that must exist before the selection is made, e.g. the filter that `change` removes. */
    before?: () => void;
    change: () => void;
  };

  const setInput = (name: string, value: unknown) => fixture.componentRef.setInput(name, value);
  const chip = (kind: GridFilterChip['kind'], key: string): GridFilterChip => ({ kind, key, label: '' });
  const applyNameRule = () => {
    component.advFilterRoot.set(nameRule);
    component.applyAdvancedFilter();
  };

  // Every way the set of matching rows can change. The first block is the fifteen paths listed in
  // datagrid.refresh.spec.ts (with a real change behind each); the rest are their opposites, the
  // filter-chip removals, the remaining column-filter entry points, the view switch and the
  // archive toggle.
  const filterChanges: FilterChange[] = [
    { name: 'search text typed', change: () => component.searchTerm.set('ali') },
    { name: 'tag ticked', change: () => component.toggleTagFilter('donor', true) },
    { name: 'all visible tags selected', change: () => component.selectAllTags() },
    {
      name: 'tag filter cleared',
      before: () => component.toggleTagFilter('donor', true),
      change: () => component.clearTagsFilter(),
    },
    { name: 'issue ticked', change: () => component.toggleIssueFilter('housing', true) },
    {
      name: 'issue filter cleared',
      before: () => component.toggleIssueFilter('housing', true),
      change: () => component.clearIssuesFilter(),
    },
    { name: 'list chosen', change: () => component.selectListFilter('list-1') },
    { name: 'column header filter typed', change: () => component.onHeaderFilterInput('name', 'ali') },
    {
      name: 'Add-filter pill applied',
      change: () => {
        component.addFilterField.set('name');
        component.addFilterValue.set('ali');
        component.applyAddFilter();
      },
    },
    { name: 'advanced filter applied', change: applyNameRule },
    {
      name: 'host page changes its rules, then calls triggerFilterChanged() (the list form)',
      change: () => {
        setInput('externalAdvancedFilterModel', nameRule);
        component.triggerFilterChanged();
      },
    },
    { name: 'limitToTags input changed', change: () => setInput('limitToTags', ['donor']) },
    { name: 'limitToIssues input changed', change: () => setInput('limitToIssues', ['housing']) },
    { name: 'listId input changed', change: () => setInput('listId', 'list-9') },
    {
      name: 'externalAdvancedFilterModel input changed',
      change: () => setInput('externalAdvancedFilterModel', nameRule),
    },

    {
      name: 'search chip removed',
      before: () => internals().searchSvc.doSearchImmediate('ali'),
      change: () => internals().removeFilterChip(chip('search', 'search')),
    },
    {
      name: 'tag unticked',
      before: () => component.toggleTagFilter('donor', true),
      change: () => component.toggleTagFilter('donor', false),
    },
    {
      name: 'visible tags cleared',
      before: () => component.selectAllTags(),
      change: () => component.clearAllTagsVisible(),
    },
    {
      name: 'tag chip removed',
      before: () => component.toggleTagFilter('donor', true),
      change: () => internals().removeFilterChip(chip('tag', 'tags')),
    },
    {
      name: 'issue unticked',
      before: () => component.toggleIssueFilter('housing', true),
      change: () => component.toggleIssueFilter('housing', false),
    },
    { name: 'all visible issues selected', change: () => component.selectAllIssues() },
    {
      name: 'visible issues cleared',
      before: () => component.selectAllIssues(),
      change: () => component.clearAllIssuesVisible(),
    },
    {
      name: 'issue chip removed',
      before: () => component.toggleIssueFilter('housing', true),
      change: () => internals().removeFilterChip(chip('issue', 'issues')),
    },
    {
      name: 'list filter cleared',
      before: () => component.selectListFilter('list-1'),
      change: () => component.clearListFilter(),
    },
    {
      name: 'column header filter cleared',
      before: () => component.onHeaderFilterInput('name', 'ali'),
      change: () => component.clearHeaderFilter('name'),
    },
    { name: 'inline filter row typed', change: () => internals().onFilterInput('name', 'ali') },
    { name: 'column filter option ticked', change: () => component.onToggleFilterOption('name', 'Ali', true) },
    {
      name: 'filter panel applied',
      change: () => {
        internals().panelFilters.set({ name: { op: 'contains', value: 'ali' } });
        internals().applyPanelFilters();
      },
    },
    { name: 'advanced filter cleared', before: applyNameRule, change: () => component.clearAdvancedFilter() },
    {
      name: '"Clear all" with a tag filter active',
      before: () => component.toggleTagFilter('donor', true),
      change: () => internals().clearAllFilters(),
    },
    {
      name: 'view (narrow type) switched',
      before: () => setInput('narrowTypeOptions', narrowTypes),
      change: () => component.selectNarrowType('donors'),
    },
    { name: 'archive view switched on', change: () => component.toggleArchiveModePublic() },
    {
      name: 'archive view switched off',
      before: () => component.toggleArchiveModePublic(),
      change: () => component.toggleArchiveModePublic(),
    },
  ];

  describe('an "all matching" selection is emptied', () => {
    it.each(filterChanges)(
      '$name: the selection, the bar and the banner are gone, and no ids are sent',
      async ({ before, change }) => {
        before?.();
        await settle();
        await selectAllMatching();
        const requestsBefore = requestCount();

        change();
        await settle();
        await vi.advanceTimersByTimeAsync(SEARCH_TYPING_PAUSE_MS); // a typed filter waits this long
        await settle();

        expect(requestCount()).toBeGreaterThan(requestsBefore); // the change did reload the rows
        expectNoSelection();
        await expectBulkActionsSendNothing();
      },
    );
  });

  describe('rows ticked by hand are unticked', () => {
    it.each(filterChanges)(
      '$name: the ticked row is no longer selected, and no ids are sent',
      async ({ before, change }) => {
        before?.();
        await settle();
        await tickFirstRow();

        change();
        await settle();

        expectNoSelection();
        await expectBulkActionsSendNothing();
      },
    );
  });

  describe('the sequence in the report', () => {
    it('control: with no filter change, Delete sends all 100 selected ids', async () => {
      await selectAllMatching();

      await internals().confirmDelete();
      await settle();

      expect(svc.deleteMany).toHaveBeenCalledTimes(1);
      expect(svc.deleteMany.mock.calls[0]?.[0]).toEqual(matchingIdsFor({}).ids);
    });

    // The row checkboxes and the bulk actions read different signals. Unticking a row used to
    // clear its checkbox and still delete it.
    it('select all 100, untick one row on screen, then Delete: that row is not sent', async () => {
      const ids = Array.from({ length: TOTAL }, (_, i) => `row-${i}`);
      svc.getMatchingIds.mockResolvedValue({ ids, count: TOTAL, capped: false });
      await selectAllMatching();
      expect(tickedRowBoxes()).toBe(ROWS_SENT_PER_PAGE);

      host().querySelector<HTMLInputElement>('tbody input[type="checkbox"]')?.click();
      await settle();
      expect(tickedRowBoxes()).toBe(ROWS_SENT_PER_PAGE - 1);
      expect(bulkBarCount()).toBe(TOTAL - 1);
      expect(banners()).toContain(`${TOTAL - 1} of ${TOTAL} matching rows are selected.`);

      await internals().confirmDelete();
      await settle();

      expect(svc.deleteMany).toHaveBeenCalledTimes(1);
      expect(svc.deleteMany.mock.calls[0]?.[0]).toEqual(ids.slice(1));
    });

    it('unticking the last selected row ends the "select all" mode', async () => {
      const ids = Array.from({ length: ROWS_SENT_PER_PAGE }, (_, i) => `row-${i}`);
      svc.getMatchingIds.mockResolvedValue({ ids, count: ids.length, capped: false });
      host().querySelector<HTMLInputElement>('thead input[type="checkbox"]')?.click();
      await settle();
      Array.from(host().querySelectorAll('button'))
        .find((b) => textOf(b).startsWith('Select all'))
        ?.click();
      await settle();
      expect(internals().allSelected()).toBe(true);

      for (const box of Array.from(host().querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]'))) {
        box.click();
        await settle();
      }

      expectNoSelection();
    });

    it('select all 100, type a search, then Delete: nothing is deleted', async () => {
      await selectAllMatching();

      component.searchTerm.set('ali');
      await settle();
      expect(lastOptions().searchStr).toBe('ali');
      expect(bulkBarCount()).toBeNull();

      await internals().confirmDelete();
      await settle();

      expect(svc.deleteMany).not.toHaveBeenCalled();
    });

    it('select all 100, tick a tag, then Add tag: nothing is tagged', async () => {
      await selectAllMatching();

      component.toggleTagFilter('donor', true);
      await settle();

      component.bulkTagValue.set('vip');
      await component.applyBulkTag();

      expect(svc.attachTagToMany).not.toHaveBeenCalled();
    });

    it('the selection is already empty in the same turn as the filter change, before anything renders', async () => {
      await selectAllMatching();

      component.toggleTagFilter('donor', true);

      expect(component.getSelectedRows()).toEqual([]);
      expect(component.getCountRowSelected()).toBe(0);
    });

    it('the bar is gone while the request for the new rows is still pending', async () => {
      await selectAllMatching();
      const pending = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => pending.promise);

      component.toggleTagFilter('donor', true);
      await settle();

      expect(rowIds()).toEqual(['row-0', 'row-1']); // the earlier rows are still on screen
      expectNoSelection();

      pending.resolve(pageOf({}));
      await settle();
      expectNoSelection();
    });

    it('a new "select all" after the change holds the ids of the new search, and Delete sends those', async () => {
      await selectAllMatching();
      component.searchTerm.set('ali');
      await settle();
      expectNoSelection();

      await selectAllMatching();
      await internals().confirmDelete();
      await settle();

      expect(svc.deleteMany).toHaveBeenCalledTimes(1);
      expect(svc.deleteMany.mock.calls[0]?.[0]).toEqual(matchingIdsFor({ searchStr: 'ali' }).ids);
    });

    it('ids that arrive after the search changed are dropped, not turned into a selection', async () => {
      const ids = deferred<MatchingIds>();
      svc.getMatchingIds.mockImplementationOnce(() => ids.promise);
      const showInfo = vi.spyOn(internals().alertSvc, 'showInfo');

      host().querySelector<HTMLInputElement>('thead input[type="checkbox"]')?.click();
      await settle();
      Array.from(host().querySelectorAll('button'))
        .find((a) => textOf(a).startsWith('Select all'))
        ?.click();
      await settle();
      expect(svc.getMatchingIds).toHaveBeenCalledTimes(1);

      component.searchTerm.set('ali'); // changed while the ids request is still pending
      await settle();
      ids.resolve(matchingIdsFor({}));
      await settle();

      expectNoSelection();
      expect(showInfo).not.toHaveBeenCalled();
    });

    // Only applied rules decide which rows match.
    it('an advanced-filter rule empties the selection when it is applied, not while it is edited', async () => {
      await selectAllMatching();

      component.openAdvancedFilterBuilder();
      component.advFilter.draftRoot.set(nameRule);
      await settle();
      expect(internals().allSelected()).toBe(true);

      component.applyAdvancedFilter();
      await settle();
      expectNoSelection();
    });
  });

  // None of these change WHICH rows match, so the selection must survive every one of them.
  describe('the selection is kept when the matching rows do not change', () => {
    type Kept = {
      name: string;
      before?: () => void;
      act: () => void | Promise<void>;
      /** False for the one path that sends no request. */
      reloads?: boolean;
    };

    const kept: Kept[] = [
      { name: 'sort change', act: () => internals().tsTable?.setSorting([{ id: 'name', desc: true }]) },
      { name: 'next page', act: () => internals().nextPage() },
      { name: 'last page', act: () => internals().lastPage() },
      {
        name: 'next page, then previous page',
        act: async () => {
          await internals().nextPage();
          await internals().prevPage();
        },
      },
      {
        name: 'last page, then first page',
        act: async () => {
          await internals().lastPage();
          await internals().firstPage();
        },
      },
      { name: 'page-size change', act: () => internals().onPageSizeChange(50) },
      {
        name: 'the Refresh button',
        act: async () => {
          const done = component.doRefresh();
          await pastSpinner();
          await done;
        },
      },
      { name: 'refresh() called by a host page', act: () => component.refresh() },
      {
        name: 'a reload asked for by the entity service (triggerRefresh, after a record is saved elsewhere)',
        act: () => svc.refreshCount.update((n) => n + 1),
      },
      {
        name: 'an inline cell edit, then a reload of the page',
        act: async () => {
          const row = component.rows()[0];
          if (!row) throw new Error('no row to edit');
          const saved = await internals().editingCtrl.commitSingleCell(row, colDefs[0] ?? {}, 'Edited name');
          expect(saved).toBe(true);
          expect(svc.update).toHaveBeenCalledTimes(1);
          await component.refresh();
        },
      },
      { name: 'triggerFilterChanged() when no filter input changed', act: () => component.triggerFilterChanged() },
      {
        name: 'a filter input sent again with the same content',
        before: () => setInput('limitToTags', ['donor']),
        act: () => setInput('limitToTags', ['donor']),
      },
      {
        name: 'the advanced-filter builder opened and closed without a rule',
        act: () => {
          component.openAdvancedFilterBuilder();
          component.showAdvancedFilterBuilder.set(false);
        },
        reloads: false,
      },
    ];

    it.each(kept)('$name: an "all matching" selection is kept', async ({ before, act, reloads }) => {
      before?.();
      await settle();
      await selectAllMatching();
      const requestsBefore = requestCount();

      await act();
      await settle();

      if (reloads !== false) expect(requestCount()).toBeGreaterThan(requestsBefore);
      expect(internals().allSelected()).toBe(true);
      expect(internals().allSelectedIds()).toEqual(matchingIdsFor({}).ids);
      expect(component.getSelectedRows()).toHaveLength(TOTAL);
      expect(bulkBarCount()).toBe(TOTAL);
      expect(banners()).toContain(`All ${TOTAL} rows are selected.`);
    });

    it.each(kept)('$name: a row ticked by hand stays selected', async ({ before, act, reloads }) => {
      before?.();
      await settle();
      const id = await tickFirstRow();
      const requestsBefore = requestCount();

      await act();
      await settle();

      if (reloads !== false) expect(requestCount()).toBeGreaterThan(requestsBefore);
      expect(Array.from(internals().selectedIdSet())).toEqual([id]);
      expect(component.getSelectedRows().map((r) => r.id)).toEqual([id]);
      expect(bulkBarCount()).toBe(1);
    });

    it('a sort change does reload the first page with the sort, and the selection is still there', async () => {
      await selectAllMatching();

      internals().tsTable?.setSorting([{ id: 'name', desc: true }]);
      await settle();

      expect(lastOptions()).toMatchObject({ startRow: 0, sortModel: [{ colId: 'name', sort: 'desc' }] });
      expect(internals().pageIndex()).toBe(0);
      expect(bulkBarCount()).toBe(TOTAL);
    });
  });
});
