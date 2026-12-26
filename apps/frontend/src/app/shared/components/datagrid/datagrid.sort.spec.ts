import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataGrid } from './datagrid';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import { TagOptionsService } from './services/tag-options.service';
import type { ColumnDef } from './grid-defaults';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

type SortEntry = { id: string; desc: boolean };
type RequestOptions = {
  startRow?: number;
  sortModel?: Array<{ colId: string; sort: string }>;
};

/** The grid's non-public members these tests call or read. */
type GridInternals = {
  pageIndex: () => number;
  nextPage: () => Promise<void>;
  selectAllMatching: () => Promise<void>;
};

const ROWS = [
  { id: '1', name: 'Alice', city: 'Ottawa' },
  { id: '2', name: 'Bob', city: 'Toronto' },
];
const TOTAL = 60;

const page = () => ({ rows: ROWS.map((r) => ({ ...r })), count: TOTAL });

class MockGridSvc {
  /** Requests whose answer has not arrived yet. Only filled when the server is the slow one. */
  private held: Array<() => void> = [];

  constructor(private readonly slow: boolean) {}

  refreshCount = signal(0);
  getAll = vi.fn().mockImplementation(() => {
    if (!this.slow) return Promise.resolve(page());
    return new Promise((resolve) => this.held.push(() => resolve(page())));
  });
  getAllArchived = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  getMatchingIds = vi.fn().mockResolvedValue({ ids: ['1', '2'], count: 2, capped: false });
  abort = vi.fn();
  update = vi.fn().mockResolvedValue(undefined);

  /** Deliver every answer still on its way. */
  answerHeld() {
    for (const answer of this.held.splice(0)) answer();
  }
}

/** The key the grid saves its state under: `pcdg:` plus the page's path. */
const storageKey = () => `pcdg:${window.location.pathname}`;

// UXC-3 (REVIEW8.md / REVIEW10.md). The sort used to be held in two places: a click wrote the grid
// component's own signals, and requests read the store's copy first, which only the localStorage
// restore and undo ever wrote. Every test here clicks the real column header.
//
// Both answer timings matter. The restore runs again in an effect, and whether that effect ran
// before or after the first answer used to decide which of two failures the user got: after a slow
// answer (a real network) requests kept the saved sort whatever was clicked; after an instant one
// the saved sort was lost.
const TIMINGS = [
  { timing: 'answers arrive after the page has rendered', slow: true },
  { timing: 'answers arrive at once', slow: false },
];

