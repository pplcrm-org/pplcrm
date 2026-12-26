import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { RecordNavigationService } from '@frontend/services/record-navigation.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompaniesService } from '@experiences/companies/services/companies-service';
import { HouseholdsService } from '@experiences/households/services/households-service';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DataGrid } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { ColumnDef } from './grid-defaults';
import { TagOptionsService } from './services/tag-options.service';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

type Options = { startRow?: number; endRow?: number; tags?: string[]; issues?: string[]; searchStr?: string };
type Page = { rows: Record<string, unknown>[]; count: number };

const COLUMNS: ColumnDef[] = [{ field: 'name', headerName: 'Name' }];

function pageOf(o: Options, total: number): Page {
  const from = o.startRow ?? 0;
  const to = Math.min(o.endRow ?? total, total);
  const rows = Array.from({ length: Math.max(0, to - from) }, (_, i) => ({
    id: String(from + i + 1),
    name: `row ${from + i + 1}`,
  }));
  return { rows, count: total };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** When the grid asks for rows, and which page it ends on. */
describe('DataGrid reloading', () => {
  let total: number;
  const getAll = vi.fn();
  const deleteMany = vi.fn();
  const attachTagToMany = vi.fn();
  const mergePersons = vi.fn();
  const choose = vi.fn();
  const refreshCount = signal(0);
  const triggerRefresh = vi.fn(() => refreshCount.update((n) => n + 1));
  const alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() };
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;

  const create = (): DataGrid<'persons', unknown> => {
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', COLUMNS);
    fixture.componentRef.setInput('disableDelete', false);
    return fixture.componentInstance;
  };
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  };
  const requests = (): Options[] => getAll.mock.calls.map((call) => call[0] as Options);
  const pageNumber = (grid: DataGrid<'persons', unknown>): number => grid['pageIndex']() + 1;

  beforeEach(() => {
    localStorage.clear();
    total = 200;
    refreshCount.set(0);
    vi.clearAllMocks();
    getAll.mockReset().mockImplementation((o: Options) => Promise.resolve(pageOf(o, total)));
    deleteMany.mockReset().mockResolvedValue(true);
    TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        {
          provide: AbstractAPIService,
          useValue: {
            refreshCount,
            triggerRefresh,
            getAll,
            getAllArchived: vi.fn(),
            getMatchingIds: () => Promise.resolve(null),
            deleteMany,
            attachTagToMany,
            mergePersons,
            // As in trpc-service.ts, this cancels every request of the service, bulk actions included.
            abort: vi.fn(() => cancelAll()),
          },
        },
        { provide: DATA_GRID_CONFIG, useValue: { ...DEFAULT_DATA_GRID_CONFIG, recordKind: 'persons' } },
        {
          provide: TagOptionsService,
          useValue: { getTagNames: () => Promise.resolve([]), invalidate: () => Promise.resolve() },
        },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm: () => Promise.resolve(true), choose } },
      ],
    });
  });
  let cancelAll = (): void => undefined;

  afterEach(() => {
    cancelAll = () => undefined;
    localStorage.clear();
  });

  // F4:GRID-4, P2:FE-5.
  describe('a change made while the first page is loading', () => {
    it('loads the rows again at a page size chosen meanwhile, so no page skips rows', async () => {
      const first = deferred<Page>();
      getAll.mockImplementationOnce(() => first.promise);
      const grid = create();
      await settle();
      grid['onPageSizeChange'](100);
      await settle();
      first.resolve(pageOf({ startRow: 0, endRow: 25 }, total));
      await settle();

      expect(grid.rows()).toHaveLength(100);
      await grid.nextPage();
      expect(grid.rows()[0]?.['id']).toBe('101');
      expect(requests()).toHaveLength(3);
    });

    it('loads the rows again for a tag filter the host page set meanwhile', async () => {
      const first = deferred<Page>();
      getAll.mockImplementationOnce(() => first.promise);
      create();
      await settle();
      fixture.componentRef.setInput('limitToTags', ['Donor']);
      await settle();
      first.resolve(pageOf({ startRow: 0, endRow: 25 }, total));
      await settle();

      expect(requests().map((r) => r.tags)).toEqual([[], ['Donor']]);
    });

    it('asks for nothing more when a search typed meanwhile already asked', async () => {
      const first = deferred<Page>();
      getAll.mockImplementationOnce(() => first.promise);
      const grid = create();
      await settle();
      grid.searchTerm.set('ali');
      await settle();
      first.resolve(pageOf({ startRow: 0, endRow: 25 }, total));
      await settle();

      expect(requests().map((r) => r.searchStr)).toEqual(['', 'ali']);
    });
  });

  it('sends one request when the host page changes the tags and the issues together', async () => {
    create();
    await settle();
    getAll.mockClear();
    fixture.componentRef.setInput('limitToTags', ['Donor']);
    fixture.componentRef.setInput('limitToIssues', ['Transit']);
    await settle();
    expect(requests()).toEqual([expect.objectContaining({ tags: ['Donor'], issues: ['Transit'], startRow: 0 })]);
  });

  // F4:GRID-7.
  describe('a page that no longer exists', () => {
    it('is replaced by the last page', async () => {
      const grid = create();
      await settle();
      await grid.loadPage(7);
      total = 175;
      await grid.refresh();
      await settle();
      expect(pageNumber(grid)).toBe(7);
      expect(grid.rows()).toHaveLength(25);
    });

    it('is replaced by the first page when nothing matches any more', async () => {
      const grid = create();
      await settle();
      await grid.loadPage(7);
      total = 0;
      await grid.refresh();
      await settle();
      expect(pageNumber(grid)).toBe(1);
      expect(requests().at(-1)).toMatchObject({ startRow: 0 });
    });

    it('is still replaced after another load overtook an earlier replacement', async () => {
      const grid = create();
      await settle();
      await grid.loadPage(7);
      await settle();
      total = 150;
      const slow = deferred<Page>();
      let held = false;
      getAll.mockImplementation((o: Options) => {
        if (!held && o.startRow === 125) {
          held = true;
          return slow.promise;
        }
        return Promise.resolve(pageOf(o, total));
      });
      void grid.refresh();
      await settle();
      expect(held).toBe(true);
      await grid.loadPage(0);
      await settle();
      expect(pageNumber(grid)).toBe(1);

      await grid.loadPage(5);
      await settle();
      total = 125;
      await grid.refresh();
      await settle();
      expect(pageNumber(grid)).toBe(5);
      expect(grid.rows()).toHaveLength(25);
    });
  });

  // P2:FE-6.
  describe('records saved elsewhere', () => {
    it('are not a reason to load the first page twice when they were saved before the grid opened', async () => {
      refreshCount.set(3);
      create();
      await settle();
      expect(requests()).toHaveLength(1);
    });

    it('are loaded when they are saved while the grid is open', async () => {
      refreshCount.set(3);
      create();
      await settle();
      triggerRefresh();
      await settle();
      expect(requests()).toHaveLength(2);
    });

    it('reload the page being opened, not the one being left', async () => {
      const grid = create();
      await settle();
      await grid.loadPage(4);
      const narrowed = deferred<Page>();
      getAll.mockImplementationOnce(() => narrowed.promise);
      grid.toggleTagFilter('Donor', true); // asks for page 1 of the new result
      triggerRefresh();
      await settle();
      narrowed.resolve(pageOf({ startRow: 0, endRow: 25 }, total));
      await settle();
      expect(pageNumber(grid)).toBe(1);
      expect(requests().at(-1)).toMatchObject({ tags: ['Donor'], startRow: 0 });
    });
  });

  // S7:UI-4: Households and Companies show how many people they have, and stay in memory.
  describe('the lists of other records', () => {
    const others = (): number[] => [
      TestBed.inject(HouseholdsService).refreshCount(),
      TestBed.inject(CompaniesService).refreshCount(),
    ];
    const tick = async (row: number): Promise<void> => {
      fixture.nativeElement.querySelectorAll('tbody input[type=checkbox]')[row].click();
      await settle();
    };

    it('are told about a merge, and this list loads once', async () => {
      const grid = create();
      await settle();
      await tick(0);
      await tick(1);
      choose.mockResolvedValue({ target: { id: '1', name: 'row 1' }, source: { id: '2', name: 'row 2' } });
      getAll.mockClear();
      await grid['bulkCtrl'].confirmMerge();
      await settle();

      expect(mergePersons).toHaveBeenCalledWith('1', '2');
      expect(others()).toEqual([1, 1]);
      expect(requests()).toHaveLength(1);
    });

    it('are told about a deletion, and this list loads once', async () => {
      const grid = create();
      await settle();
      await tick(0);
      getAll.mockClear();
      await grid['bulkCtrl'].confirmDelete();
      await settle();

      expect(deleteMany).toHaveBeenCalled();
      expect(others()).toEqual([1, 1]);
      expect(requests()).toHaveLength(1);
    });

    it('control: are not told when the merge was refused', async () => {
      const grid = create();
      await settle();
      await tick(0);
      await tick(1);
      choose.mockResolvedValue({ target: { id: '1' }, source: { id: '2' } });
      mergePersons.mockRejectedValueOnce(new Error('refused'));
      await grid['bulkCtrl'].confirmMerge();
      expect(others()).toEqual([0, 0]);
    });
  });

  // P2:FE-4, S7:UI-7. The router destroys a page that leaves its cache of five.
  describe('when the page is removed while something is still running', () => {
    it('a bulk delete goes on, says so, and makes the list that is now open load again', async () => {
      const answer = deferred<boolean>();
      deleteMany.mockImplementation(() => answer.promise);
      cancelAll = () => answer.reject(new DOMException('Aborted', 'AbortError'));
      const grid = create();
      await settle();
      fixture.nativeElement.querySelector('tbody input[type=checkbox]').click();
      await settle();
      const done = grid['bulkCtrl'].confirmDelete();
      await settle();
      fixture.destroy();
      const requestsBefore = requests().length;
      answer.resolve(true);
      await expect(done).resolves.toBe(true);

      expect(alerts.showSuccess).toHaveBeenCalledWith('Deleted 1 row.');
      expect(triggerRefresh).toHaveBeenCalledTimes(1);
      // The removed grid has nothing to show rows on.
      expect(requests()).toHaveLength(requestsBefore);
    });

    it('a bulk tag goes on, says so, and makes the list that is now open load again', async () => {
      const answer = deferred<void>();
      attachTagToMany.mockImplementation(() => answer.promise);
      const grid = create();
      await settle();
      fixture.nativeElement.querySelector('tbody input[type=checkbox]').click();
      await settle();
      grid.bulkTagValue.set('Donor');
      const done = grid.applyBulkTag();
      fixture.destroy();
      answer.resolve();
      await done;
      expect(alerts.showSuccess).toHaveBeenCalledWith('Added Donor to 1 row.');
      expect(triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it('the record that was opened still gets its previous and next', async () => {
      sessionStorage.clear();
      const grid = create();
      fixture.componentRef.setInput('viewRoute', '/people');
      fixture.componentRef.setInput('disableView', false);
      total = 3;
      await settle();
      const ids = deferred<Page>();
      getAll.mockImplementationOnce(() => ids.promise);
      cancelAll = () => ids.reject(new DOMException('Aborted', 'AbortError'));
      grid.openEdit('2');
      fixture.destroy();
      ids.resolve(pageOf({}, total));
      await new Promise((resolve) => setTimeout(resolve));
      expect(TestBed.inject(RecordNavigationService).positionOf('/people', '2')).toEqual({ index: 2, total: 3 });
    });

    it('a page of rows that fails afterwards shows no message', async () => {
      const grid = create();
      await settle();
      const page = deferred<Page>();
      getAll.mockImplementationOnce(() => page.promise);
      const done = grid.refresh();
      fixture.destroy();
      page.reject(new Error('offline'));
      await done;
      expect(alerts.showError).not.toHaveBeenCalled();
    });
  });
});
