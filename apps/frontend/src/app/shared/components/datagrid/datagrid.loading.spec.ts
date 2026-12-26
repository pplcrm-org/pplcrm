import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { ListsService } from '@experiences/lists/services/lists-service';
import { MANY_LISTS, answerWithManyLists } from '@frontend/testing/many-lists';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { SEARCH_TYPING_PAUSE_MS, SearchService } from '../../../services/api/search-service';
import { DataGrid, type DeleteOverrideResult } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { ColumnDef } from './grid-defaults';
import { TagOptionsService } from './services/tag-options.service';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

const COLUMNS: ColumnDef[] = [
  { field: 'name', headerName: 'Name' },
  { field: 'city', headerName: 'City', cellEditorParams: { values: ['Ottawa', 'Toronto'], multiple: true } },
];
const ROWS = ['1', '2', '3'].map((id) => ({ id, name: `Name ${id}` }));
const CONFIG = {
  ...DEFAULT_DATA_GRID_CONFIG,
  messages: {
    ...DEFAULT_DATA_GRID_CONFIG.messages,
    entityNoun: 'person',
    entityNounPlural: 'people',
    exportEntity: 'persons',
  },
};

/** UXC-4, UXC-5, UXC-6, UXC-7 and UXC-10 in REVIEW8.md. */
describe('DataGrid loading, typing and deleting', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let grid: DataGrid<'persons', unknown>;
  const svc = {
    refreshCount: signal(0),
    getAll: vi.fn(),
    getAllArchived: vi.fn(),
    getMatchingIds: vi.fn(),
    deleteMany: vi.fn(),
    abort: vi.fn(),
  };
  const confirm = vi.fn();
  const getTagNames = vi.fn();
  const getLists = vi.fn();

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => (host().textContent ?? '').replace(/\s+/g, ' ');
  const button = (label: string): HTMLButtonElement | undefined =>
    Array.from(host().querySelectorAll('button')).find((b) => (b.textContent ?? '').trim().startsWith(label));
  const requests = (): number => svc.getAll.mock.calls.length;
  const lastRequest = (): unknown => svc.getAll.mock.calls.at(-1)?.[0];

  const settle = async (ms = 0): Promise<void> => {
    for (const wait of [ms, 0, 0]) {
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(wait);
    }
    fixture.detectChanges();
  };

  const create = async (inputs: Record<string, unknown> = {}): Promise<void> => {
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    grid = fixture.componentInstance;
    for (const [name, value] of Object.entries({ colDefs: COLUMNS, disableDelete: false, ...inputs })) {
      fixture.componentRef.setInput(name, value);
    }
    await settle();
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    localStorage.clear();
    svc.getAll.mockResolvedValue({ rows: ROWS, count: 100 });
    svc.deleteMany.mockResolvedValue(true);
    confirm.mockResolvedValue(true);
    getTagNames.mockResolvedValue([]);
    getLists.mockResolvedValue({ rows: [], count: 0 });
    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        { provide: AbstractAPIService, useValue: svc },
        { provide: DATA_GRID_CONFIG, useValue: CONFIG },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: TagOptionsService, useValue: { getTagNames } },
        { provide: ListsService, useValue: { getAll: getLists } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  describe('ticked rows and Delete (UXC-4)', () => {
    const tickAllOnPage = async (): Promise<void> => {
      host().querySelector<HTMLInputElement>('thead input[type="checkbox"]')?.click();
      await settle();
      expect(grid.getCountRowSelected()).toBe(3);
      expect(text()).toContain('3 selected');
    };

    it('unticks the rows once they are deleted', async () => {
      await create();
      await tickAllOnPage();
      grid.doConfirmDelete();
      await settle();
      expect(svc.deleteMany).toHaveBeenCalledExactlyOnceWith(['1', '2', '3']);
      expect(grid.getCountRowSelected()).toBe(0);
      expect(grid.getSelectedRows()).toEqual([]);
      expect(text()).not.toContain('3 selected');
    });

    it('unticks the rows after a failed delete too, because some may be gone', async () => {
      svc.deleteMany.mockResolvedValue(false);
      await create();
      await tickAllOnPage();
      grid.doConfirmDelete();
      await settle();
      expect(grid.getCountRowSelected()).toBe(0);
    });

    it('keeps the rows ticked, and loads nothing, when the delete is cancelled', async () => {
      confirm.mockResolvedValue(false);
      await create();
      await tickAllOnPage();
      const before = requests();
      grid.doConfirmDelete();
      await settle();
      expect(svc.deleteMany).not.toHaveBeenCalled();
      expect(grid.getCountRowSelected()).toBe(3);
      expect(requests()).toBe(before);
    });

    it.each<[DeleteOverrideResult, number]>([
      ['cancelled', 3],
      [true, 0],
    ])('follows a page with its own delete flow that answers %s', async (result, left) => {
      await create({ confirmDeleteOverride: () => Promise.resolve(result) });
      await tickAllOnPage();
      grid.doConfirmDelete();
      await settle();
      expect(grid.getCountRowSelected()).toBe(left);
    });

    it('"Clear selection" unticks rows ticked by hand', async () => {
      await create();
      await tickAllOnPage();
      grid.clearAllSelection();
      expect(grid.hasSelectionState()).toBe(false);
    });
  });

  // A table cell is as wide as all the columns together, so on a phone the middle of it is out of view.
  describe('messages about the whole list', () => {
    const NONE = { rows: [], count: 0 };
    it.each<[string, () => unknown, Record<string, unknown>]>([
      ['No people yet', () => svc.getAll.mockResolvedValue(NONE), {}],
      ['No people match your filters', () => svc.getAll.mockResolvedValue(NONE), { limitToTags: ['vip'] }],
      ['We couldn’t load your people', () => svc.getAll.mockRejectedValue(new Error('offline')), {}],
      ['End of list · 3 people', () => svc.getAll.mockResolvedValue({ rows: ROWS, count: 3 }), {}],
    ])('shows "%s" beside the table, where it stays in view', async (message, answer, inputs) => {
      answer();
      await create(inputs);
      const table = host().querySelector('table');
      expect((table?.textContent ?? '').replace(/\s+/g, ' ')).not.toContain(message);
      const beside = Array.from(table?.parentElement?.querySelectorAll(':scope > .sticky.left-0') ?? []);
      expect(beside.map((el) => (el.textContent ?? '').replace(/\s+/g, ' ')).join()).toContain(message);
    });
  });

  // UX-08. An empty search result read "No people yet" and offered to add the first one.
  describe('a list with no rows says why', () => {
    const NONE = { rows: [], count: 0 };
    beforeEach(() => svc.getAll.mockResolvedValue(NONE));

    it('names the search that matched nobody, and clears it', async () => {
      await create({ addRoute: 'add' });
      TestBed.inject(SearchService).doSearchImmediate('Zzzz');
      await settle();
      expect(text()).toContain('No people match “Zzzz”');
      expect(text()).not.toContain('No people yet');

      svc.getAll.mockResolvedValue({ rows: ROWS, count: 3 });
      button('Clear search')?.click();
      await settle();
      expect(text()).toContain('Name 1');
      expect(TestBed.inject(SearchService).typedText()).toBe('');
    });

    it('mentions the filters too when both are on', async () => {
      await create();
      grid.toggleTagFilter('donor', true);
      TestBed.inject(SearchService).doSearchImmediate('zzzz');
      await settle();
      expect(text()).toContain('No people match “zzzz” and your filters');
      expect(button('Clear search and filters')).toBeDefined();
    });

    it('does not say the workspace has no people when one list has no members', async () => {
      await create({ listId: '7', addRoute: 'add' });
      expect(text()).toContain('No people in this list');
      expect(text()).not.toContain('No people yet');
      expect(host().querySelector('pc-empty-state button')).toBeNull();
    });

    it('offers to add the first person when there are none', async () => {
      await create({ addRoute: 'add' });
      expect(text()).toContain('No people yet');
      expect(host().querySelector('pc-empty-state button')?.textContent).toContain('New person');
    });

    it('offers a CSV import beside it, and only where the page can import', async () => {
      await create({ addRoute: 'add', disableImport: false });
      const imported = vi.fn();
      grid.importCSV.subscribe(imported);
      const buttons = (): (string | undefined)[] =>
        Array.from(host().querySelectorAll('pc-empty-state button')).map((b) => b.textContent?.trim());
      expect(buttons()).toEqual(['New person', 'Import CSV']);

      host().querySelectorAll<HTMLButtonElement>('pc-empty-state button')[1]?.click();
      expect(imported).toHaveBeenCalledTimes(1);

      fixture.componentRef.setInput('disableImport', true);
      await settle();
      expect(buttons()).toEqual(['New person']);
    });
  });

  describe('a load that fails (UXC-5)', () => {
    it('says so instead of "No people yet", and shows the rows after Try again', async () => {
      svc.getAll.mockRejectedValue(new Error('offline'));
      await create({ addRoute: 'add', title: 'People' });
      expect(text()).toContain('We couldn’t load your people');
      expect(text()).not.toContain('No people yet');
      expect(text()).not.toContain('0 total');

      svc.getAll.mockResolvedValue({ rows: ROWS, count: 3 });
      button('Try again')?.click();
      await settle();
      expect(text()).toContain('Name 1');
      expect(text()).not.toContain('We couldn’t load your people');
    });

    it('does not blame the filters', async () => {
      await create();
      svc.getAll.mockResolvedValue({ rows: [], count: 0 });
      grid.toggleTagFilter('donor', true);
      await settle();
      expect(text()).toContain('No people match your filters');
      svc.getAll.mockRejectedValue(new Error('offline'));
      grid.toggleTagFilter('vip', true);
      await settle();
      expect(text()).toContain('We couldn’t load your people');
      expect(text()).not.toContain('No people match your filters');
    });

    it('keeps earlier rows on screen, and an empty workspace still reads "No people yet"', async () => {
      await create();
      svc.getAll.mockRejectedValue(new Error('offline'));
      await grid.refresh();
      await settle();
      expect(text()).toContain('Name 1');
      expect(text()).not.toContain('We couldn’t load your people');
      svc.getAll.mockResolvedValue({ rows: [], count: 0 });
      await grid.refresh();
      await settle();
      expect(text()).toContain('No people yet');
    });
  });

  describe('typing in a column filter (UXC-6)', () => {
    const type = async (value: string): Promise<void> => {
      for (let end = 1; end <= value.length; end++) {
        grid.onHeaderFilterInput('name', value.slice(0, end));
        await settle(50);
      }
    };

    it('sends one request, with the whole text, 300 ms after the last key', async () => {
      await create();
      const before = requests();
      await type('johnson');
      await settle(200);
      expect(requests()).toBe(before);
      await settle(100);
      expect(requests()).toBe(before + 1);
      expect(lastRequest()).toMatchObject({ filterModel: { name: { op: 'contains', value: 'johnson' } }, startRow: 0 });
    });

    it('a cleared filter is sent at once, and the typed text is never sent', async () => {
      await create();
      const before = requests();
      await type('jo');
      grid.clearHeaderFilter('name');
      await settle();
      expect(lastRequest()).toMatchObject({ filterModel: {} });
      await settle(1000);
      expect(requests()).toBe(before + 1);
    });

    it('a page turn before the request is sent opens the first page of the new result', async () => {
      await create();
      const before = requests();
      await type('jo');
      await grid['nextPage']();
      await settle(1000);
      expect(requests()).toBe(before + 1);
      expect(lastRequest()).toMatchObject({ filterModel: { name: { value: 'jo' } }, startRow: 0 });
    });

    it('sends nothing after the grid is gone', async () => {
      await create();
      const before = requests();
      await type('jo');
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests()).toBe(before);
    });
  });

  describe('several values in a column filter (UXC-7)', () => {
    it('are sent as a list', async () => {
      await create();
      grid.onToggleFilterOption('city', 'Ottawa', true);
      grid.onToggleFilterOption('city', 'Toronto', true);
      await settle();
      expect(lastRequest()).toMatchObject({ filterModel: { city: { op: 'in', value: ['Ottawa', 'Toronto'] } } });
    });

    it('survive opening and applying the filter panel', async () => {
      await create();
      grid.onToggleFilterOption('city', 'Ottawa', true);
      grid.onToggleFilterOption('city', 'Toronto', true);
      grid.filter();
      grid['applyPanelFilters']();
      await settle();
      expect(lastRequest()).toMatchObject({ filterModel: { city: { op: 'in', value: ['Ottawa', 'Toronto'] } } });
    });
  });

  describe('the first request for rows (UXC-10)', () => {
    it('does not wait for tag, issue or list names, and holds the saved and preset filters', async () => {
      const never = new Promise<never>(() => undefined);
      getTagNames.mockReturnValue(never);
      getLists.mockReturnValue(never);
      localStorage.setItem(
        `pcdg:${window.location.pathname}`,
        JSON.stringify({ filters: { name: { op: 'startsWith', value: 'A' } }, sorting: [{ id: 'name', desc: true }] }),
      );
      await create({ limitToTags: ['donor'] });
      expect(requests()).toBe(1);
      expect(lastRequest()).toMatchObject({
        tags: ['donor'],
        filterModel: { name: { op: 'startsWith', value: 'A' } },
        sortModel: [{ colId: 'name', sort: 'desc' }],
      });
      expect(text()).toContain('Name 1');
    });

    // frontend2-1: the defaults were saved over the stored layout before it reached the table.
    it('keeps the saved hidden columns, widths and pins, on screen and in storage', async () => {
      const key = `pcdg:${window.location.pathname}`;
      const layout = {
        visibility: { city: false },
        sizing: { name: 300, gone: 120 },
        pinning: { left: ['name', 'gone'], right: [] },
      };
      localStorage.setItem(key, JSON.stringify(layout));
      await create({ colDefs: [...COLUMNS, { field: 'notes', headerName: 'Notes', hide: true }] });

      // `gone` is not a column of this grid; `notes` was added since the layout was saved.
      const visibility = { name: true, city: false, notes: false };
      const sizing = { name: 300 };
      const pinning = { left: ['name'], right: [] };
      expect(host().querySelector('th[data-col-id="city"]')).toBeNull();
      expect(host().querySelector('th[data-col-id="notes"]')).toBeNull();
      expect(host().querySelector<HTMLElement>('th[data-col-id="name"]')?.style.width).toBe('300px');
      expect(grid.tsTable?.getState()).toMatchObject({
        columnVisibility: visibility,
        columnSizing: sizing,
        columnPinning: pinning,
      });
      expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toMatchObject({ visibility, sizing, pinning });
    });

    it('fills the pickers when the names arrive', async () => {
      getTagNames.mockImplementation((type: string) => Promise.resolve([`one ${type}`]));
      getLists.mockResolvedValue({ rows: [{ id: '9', name: 'Hosts', object: 'people' }], count: 1 });
      await create();
      expect(grid.allAvailableTags()).toEqual(['one tag']);
      expect(grid.allAvailableIssues()).toEqual(['one issue']);
      expect(grid.listOptions()).toEqual([{ value: '9', label: 'Hosts' }]);
    });

    it('is the only one when a search is already typed', async () => {
      TestBed.inject(SearchService).doSearch('ada');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(SEARCH_TYPING_PAUSE_MS);
      TestBed.tick();
      await create();
      expect(requests()).toBe(1);
      expect(lastRequest()).toMatchObject({ searchStr: 'ada' });
    });
  });

  // P1:FE-4. The pickers asked for the first 100 or 200 lists, and the others could not be chosen.
  it('offers every list of the workspace in the Lists filter', async () => {
    getLists.mockImplementation(answerWithManyLists);
    await create();
    expect(grid['availableLists']()).toHaveLength(MANY_LISTS);
  });
});