describe.each(TIMINGS)('DataGrid sort: header clicks, restore and persistence ($timing)', ({ slow }) => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let svc: MockGridSvc;

  const colDefs: ColumnDef[] = [
    { field: 'name', headerName: 'Name', editable: true },
    { field: 'city', headerName: 'City' },
  ];

  beforeEach(async () => {
    localStorage.clear();
    svc = new MockGridSvc(slow);
    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        { provide: AbstractAPIService, useValue: svc },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  /** Let pending promises finish and run the effects and the template they cause to change. */
  const settle = async () => {
    await runPending();
    svc.answerHeld();
    await runPending();
  };
  const runPending = async () => {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  };

  const openGrid = async () => {
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', colDefs);
    await settle();
  };

  /** Leave the page and open it again; only localStorage carries over, as in a browser reload. */
  const reloadPage = async () => {
    fixture.destroy();
    svc.getAll.mockClear();
    await openGrid();
  };

  const saveSort = (sorting: SortEntry[]) => localStorage.setItem(storageKey(), JSON.stringify({ sorting }));
  const savedSort = (): unknown =>
    (JSON.parse(localStorage.getItem(storageKey()) ?? '{}') as { sorting?: unknown }).sorting;

  const component = () => fixture.componentInstance;
  const internals = () => component() as unknown as GridInternals;
  const host = () => fixture.nativeElement as HTMLElement;

  const header = (col: string): HTMLElement => {
    const th = host().querySelector<HTMLElement>(`th[data-col-id="${col}"]`);
    if (!th) throw new Error(`No header rendered for ${col}`);
    return th;
  };
  const clickHeader = async (col: string, init: MouseEventInit = {}) => {
    const label = header(col).querySelector<HTMLElement>('[data-header-label]');
    if (!label) throw new Error(`No header label rendered for ${col}`);
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
    await settle();
  };
  const clickMenuItem = async (col: string, text: string) => {
    header(col).querySelector<HTMLElement>('[data-column-menu] button')?.click();
    await settle();
    const item = Array.from(header(col).querySelectorAll<HTMLElement>('button')).find(
      (a) => a.textContent?.trim() === text,
    );
    if (!item) throw new Error(`No "${text}" menu item for ${col}`);
    item.click();
    await settle();
  };
  const ariaSort = (col: string) => header(col).getAttribute('aria-sort');
  const sentSorts = () => svc.getAll.mock.calls.map((c) => (c[0] as RequestOptions).sortModel);
  const lastOptions = () => svc.getAll.mock.calls.at(-1)?.[0] as RequestOptions;

  it('control: with nothing saved, a click sorts by that column with one request', async () => {
    await openGrid();
    svc.getAll.mockClear();

    await clickHeader('city');

    expect(sentSorts()).toEqual([[{ colId: 'city', sort: 'asc' }]]);
    expect(ariaSort('city')).toBe('ascending');
  });

  describe('after a saved sort was restored', () => {
    it('the first request and the header both show the saved sort', async () => {
      saveSort([{ id: 'name', desc: true }]);
      await openGrid();

      expect(sentSorts()).toEqual([[{ colId: 'name', sort: 'desc' }]]);
      expect(ariaSort('name')).toBe('descending');
      expect(ariaSort('city')).toBe('none');
    });

    it('a click on another header sorts by that column, with one request', async () => {
      saveSort([{ id: 'name', desc: true }]);
      await openGrid();
      svc.getAll.mockClear();

      await clickHeader('city');

      expect(sentSorts()).toEqual([[{ colId: 'city', sort: 'asc' }]]);
      expect(ariaSort('city')).toBe('ascending');
      expect(ariaSort('name')).toBe('none');
      expect(savedSort()).toEqual([{ id: 'city', desc: false }]);
    });

    it('a click on the sorted header continues from the saved direction', async () => {
      saveSort([{ id: 'name', desc: false }]);
      await openGrid();
      svc.getAll.mockClear();

      await clickHeader('name');

      expect(sentSorts()).toEqual([[{ colId: 'name', sort: 'desc' }]]);
      expect(ariaSort('name')).toBe('descending');
    });

    it('"Clear sort" in the column menu clears the request, the header and the saved state', async () => {
      saveSort([{ id: 'name', desc: true }]);
      await openGrid();
      svc.getAll.mockClear();

      await clickMenuItem('name', 'Clear sort');

      expect(sentSorts()).toEqual([[]]);
      expect(ariaSort('name')).toBe('none');
      expect(savedSort()).toEqual([]);

      await reloadPage();
      expect(sentSorts()).toEqual([[]]);
      expect(ariaSort('name')).toBe('none');
    });
  });

  it('a clicked sort is saved, is there after a reload, and can then be replaced by a click', async () => {
    await openGrid();
    await clickHeader('name');
    expect(savedSort()).toEqual([{ id: 'name', desc: false }]);

    await reloadPage();
    expect(sentSorts()).toEqual([[{ colId: 'name', sort: 'asc' }]]);
    expect(ariaSort('name')).toBe('ascending');

    await clickHeader('city');
    expect(lastOptions().sortModel).toEqual([{ colId: 'city', sort: 'asc' }]);

    await reloadPage();
    expect(sentSorts()).toEqual([[{ colId: 'city', sort: 'asc' }]]);
    expect(ariaSort('city')).toBe('ascending');
    expect(ariaSort('name')).toBe('none');
  });

  it('three clicks on one header go ascending, descending, unsorted, with one request each', async () => {
    await openGrid();
    svc.getAll.mockClear();

    await clickHeader('name');
    expect(ariaSort('name')).toBe('ascending');
    await clickHeader('name');
    expect(ariaSort('name')).toBe('descending');
    await clickHeader('name');
    expect(ariaSort('name')).toBe('none');

    expect(sentSorts()).toEqual([[{ colId: 'name', sort: 'asc' }], [{ colId: 'name', sort: 'desc' }], []]);
    expect(savedSort()).toEqual([]);
  });

  it('shift-click adds a second sort column, and both survive the load and a reload', async () => {
    await openGrid();
    await clickHeader('name');
    svc.getAll.mockClear();

    await clickHeader('city', { shiftKey: true });

    const both = [
      { colId: 'name', sort: 'asc' },
      { colId: 'city', sort: 'asc' },
    ];
    expect(sentSorts()).toEqual([both]);
    expect(ariaSort('name')).toBe('ascending');
    expect(ariaSort('city')).toBe('ascending');

    await reloadPage();
    expect(sentSorts()).toEqual([both]);
    expect(ariaSort('name')).toBe('ascending');
    expect(ariaSort('city')).toBe('ascending');
  });

  it('a sort click goes to the first page, and later page turns keep the clicked sort', async () => {
    saveSort([{ id: 'name', desc: true }]);
    await openGrid();
    void internals().nextPage();
    await settle();
    expect(internals().pageIndex()).toBe(1);

    await clickHeader('city');
    expect(lastOptions()).toMatchObject({ startRow: 0, sortModel: [{ colId: 'city', sort: 'asc' }] });
    expect(internals().pageIndex()).toBe(0);

    void internals().nextPage();
    await settle();
    expect(lastOptions()).toMatchObject({ startRow: 25, sortModel: [{ colId: 'city', sort: 'asc' }] });
  });

  it('"select all matching" and a saved list definition use the clicked sort', async () => {
    saveSort([{ id: 'name', desc: true }]);
    await openGrid();
    expect(component().getDefinition()?.sortModel).toEqual([{ colId: 'name', sort: 'desc' }]);

    await clickHeader('city');
    await internals().selectAllMatching();

    const expected = [{ colId: 'city', sort: 'asc' }];
    expect((svc.getMatchingIds.mock.calls.at(-1)?.[0] as RequestOptions).sortModel).toEqual(expected);
    expect(component().getDefinition()?.sortModel).toEqual(expected);
  });

  // frontend-b-10: undo changes the edited value only. It used to put back the earlier sort as well.
  it('undo and redo after a later sort change keep the later sort, and reload the page', async () => {
    await openGrid();
    await clickHeader('name');
    component().updateEditedRowInCaches('1', 'name', 'Alicia', 'Alice');
    await settle();
    await clickHeader('city');
    svc.getAll.mockClear();

    await component().undoMgr.undo();
    await settle();
    expect(svc.update).toHaveBeenLastCalledWith('1', { name: 'Alice' });
    await component().undoMgr.redo();
    await settle();
    expect(svc.update).toHaveBeenLastCalledWith('1', { name: 'Alicia' });

    const later = [{ colId: 'city', sort: 'asc' }];
    expect(sentSorts()).toEqual([later, later]);
    expect(ariaSort('city')).toBe('ascending');
    expect(ariaSort('name')).toBe('none');
    expect(savedSort()).toEqual([{ id: 'city', desc: false }]);
  });
});
