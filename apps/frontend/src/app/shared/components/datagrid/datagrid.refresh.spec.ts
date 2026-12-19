import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import type { QueryBuilderGroupNode } from '@common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataGrid } from './datagrid';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { SEARCH_TYPING_PAUSE_MS } from '../../../services/api/search-service';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import { TagOptionsService } from './services/tag-options.service';
import type { ColumnDef } from './grid-defaults';

type Page = { rows: Record<string, unknown>[]; count: number };

/** The parts of one `getAll` request these tests read. */
type RequestOptions = {
  tags?: string[];
  issues?: string[];
  searchStr?: string;
  listId?: string;
  startRow?: number;
  endRow?: number;
  filterModel?: Record<string, unknown>;
  advancedFilterModel?: unknown;
  sortModel?: Array<{ colId: string; sort: string }>;
};

/** The grid's non-public members these tests call or read. */
type GridInternals = {
  loadPage: (index: number) => Promise<void>;
  pageIndex: () => number;
  totalPages: () => number;
  clearAllFilters: () => void;
  onPageSizeChange: (value: number) => void;
  tsTable: { setSorting: (sorting: Array<{ id: string; desc: boolean }>) => void } | undefined;
};

class MockGridSvc {
  refreshCount = signal(0);
  getAll = vi.fn();
  getAllArchived = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  abort = vi.fn();
  update = vi.fn().mockResolvedValue(undefined);
}

/** Rows the fake server returns for a given tag filter, so the grid's rows prove which query they answer. */
function pageFor(tags: string[] | undefined): Page {
  const key = (tags ?? []).join('+') || 'none';
  return { rows: [{ id: `row-${key}`, name: `rows for ${key}` }], count: 1 };
}

/** Total the fake server reports in the paging tests: four pages at the default page size of 25. */
const MANY_ROWS = 100;
const PAGE_SIZE = 25;

