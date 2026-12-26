import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TagPaletteService } from '@experiences/tags/ui/tag-palette.service';
import { SearchService } from '@frontend/services/api/search-service';
import { ConfirmDialogService } from '@frontend/services/shared-dialog.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DataGrid } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { ColumnDef } from './grid-defaults';
import { writeControls } from '../../../testing/write-controls';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

type Request = { startRow?: number; endRow?: number; searchStr?: string; advancedFilterModel?: unknown };

const COLUMNS: ColumnDef[] = [
  { field: 'name', headerName: 'Name', editable: true },
  { field: 'receipt', headerName: 'Receipt', sortable: false },
];
/** 30 rows on two pages of 25. */
const ALL = Array.from({ length: 30 }, (_, i) => ({ id: `${i + 1}`, name: `row ${i + 1}` }));
const MATCHES_NOTHING = 'zzz';

describe('DataGrid: filters and bulk actions', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let grid: DataGrid<'persons', unknown>;
  const alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn(), showWarn: vi.fn() };
  const dialogs = { confirm: vi.fn(), choose: vi.fn() };
  const getAll = vi.fn();
  const merge = vi.fn();
  const getById = vi.fn();
  const canWrite = signal(true);

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  };
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const textOf = (node: Element): string => (node.textContent ?? '').replace(/\s+/g, ' ').trim();
  const button = (label: string): HTMLButtonElement | undefined =>
    [...el().querySelectorAll('button')].find((b) => textOf(b) === label);
  const press = async (label: string): Promise<void> => {
    const found = button(label);
    if (!found) throw new Error(`no button "${label}"`);
    found.click();
    await settle();
  };
  const tick = async (row: number): Promise<void> => {
    el().querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]')[row]?.click();
    await settle();
  };
  /** Buttons of the query builder's window: the "+ Add filter" box has its own Apply and Cancel. */
  const pressInBuilder = async (label: string): Promise<void> => {
    const found = [...el().querySelectorAll('pc-modal-shell button')].find((b) => textOf(b) === label);
    if (!(found instanceof HTMLButtonElement)) throw new Error(`no builder button "${label}"`);
    found.click();
    await settle();
    expect(grid.showAdvancedFilterBuilder(), 'the builder closes').toBe(false);
  };
  const lastRequest = (): Request => getAll.mock.calls.at(-1)?.[0] as Request;
  const typeRule = async (value: string): Promise<void> => {
    const box = el().querySelector<HTMLInputElement>('pc-query-builder input[type=text]');
    if (!box) throw new Error('no rule input');
    box.value = value;
    box.dispatchEvent(new Event('input'));
    await settle();
  };

  beforeEach(async () => {
    localStorage.clear();
    vi.clearAllMocks();
    canWrite.set(true);
    getById.mockImplementation((id: string) => Promise.resolve(ALL.find((row) => row.id === id)));
    getAll.mockImplementation((o: Request) => {
      const rows = o.searchStr === MATCHES_NOTHING ? [] : ALL;
      return Promise.resolve({ rows: rows.slice(o.startRow ?? 0, o.endRow ?? rows.length), count: rows.length });
    });
    TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        {
          provide: AbstractAPIService,
          useValue: {
            refreshCount: signal(0),
            getAll,
            abort: vi.fn(),
            merge,
            getById,
          },
        },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagsService, useValue: { getAll: () => Promise.resolve({ rows: [], count: 0 }) } },
        { provide: TagPaletteService, useValue: { ensurePalette: vi.fn(), colorFor: () => null } },
        { provide: AlertService, useValue: alerts },
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: ConfirmDialogService, useValue: dialogs },
      ],
    });
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    grid = fixture.componentInstance;
    fixture.componentRef.setInput('colDefs', COLUMNS);
    fixture.componentRef.setInput('addRoute', '/people/add');
    fixture.componentRef.setInput('disableMerge', false);
    await settle();
  });

  afterEach(() => localStorage.clear());

  describe('for a Viewer', () => {
    it('has no selection, no write controls, and no cell that can be edited', async () => {
      expect(el().querySelector('tbody input[type=checkbox]')).not.toBeNull();
      expect(writeControls(el()).length).toBeGreaterThan(0);
      const cell = () => el().querySelector<HTMLElement>('tbody td[data-col-id="name"]');
      const openCell = async () => {
        cell()?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await settle();
        return el().querySelector('tbody td[data-col-id="name"] input');
      };

      canWrite.set(false);
      await settle();
      expect(el().textContent).toContain('row 1');
      expect(el().querySelector('tbody input[type=checkbox]')).toBeNull();
      expect(writeControls(el())).toEqual([]);
      expect(await openCell()).toBeNull();

      canWrite.set(true);
      await settle();
      expect(await openCell()).not.toBeNull();
    });
  });

  describe('the advanced query builder', () => {
    it('control: Apply sends the rule with the next request', async () => {
      grid.openAdvancedFilterBuilder();
      await settle();
      await typeRule('ali');
      await pressInBuilder('Apply');
      expect(lastRequest().advancedFilterModel).toBeDefined();
    });

    it('a rule typed and then cancelled is not used by the next page', async () => {
      grid.openAdvancedFilterBuilder();
      await settle();
      await typeRule('ali');
      await pressInBuilder('Cancel');
      await grid['nextPage']();
      await settle();
      expect(lastRequest()).toMatchObject({ startRow: 25 });
      expect(lastRequest().advancedFilterModel).toBeUndefined();
    });

    it('a rule typed and then cancelled is not shown as an active filter', async () => {
      grid.openAdvancedFilterBuilder();
      await settle();
      await typeRule('ali');
      await pressInBuilder('Cancel');
      expect(grid.filterChips().map((chip) => chip.label)).toEqual([]);
    });

    it('an applied rule stays in force when its removal is cancelled', async () => {
      grid.openAdvancedFilterBuilder();
      await settle();
      await typeRule('ali');
      await pressInBuilder('Apply');
      grid.openAdvancedFilterBuilder();
      await settle();
      el().querySelector<HTMLButtonElement>('pc-query-builder button[title="Remove condition"]')?.click();
      await settle();
      await pressInBuilder('Cancel');
      await grid['nextPage']();
      await settle();
      expect(lastRequest().advancedFilterModel).toBeDefined();
    });
  });

  describe('no rows', () => {
    it('control: a tag filter that matches nothing offers to clear the filters', async () => {
      getAll.mockResolvedValue({ rows: [], count: 0 });
      grid.toggleTagFilter('donor', true);
      await settle();
      expect(textOf(el())).toContain('No records match your filters');
    });

    it('a search that matches nothing says that nothing matches, not that nothing exists', async () => {
      TestBed.inject(SearchService).doSearchImmediate(MATCHES_NOTHING);
      await settle();
      expect(lastRequest().searchStr, 'control: the search was sent').toBe(MATCHES_NOTHING);
      expect(textOf(el())).not.toContain('Nothing here yet');
      expect(textOf(el())).toContain('No records match “zzz”');

      await press('Clear search');
      expect(lastRequest().searchStr ?? '').toBe('');
      expect(textOf(el())).toContain('row 1');
    });

    it('a page without records and without a filter says that nothing exists', async () => {
      getAll.mockResolvedValue({ rows: [], count: 0 });
      await grid['loadPage'](0);
      await settle();
      expect(textOf(el())).toContain('Nothing here yet');
      expect(textOf(el())).not.toMatch(/No records match/);
    });
  });

  describe('a column that cannot be sorted', () => {
    const heading = (col: string): HTMLElement => {
      const th = el().querySelector<HTMLElement>(`th[data-col-id="${col}"]`);
      if (!th) throw new Error(`no heading ${col}`);
      return th;
    };
    const openMenu = async (col: string): Promise<string> => {
      heading(col).querySelector<HTMLElement>('[data-column-menu] button')?.click();
      await settle();
      return textOf(heading(col));
    };

    it('shows its heading as plain text and offers no sort in its menu', async () => {
      const requests = getAll.mock.calls.length;
      const label = heading('receipt').querySelector<HTMLElement>('[data-header-label]');
      expect(label?.textContent?.trim()).toBe('Receipt');
      label?.click();
      await settle();
      expect(grid.sorting()).toEqual([]);
      expect(getAll).toHaveBeenCalledTimes(requests);
      expect(await openMenu('receipt')).not.toContain('Sort');
    });

    it('control: the other column sorts', async () => {
      expect(await openMenu('name')).toContain('Sort asc');
      heading('name').querySelector<HTMLElement>('[data-header-label]')?.click();
      await settle();
      expect(grid.sorting()).toHaveLength(1);
    });
  });

  describe('Merge asks which record to keep', () => {
    const offered = (): string[] =>
      (dialogs.choose.mock.calls.at(-1)?.[0] as { choices: { label: string }[] }).choices.map((c) => c.label);

    it('control: by name, for two rows of one page', async () => {
      await tick(0);
      await tick(1);
      await press('Merge');
      expect(offered().join()).toContain('row 1 (Keep');
      expect(offered().join()).toContain('row 2 (Keep');
    });

    it('by name, for two rows of different pages', async () => {
      await tick(0);
      await grid['nextPage']();
      await settle();
      await tick(0);
      await press('Merge');
      expect(offered().join()).toContain('row 26 (Keep');
      expect(offered().join()).toContain('row 1 (Keep');
    });

    it('does not ask when the row of the other page cannot be read', async () => {
      getById.mockRejectedValue(new Error('Failed to fetch'));
      await tick(0);
      await grid['nextPage']();
      await settle();
      await tick(0);
      await press('Merge');
      expect(dialogs.choose).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledTimes(1);
    });
  });
});
