import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CachedPageShownService } from '../../../routing/cached-page-shown.service';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { RecordNavigationService } from '../../../services/record-navigation.service';
import { DataGrid } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { ColumnDef } from './grid-defaults';
import { TagOptionsService } from './services/tag-options.service';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

type Options = { startRow?: number; endRow?: number; tags?: string[]; sortModel?: unknown[] };
type Row = { id: string; name: string };
type Page = { rows: Row[]; count: number };

const COLUMNS: ColumnDef[] = [{ field: 'name', headerName: 'Name', editable: true }];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

// G8-1, G8-2. A list page stays in memory when you leave it. Colleagues, public forms and jobs can change
// records meanwhile, and nothing in this tab counts those changes.
describe('DataGrid on a page that is kept in memory', () => {
  /** What the server holds. */
  let people: Row[];
  const getAll = vi.fn();
  const getMatchingIds = vi.fn();
  const update = vi.fn();
  const refreshCount = signal(0);
  const reloading = vi.fn();
  const alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() };
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let grid: DataGrid<'persons', unknown>;

  /** An answer holds copies, as one from a server does: the grid writes an edit into the row it shows. */
  const pageOf = (o: Options): Page => ({
    rows: people.slice(o.startRow, o.endRow).map((row) => ({ ...row })),
    count: people.length,
  });
  const requests = (): Options[] => getAll.mock.calls.map((call) => call[0] as Options);
  const names = (): unknown[] => grid.rows().map((row) => row['name']);
  const host = (): HTMLElement => fixture.nativeElement;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  };
  const showAgain = (): void => TestBed.inject(CachedPageShownService).notify();
  const tick = async (row: number): Promise<void> => {
    host().querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]')[row]?.click();
    await settle();
  };
  /** Open the editor of a row's name, as a click in the cell does. */
  const edit = async (row: number): Promise<HTMLInputElement> => {
    const cell = host().querySelectorAll('tbody tr')[row]?.querySelector<HTMLElement>('td[data-col-id]');
    cell?.click();
    fixture.detectChanges();
    const editor = cell?.querySelector<HTMLInputElement>('input');
    if (!editor) throw new Error('the cell editor did not open');
    return editor;
  };

  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    refreshCount.set(0);
    people = Array.from({ length: 60 }, (_, i) => ({ id: String(i + 1), name: `row ${i + 1}` }));
    getAll.mockReset().mockImplementation((o: Options) => Promise.resolve(pageOf(o)));
    getMatchingIds
      .mockReset()
      .mockImplementation(() => Promise.resolve({ ids: people.map((p) => p.id), count: people.length, capped: false }));
    update.mockReset().mockResolvedValue({});
    TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        {
          provide: AbstractAPIService,
          useValue: { refreshCount, getAll, getAllArchived: vi.fn(), getMatchingIds, update, abort: vi.fn() },
        },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagOptionsService, useValue: { getTagNames: () => Promise.resolve([]) } },
        { provide: AlertService, useValue: alerts },
      ],
    });
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    grid = fixture.componentInstance;
    fixture.componentRef.setInput('colDefs', COLUMNS);
    grid.reloading.subscribe(reloading);
    await settle();
  });

  afterEach(() => localStorage.clear());

  it('loads its rows once when it is opened, and announces no reload', () => {
    expect(requests()).toHaveLength(1);
    expect(reloading).not.toHaveBeenCalled();
  });

  it('loads its rows again when it is shown again, and says so', async () => {
    people = [{ id: '61', name: 'added by a public form' }, ...people];
    showAgain();
    await settle();
    expect(names()[0]).toBe('added by a public form');
    expect(requests()).toHaveLength(2);
    expect(reloading).toHaveBeenCalledTimes(1);
  });

  it('loads once when a record was also saved in this tab meanwhile', async () => {
    refreshCount.update((n) => n + 1);
    showAgain();
    await settle();
    expect(requests()).toHaveLength(2);
    expect(reloading).toHaveBeenCalledTimes(1);
  });

  it('loads once when the page itself starts another load at that moment, and still says so', async () => {
    showAgain();
    fixture.componentRef.setInput('limitToTags', ['Donor']); // the ?tag= link of the Tags page
    await settle();
    expect(requests()).toHaveLength(2);
    expect(requests().at(-1)).toMatchObject({ tags: ['Donor'], startRow: 0 });
    expect(reloading).toHaveBeenCalledTimes(1);
  });

  it('keeps the page, the filters, the sort and the ticked rows of every page', async () => {
    grid.toggleTagFilter('Donor', true);
    await settle();
    grid.sorting.set([{ id: 'name', desc: true }]);
    await tick(0);
    await grid['nextPage']();
    await settle();
    await tick(1);
    showAgain();
    await settle();

    expect(requests().at(-1)).toMatchObject({
      startRow: 25,
      tags: ['Donor'],
      sortModel: [expect.objectContaining({ colId: 'name' })],
    });
    expect(grid['pageIndex']()).toBe(1);
    expect(grid.getSelectedRows().map((row) => row.id)).toEqual(['1', '27']);
  });

  it('scrolls the rows back to where they were, which a browser forgets for a page off screen', async () => {
    const scroller = host().querySelector<HTMLElement>('.overflow-auto');
    if (!scroller) throw new Error('no scroller');
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event('scroll'));
    scroller.scrollTop = 0;
    showAgain();
    await settle();
    expect(scroller.scrollTop).toBe(300);
  });

  it('keeps the rows on screen, and says that the load failed, when the server does not answer', async () => {
    getAll.mockRejectedValue(new Error('offline'));
    showAgain();
    await settle();
    expect(names()).toHaveLength(25);
    expect(alerts.showError).toHaveBeenCalledTimes(1);
  });

  it('announces the Refresh button, but not a filter or another page', async () => {
    await grid['nextPage']();
    grid.toggleTagFilter('Donor', true);
    await settle();
    expect(reloading).not.toHaveBeenCalled();
    void grid.doRefresh();
    await settle();
    expect(reloading).toHaveBeenCalledTimes(1);
  });

  describe('while a cell is being edited', () => {
    it('waits until the editor is closed, and leaves the typed text alone', async () => {
      const editor = await edit(0);
      editor.value = 'typed';
      editor.dispatchEvent(new Event('input'));
      showAgain();
      await settle();
      expect(requests()).toHaveLength(1);
      expect(grid['editingValue']()).toBe('typed');

      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle();
      expect(requests()).toHaveLength(2);
      expect(reloading).toHaveBeenCalledTimes(1);
    });

    it('does not show an answer that arrives meanwhile, and then still opens the page that was asked for', async () => {
      const slow = deferred<Page>();
      getAll.mockImplementationOnce(() => slow.promise).mockImplementationOnce(() => slow.promise);
      void grid['nextPage']();
      showAgain(); // asks for the page that is being opened
      await settle();
      const editor = await edit(0);
      editor.value = 'typed';
      editor.dispatchEvent(new Event('input'));
      slow.resolve(pageOf({ startRow: 25, endRow: 50 }));
      await settle();
      expect(names()[0]).toBe('row 1');
      expect(grid['editingValue']()).toBe('typed');

      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle();
      expect(names()[0]).toBe('row 26');
      expect(grid['pageIndex']()).toBe(1);
      expect(requests()).toHaveLength(4);
    });

    it('does not show an answer from before a save, and keeps the undo step', async () => {
      const early = deferred<Page>();
      const before = pageOf({ startRow: 0, endRow: 25 });
      getAll.mockImplementationOnce(() => early.promise);
      showAgain();
      await settle();

      update.mockImplementation((id: string, data: Partial<Row>) => {
        people = people.map((p) => (p.id === id ? { ...p, ...data } : p));
        return Promise.resolve({});
      });
      const editor = await edit(0);
      editor.value = 'renamed';
      editor.dispatchEvent(new Event('input'));
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await settle();
      expect(names()[0]).toBe('renamed');

      const shown: unknown[] = [];
      const setRows = vi.spyOn(grid.store.rows, 'set').mockImplementation((rows) => {
        shown.push(rows[0]?.['name']);
        grid.store.rows.update(() => rows);
      });
      early.resolve(before);
      await settle();
      setRows.mockRestore();
      expect(shown).toEqual(['renamed']);
      expect(names()[0]).toBe('renamed');
      expect(grid.canUndo()).toBe(true);
    });
  });

  describe('ticked rows that no longer exist', () => {
    it('are no longer ticked, also when they were on another page', async () => {
      await tick(0);
      await tick(1);
      await grid['nextPage']();
      await settle();
      await tick(0);
      people = people.filter((p) => p.id !== '2');
      showAgain();
      await settle();
      expect(grid.getSelectedRows().map((row) => row.id)).toEqual(['1', '26']);
      expect(grid['countRowSelected']()).toBe(2);
    });

    it('leave "Select all matching" too', async () => {
      await grid['selectAllMatching']();
      people = people.slice(1);
      showAgain();
      await settle();
      expect(grid['allSelected']()).toBe(true);
      expect(grid['countRowSelected']()).toBe(59);
      expect(grid.allSelectedMatched()).toBe(59);
    });

    it('are told apart from records added meanwhile, which are not ticked', async () => {
      await grid['selectAllMatching']();
      people = [...people, { id: '61', name: 'added by a public form' }];
      showAgain();
      await settle();
      expect(host().textContent).toContain('60 of 61 matching rows are selected.');
    });

    it('stay ticked when the server gave only the first part of the ids', async () => {
      await tick(0);
      await grid['nextPage']();
      await settle();
      getMatchingIds.mockResolvedValue({ ids: ['26'], count: 60, capped: true });
      showAgain();
      await settle();
      expect(grid['countRowSelected']()).toBe(1);
    });

    it('cost no request when nothing is ticked', async () => {
      showAgain();
      await settle();
      expect(getMatchingIds).not.toHaveBeenCalled();
    });
  });

  it('gives the next record opened a previous and next from the rows as they are now', async () => {
    fixture.componentRef.setInput('viewRoute', '/people');
    fixture.componentRef.setInput('disableView', false);
    people = people.slice(0, 3);
    await grid.refresh();
    grid.openEdit('1');
    await settle();
    people = people.filter((p) => p.id !== '2');
    const slow = deferred<Page>();
    getAll.mockImplementationOnce(() => slow.promise);
    showAgain();
    fixture.detectChanges();
    await Promise.resolve();
    grid.openEdit('1'); // before the rows have arrived
    await settle();
    expect(TestBed.inject(RecordNavigationService).adjacentId('/people', '1', 'next')).toBe('3');
  });
});