/** One row whose id names the tags, the issues and the first row of the request it answers. */
function pageOfMany(o: RequestOptions): Page {
  const tags = (o.tags ?? []).join('+') || 'none';
  const issues = (o.issues ?? []).join('+') || 'none';
  return { rows: [{ id: `tags:${tags}|issues:${issues}|start:${o.startRow ?? 0}` }], count: MANY_ROWS };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const nameRule: QueryBuilderGroupNode = {
  kind: 'group',
  id: 'root',
  conjunction: 'AND',
  rules: [{ kind: 'rule', id: 'r1', field: 'name', op: 'contains', value: 'ali' }],
};

// UXC-1 and UXC-2 (REVIEW8.md / REVIEW10.md). doRefresh() is the toolbar Refresh button's handler:
// it starts with `if (this.isRefreshing()) return;`, holds that flag for the whole fetch and for at
// least one second, and reloads the page index that is on screen. Tag, issue and advanced-filter
// changes and the four filter inputs used to call it, so a change made while it was running was
// never requested (UXC-1) and a change made on page 3 requested page 3 of the new result (UXC-2).
// They now call loadPage(0), as search, list and column filters always did.
describe('DataGrid refresh (doRefresh) and filter changes', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let component: DataGrid<'persons', unknown>;
  let svc: MockGridSvc;

  const colDefs: ColumnDef[] = [{ field: 'name', headerName: 'Name' }];

  beforeEach(async () => {
    // The grid restores column filters, sort and page size from localStorage on init, so state
    // one test persisted would otherwise be sent by the next test's requests.
    localStorage.clear();

    svc = new MockGridSvc();
    svc.getAll.mockImplementation((o: { tags?: string[] }) => Promise.resolve(pageFor(o.tags)));

    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: {} },
        { provide: AbstractAPIService, useValue: svc },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('colDefs', colDefs);

    // Same init flush as the main datagrid spec (real timers), then switch to fake timers so the
    // one-second minimum spinner inside doRefresh() never depends on real time.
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
  const lastOptions = () => svc.getAll.mock.calls.at(-1)?.[0] as RequestOptions;
  const requestCount = () => svc.getAll.mock.calls.length;
  const rowIds = () => component.rows().map((r) => r['id']);
  const internals = () => component as unknown as GridInternals;
  const selectTags = (tags: string[]) =>
    (
      component as unknown as { tagFilter: { selectedTags: { set: (t: string[]) => void } } }
    ).tagFilter.selectedTags.set(tags);

  /**
   * Run the grid's effects (search, page size, the filter inputs, the out-of-range page check),
   * then let every request that is not held by a deferred promise finish. Done twice so that a
   * request started by an effect reacting to the first response is also finished.
   */
  const settle = async () => {
    for (let i = 0; i < 2; i++) {
      fixture.detectChanges();
      await flush();
    }
    fixture.detectChanges();
  };

  /** The pagination footer as the user reads it, e.g. "… Page 1 of 4 …". */
  const pagerText = () => {
    fixture.detectChanges();
    return ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');
  };

  /** Put the grid on page 3 of 4 (page index 2) with a server that reports 100 rows for any query. */
  const openPage3 = async () => {
    svc.getAll.mockImplementation((o: RequestOptions) => Promise.resolve(pageOfMany(o)));
    await internals().loadPage(2);
    await settle();
    expect(internals().pageIndex()).toBe(2);
    expect(pagerText()).toContain('Page 3 of 4');
  };

  describe('the Refresh button (doRefresh)', () => {
    it('a refresh with no load in flight fetches with the current filter options', async () => {
      selectTags(['donor']);
      const callsBefore = svc.getAll.mock.calls.length;

      const done = component.doRefresh();
      await pastSpinner();
      await done;

      expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 1);
      expect(lastOptions().tags).toEqual(['donor']);
      expect(rowIds()).toEqual(['row-donor']);
    });

    it('two sequential refreshes make two requests, each with the filter current at the time', async () => {
      const callsBefore = svc.getAll.mock.calls.length;

      selectTags(['donor']);
      const one = component.doRefresh();
      await pastSpinner();
      await one;
      expect(rowIds()).toEqual(['row-donor']);

      selectTags(['volunteer']);
      const two = component.doRefresh();
      await pastSpinner();
      await two;

      expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 2);
      expect(lastOptions().tags).toEqual(['volunteer']);
      expect(rowIds()).toEqual(['row-volunteer']);
      expect(component.isRefreshing()).toBe(false);
    });

    it('a failed load leaves isRefreshing false so the next refresh works', async () => {
      svc.getAll.mockRejectedValueOnce(new Error('network down'));

      const failing = component.doRefresh();
      await pastSpinner();
      await failing;
      expect(component.isRefreshing()).toBe(false);

      const callsBefore = svc.getAll.mock.calls.length;
      selectTags(['donor']);
      const next = component.doRefresh();
      await pastSpinner();
      await next;

      expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 1);
      expect(rowIds()).toEqual(['row-donor']);
    });

    it('while one refresh is pending the grid reports isRefreshing, and clears it once done', async () => {
      const pending = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => pending.promise);

      const done = component.doRefresh();
      await flush();
      expect(component.isRefreshing()).toBe(true);

      pending.resolve(pageFor(undefined));
      await pastSpinner();
      await done;
      expect(component.isRefreshing()).toBe(false);
    });

    it('a second Refresh click while the first is still running makes no second request', async () => {
      const callsBefore = requestCount();

      const one = component.doRefresh();
      await flush();
      const two = component.doRefresh();
      await pastSpinner();
      await Promise.all([one, two]);

      expect(requestCount()).toBe(callsBefore + 1);
    });

    it('reloads the page that is on screen, not the first page', async () => {
      await openPage3();
      const callsBefore = requestCount();

      const done = component.doRefresh();
      await pastSpinner();
      await done;

      expect(requestCount()).toBe(callsBefore + 1);
      expect(lastOptions()).toMatchObject({ startRow: 2 * PAGE_SIZE, endRow: 3 * PAGE_SIZE });
      expect(internals().pageIndex()).toBe(2);
      expect(pagerText()).toContain('Page 3 of 4');
    });

    it('a reload asked for by the entity service (triggerRefresh) also keeps the page on screen', async () => {
      await openPage3();
      const callsBefore = requestCount();

      svc.refreshCount.update((n) => n + 1);
      await settle();

      expect(requestCount()).toBe(callsBefore + 1);
      expect(lastOptions()).toMatchObject({ startRow: 2 * PAGE_SIZE, endRow: 3 * PAGE_SIZE });
      expect(internals().pageIndex()).toBe(2);
    });
  });

  describe('a filter change made while a load is still pending (UXC-1)', () => {
    it('fetches the new filter when it changes while a previous load is still in flight', async () => {
      const first = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => first.promise);
      const callsBefore = requestCount();

      component.toggleTagFilter('donor', true); // starts a load that stays pending
      await flush();
      expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 1);

      component.toggleTagFilter('volunteer', true); // changed mid-load
      await flush();

      // The second change is requested at once, without waiting for the first response.
      expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 2);
      expect(lastOptions().tags).toEqual(['donor', 'volunteer']);
      expect(rowIds()).toEqual(['row-donor+volunteer']);

      first.resolve(pageFor(['donor'])); // the older response arrives last
      await pastSpinner();

      // The grid ends up showing the rows for BOTH tags, and made no further request.
      expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 2);
      expect(lastOptions().tags).toEqual(['donor', 'volunteer']);
      expect(rowIds()).toEqual(['row-donor+volunteer']);
    });

    it('fetches a second tag ticked within one second of the first, after the first response arrived', async () => {
      const callsBefore = requestCount();

      component.toggleTagFilter('donor', true);
      await flush();
      expect(rowIds()).toEqual(['row-donor']);

      component.toggleTagFilter('volunteer', true); // no time has passed
      await flush();

      expect(requestCount()).toBe(callsBefore + 2);
      expect(lastOptions().tags).toEqual(['donor', 'volunteer']);
      expect(rowIds()).toEqual(['row-donor+volunteer']);
    });

    it('fetches an issue filter ticked while a tag filter load is still pending', async () => {
      const tagLoad = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => tagLoad.promise);
      svc.getAll.mockImplementation((o: RequestOptions) => Promise.resolve(pageOfMany(o)));

      component.toggleTagFilter('donor', true);
      await flush();
      component.toggleIssueFilter('housing', true);
      await flush();

      expect(lastOptions()).toMatchObject({ tags: ['donor'], issues: ['housing'] });
      expect(rowIds()).toEqual(['tags:donor|issues:housing|start:0']);

      tagLoad.resolve(pageOfMany({ tags: ['donor'] }));
      await pastSpinner();
      expect(rowIds()).toEqual(['tags:donor|issues:housing|start:0']);
    });

    it('fetches an advanced filter applied while a tag filter load is still pending', async () => {
      const tagLoad = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => tagLoad.promise);

      component.toggleTagFilter('donor', true);
      await flush();
      component.advFilterRoot.set(nameRule);
      component.applyAdvancedFilter();
      await flush();

      expect(lastOptions()).toMatchObject({ tags: ['donor'], advancedFilterModel: nameRule });

      tagLoad.resolve({ rows: [{ id: 'older-response' }], count: 1 });
      await pastSpinner();
      expect(rowIds()).toEqual(['row-donor']); // the advanced-filter request's rows, from pageFor
    });

    it('fetches a tag ticked while the Refresh button reload is still pending, and drops the reload', async () => {
      const reload = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => reload.promise);

      const refreshDone = component.doRefresh();
      await flush();
      expect(component.isRefreshing()).toBe(true);

      component.toggleTagFilter('donor', true);
      await flush();
      expect(lastOptions().tags).toEqual(['donor']);
      expect(rowIds()).toEqual(['row-donor']);

      reload.resolve(pageFor(undefined)); // the reload asked for the unfiltered rows
      await pastSpinner();
      await refreshDone;

      expect(rowIds()).toEqual(['row-donor']);
      expect(component.isRefreshing()).toBe(false);
    });

    it('sends both values when two filter inputs change in the same change-detection pass', async () => {
      svc.getAll.mockImplementation((o: RequestOptions) => Promise.resolve(pageOfMany(o)));

      fixture.componentRef.setInput('limitToTags', ['donor']);
      fixture.componentRef.setInput('limitToIssues', ['housing']);
      await settle();

      expect(lastOptions()).toMatchObject({ tags: ['donor'], issues: ['housing'], startRow: 0 });
      expect(rowIds()).toEqual(['tags:donor|issues:housing|start:0']);
    });
  });

  describe('responses that arrive out of order', () => {
    it('shows the newest request rows when the older response resolves last', async () => {
      const older = deferred<Page>();
      const newer = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => older.promise).mockImplementationOnce(() => newer.promise);

      component.toggleTagFilter('donor', true);
      await flush();
      component.toggleTagFilter('volunteer', true);
      await flush();

      newer.resolve(pageFor(['donor', 'volunteer']));
      await flush();
      expect(rowIds()).toEqual(['row-donor+volunteer']);

      older.resolve(pageFor(['donor']));
      await pastSpinner();
      expect(rowIds()).toEqual(['row-donor+volunteer']);
      expect(component.totalCountAll()).toBe(1);
    });

    it('shows the newest request rows when the older response resolves first', async () => {
      const older = deferred<Page>();
      const newer = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => older.promise).mockImplementationOnce(() => newer.promise);

      component.toggleTagFilter('donor', true);
      await flush();
      component.toggleTagFilter('volunteer', true);
      await flush();

      older.resolve(pageFor(['donor']));
      await flush();
      expect(rowIds()).not.toEqual(['row-donor']); // an older response is never painted

      newer.resolve(pageFor(['donor', 'volunteer']));
      await pastSpinner();
      expect(rowIds()).toEqual(['row-donor+volunteer']);
    });

    it('shows the last of three quick changes when the responses resolve in reverse order', async () => {
      const responses = [deferred<Page>(), deferred<Page>(), deferred<Page>()];
      for (const r of responses) svc.getAll.mockImplementationOnce(() => r.promise);
      const callsBefore = requestCount();

      component.toggleTagFilter('a', true);
      component.toggleTagFilter('b', true);
      component.toggleTagFilter('c', true);
      await flush();

      expect(requestCount()).toBe(callsBefore + 3);
      expect(lastOptions().tags).toEqual(['a', 'b', 'c']);

      responses[2]?.resolve(pageFor(['a', 'b', 'c']));
      await flush();
      responses[1]?.resolve(pageFor(['a', 'b']));
      await flush();
      responses[0]?.resolve(pageFor(['a']));
      await pastSpinner();

      expect(rowIds()).toEqual(['row-a+b+c']);
    });

    it('does not show the load-failed toast for an older request that fails after a newer one succeeded', async () => {
      const older = deferred<Page>();
      svc.getAll.mockImplementationOnce(() => older.promise);
      const showError = vi.spyOn(
        (component as unknown as { alertSvc: { showError: (m: string) => void } }).alertSvc,
        'showError',
      );

      component.toggleTagFilter('donor', true);
      await flush();
      component.toggleTagFilter('volunteer', true);
      await flush();

      older.reject(new Error('network down'));
      await pastSpinner();

      expect(showError).not.toHaveBeenCalled();
      expect(rowIds()).toEqual(['row-donor+volunteer']);
    });
  });

  describe('a change to which rows match loads the first page (UXC-2)', () => {
    type FilterChange = {
      name: string;
      change: () => void;
      /** What the single request this change causes must carry. */
      carries: Partial<RequestOptions>;
    };

    const filterChanges: FilterChange[] = [
      { name: 'search text', change: () => component.searchTerm.set('ali'), carries: { searchStr: 'ali' } },
      { name: 'tag ticked', change: () => component.toggleTagFilter('donor', true), carries: { tags: ['donor'] } },
      { name: 'all visible tags selected', change: () => component.selectAllTags(), carries: { tags: [] } },
      { name: 'tag filter cleared', change: () => component.clearTagsFilter(), carries: { tags: [] } },
      {
        name: 'issue ticked',
        change: () => component.toggleIssueFilter('housing', true),
        carries: { issues: ['housing'] },
      },
      { name: 'issue filter cleared', change: () => component.clearIssuesFilter(), carries: { issues: [] } },
      { name: 'list chosen', change: () => component.selectListFilter('list-1'), carries: { listId: 'list-1' } },
      {
        name: 'column header filter typed',
        change: () => component.onHeaderFilterInput('name', 'ali'),
        carries: { filterModel: { name: { type: 'text', op: 'contains', value: 'ali' } } },
      },
      {
        name: 'Add-filter pill applied',
        change: () => {
          component.addFilterField.set('name');
          component.addFilterValue.set('ali');
          component.applyAddFilter();
        },
        carries: { filterModel: { name: { type: 'text', op: 'contains', value: 'ali' } } },
      },
      {
        name: 'advanced filter applied',
        change: () => {
          component.advFilterRoot.set(nameRule);
          component.applyAdvancedFilter();
        },
        carries: { advancedFilterModel: nameRule },
      },
      { name: 'triggerFilterChanged() from a host page', change: () => component.triggerFilterChanged(), carries: {} },
      {
        name: 'limitToTags input changed',
        change: () => fixture.componentRef.setInput('limitToTags', ['donor']),
        carries: { tags: ['donor'] },
      },
      {
        name: 'limitToIssues input changed',
        change: () => fixture.componentRef.setInput('limitToIssues', ['housing']),
        carries: { issues: ['housing'] },
      },
      {
        name: 'listId input changed',
        change: () => fixture.componentRef.setInput('listId', 'list-9'),
        carries: { listId: 'list-9' },
      },
      {
        name: 'externalAdvancedFilterModel input changed',
        change: () => fixture.componentRef.setInput('externalAdvancedFilterModel', nameRule),
        carries: { advancedFilterModel: nameRule },
      },
    ];

    it.each(filterChanges)(
      '$name on page 3: one request, for the first page, and the pager shows page 1',
      async ({ change, carries }) => {
        await openPage3();
        const callsBefore = requestCount();

        change();
        await settle();
        await vi.advanceTimersByTimeAsync(SEARCH_TYPING_PAUSE_MS); // a typed filter waits this long
        await settle();

        expect(requestCount()).toBe(callsBefore + 1); // one change, one request
        expect(lastOptions()).toMatchObject({ ...carries, startRow: 0, endRow: PAGE_SIZE });
        expect(internals().pageIndex()).toBe(0);
        expect(pagerText()).toContain('Page 1 of 4');
      },
    );

    it('advanced filter cleared on page 3: one request, for the first page, without the filter', async () => {
      component.advFilterRoot.set(nameRule);
      component.applyAdvancedFilter();
      await openPage3();
      expect(lastOptions().advancedFilterModel).toEqual(nameRule);
      const callsBefore = requestCount();

      component.clearAdvancedFilter();
      await settle();

      expect(requestCount()).toBe(callsBefore + 1);
      expect(lastOptions()).toMatchObject({ startRow: 0, endRow: PAGE_SIZE });
      expect(lastOptions().advancedFilterModel).toBeUndefined();
      expect(internals().pageIndex()).toBe(0);
    });

    it('"Clear all" with an advanced filter active on page 3: one request, for the first page', async () => {
      component.advFilterRoot.set(nameRule);
      component.applyAdvancedFilter();
      component.toggleTagFilter('donor', true);
      await openPage3();
      const callsBefore = requestCount();

      internals().clearAllFilters();
      await settle();

      expect(requestCount()).toBe(callsBefore + 1);
      expect(lastOptions()).toMatchObject({ tags: [], startRow: 0, endRow: PAGE_SIZE });
      expect(lastOptions().advancedFilterModel).toBeUndefined();
      expect(internals().pageIndex()).toBe(0);
    });

    it('a tag that narrows the result to two pages shows page 1 of 2, not the last page', async () => {
      await openPage3();
      const NARROWED = 30; // two pages
      svc.getAll.mockImplementation((o: RequestOptions) =>
        Promise.resolve({
          rows: (o.startRow ?? 0) < NARROWED ? [{ id: `donor-from-${o.startRow ?? 0}` }] : [],
          count: (o.tags ?? []).includes('donor') ? NARROWED : MANY_ROWS,
        }),
      );
      const callsBefore = requestCount();

      component.toggleTagFilter('donor', true);
      await settle();

      expect(requestCount()).toBe(callsBefore + 1);
      expect(lastOptions()).toMatchObject({ tags: ['donor'], startRow: 0, endRow: PAGE_SIZE });
      expect(rowIds()).toEqual(['donor-from-0']);
      expect(internals().pageIndex()).toBe(0);
      expect(pagerText()).toContain('Page 1 of 2');
    });
  });

  // Sort and page size do not change WHICH rows match. Both already loaded the first page before
  // UXC-1/UXC-2 were fixed; these pin that so the filter change cannot alter it unnoticed.
  describe('sort and page-size changes keep their existing page behaviour', () => {
    it('a sort change on page 3 makes one request, for the first page, with the sort', async () => {
      await openPage3();
      const callsBefore = requestCount();

      internals().tsTable?.setSorting([{ id: 'name', desc: true }]);
      await settle();

      expect(requestCount()).toBe(callsBefore + 1);
      expect(lastOptions()).toMatchObject({
        startRow: 0,
        endRow: PAGE_SIZE,
        sortModel: [{ colId: 'name', sort: 'desc' }],
      });
      expect(internals().pageIndex()).toBe(0);
    });

    it('a page-size change on page 2 makes one request, for the first page, at the new size', async () => {
      svc.getAll.mockImplementation((o: RequestOptions) => Promise.resolve(pageOfMany(o)));
      await internals().loadPage(1);
      await settle();
      expect(pagerText()).toContain('Page 2 of 4');
      const callsBefore = requestCount();

      internals().onPageSizeChange(50); // 100 rows are now two pages; page 2 still exists
      await settle();

      expect(requestCount()).toBe(callsBefore + 1);
      expect(lastOptions()).toMatchObject({ startRow: 0, endRow: 50 });
      expect(internals().pageIndex()).toBe(0);
      expect(pagerText()).toContain('Page 1 of 2');
    });

    // This pins what the grid does today; it is not a statement that the behaviour is right.
    // When the larger page size leaves the page on screen beyond the new last page, two effects
    // react to the one change: the page-size effect requests the first page, and the
    // out-of-range check then requests the last page. The second request is the newer one, so
    // the grid shows the last page.
    it('a page-size change on page 3 that leaves page 3 out of range makes two requests and shows the last page', async () => {
      await openPage3();
      const callsBefore = requestCount();

      internals().onPageSizeChange(50); // 100 rows are now two pages; page 3 no longer exists
      await settle();

      const sent = svc.getAll.mock.calls.slice(callsBefore).map((c) => c[0] as RequestOptions);
      expect(sent.map((o) => [o.startRow, o.endRow])).toEqual([
        [0, 50],
        [50, 100],
      ]);
      expect(internals().pageIndex()).toBe(1);
      expect(pagerText()).toContain('Page 2 of 2');
    });
  });
});
