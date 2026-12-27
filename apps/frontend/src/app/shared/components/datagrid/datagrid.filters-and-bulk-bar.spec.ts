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
  const deleteMany = vi.fn();
  const queueExport = vi.fn();
  const getById = vi.fn();
  const getMatchingIds = vi.fn();
  const canWrite = signal(true);
  const api: Record<string, unknown> = {
    refreshCount: signal(0),
    getAll,
    abort: vi.fn(),
    mergePersons: merge,
    deleteMany,
    queueExport,
    getById,
    getMatchingIds,
  };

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
  const ticked = (): string[] => grid.getSelectedRows().map((row) => row.id);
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
        { provide: AbstractAPIService, useValue: api },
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

  describe('Merge', () => {
    /** Chooses the record to keep the way the dialog does: by the choice with its name on it. */
    const keep = (name: string): void => {
      dialogs.choose.mockImplementation((question: { choices: { label: string; value: unknown }[] }) =>
        Promise.resolve(question.choices.find((choice) => choice.label.startsWith(`${name} (Keep`))?.value),
      );
    };
    const mergeRowsOneAndTwo = async (): Promise<void> => {
      await tick(0);
      await tick(1);
      await press('Merge');
    };

    afterEach(() => {
      for (const method of ['mergeCompanies', 'mergeHouseholds']) delete api[method];
      api['mergePersons'] = merge;
    });

    it.each([
      ['row 1', 'mergePersons', ['1', '2']],
      ['row 2', 'mergePersons', ['2', '1']],
      ['row 2', 'mergeCompanies', ['2', '1']],
      ['row 2', 'mergeHouseholds', ['2', '1']],
    ])('keeps %s when that is the choice, once, and shows the rows again (%s)', async (name, method, sent) => {
      delete api['mergePersons'];
      api[method] = merge;
      keep(name);
      dialogs.confirm.mockResolvedValue(true);
      getAll.mockClear();
      await mergeRowsOneAndTwo();
      expect(merge.mock.calls).toEqual([sent]);
      expect(alerts.showSuccess).toHaveBeenCalledWith(`Merged into "${name}"`);
      expect(ticked()).toEqual([]);
      expect(getAll).toHaveBeenCalled();
    });

    it.each([
      ['which one to keep', (): unknown => dialogs.choose.mockResolvedValue(null)],
      ['if they are sure', (): unknown => (keep('row 1'), dialogs.confirm.mockResolvedValue(false))],
    ])('merges nothing when the question %s is closed', async (_question, close) => {
      close();
      await mergeRowsOneAndTwo();
      expect(merge).not.toHaveBeenCalled();
      expect(ticked()).toEqual(['1', '2']);
    });

    it('says why and leaves both rows ticked when the server refuses', async () => {
      vi.spyOn(console, 'error').mockImplementation((): void => undefined);
      keep('row 1');
      dialogs.confirm.mockResolvedValue(true);
      merge.mockRejectedValueOnce(new Error('offline'));
      await mergeRowsOneAndTwo();
      expect(alerts.showError).toHaveBeenCalledTimes(1);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(ticked()).toEqual(['1', '2']);
    });
  });

  describe('Delete', () => {
    const deleteRowsOneAndTwo = async (): Promise<void> => {
      await tick(0);
      await tick(1);
      await press('Delete 2 rows');
    };
    beforeEach(() => {
      dialogs.confirm.mockResolvedValue(true);
      deleteMany.mockReset().mockResolvedValue(true);
      fixture.componentRef.setInput('disableDelete', false);
    });

    it('asks first, sends the ticked ids once, says how many, and shows the rows again', async () => {
      getAll.mockClear();
      await deleteRowsOneAndTwo();
      expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete 2 rows?' }));
      expect(deleteMany.mock.calls).toEqual([[['1', '2']]]);
      expect(alerts.showSuccess).toHaveBeenCalledWith('Deleted 2 rows.');
      expect(ticked()).toEqual([]);
      expect(getAll).toHaveBeenCalledTimes(1);
    });

    it('sends nothing and leaves the rows ticked when the question is refused', async () => {
      dialogs.confirm.mockResolvedValue(false);
      await deleteRowsOneAndTwo();
      expect(deleteMany).not.toHaveBeenCalled();
      expect(ticked()).toEqual(['1', '2']);
    });

    it('deletes none of the rows when a built-in one is among them', async () => {
      grid.rows.update((rows) => rows.map((row) => (row['id'] === '2' ? { ...row, deletable: false } : row)));
      await settle();
      await deleteRowsOneAndTwo();
      expect(deleteMany).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledWith(DEFAULT_DATA_GRID_CONFIG.messages.deleteSystemValues);
      expect(ticked()).toEqual(['1', '2']);
    });

    it('does not say that they are gone when the server deleted only some, and shows the rows again', async () => {
      deleteMany.mockResolvedValue(false);
      getAll.mockClear();
      await deleteRowsOneAndTwo();
      expect(alerts.showError).toHaveBeenCalledWith(DEFAULT_DATA_GRID_CONFIG.messages.deleteFailed);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(getAll).toHaveBeenCalledTimes(1);
      expect(ticked()).toEqual([]);
    });

    // Records without a bulk delete (companies, lists, tags) are deleted one by one. When one is refused, the others
    // are gone.
    it('shows the rows again when one deletion was refused after others went through', async () => {
      deleteMany.mockRejectedValue(new Error('This list is used by a newsletter.'));
      await tick(0);
      await tick(1);
      getAll.mockClear();
      await grid['confirmDelete']().catch(() => undefined);
      await settle();
      expect(deleteMany).toHaveBeenCalledTimes(1);
      expect(getAll).toHaveBeenCalledTimes(1);
    });

    it('says which deletion was refused, does not say that the rows are gone, and leaves none ticked', async () => {
      deleteMany.mockRejectedValue(new Error('This list is used by a newsletter.'));
      await deleteRowsOneAndTwo();
      expect(alerts.showError.mock.calls).toEqual([['This list is used by a newsletter.']]);
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(ticked()).toEqual([]);
    });

    // The people and household pages ask their own question first.
    it.each([
      ['cancelled', 0, ['1', '2'], 0],
      [true, 0, [], 1],
      [false, 1, [], 1],
    ])('when the page itself answered %s, sends %i requests', async (answer, requests, left, reloads) => {
      const own = vi.fn().mockResolvedValue(answer);
      fixture.componentRef.setInput('confirmDeleteOverride', own);
      getAll.mockClear();
      await deleteRowsOneAndTwo();
      expect(own.mock.calls[0]?.[0]).toMatchObject([{ id: '1' }, { id: '2' }]);
      expect(deleteMany).toHaveBeenCalledTimes(requests);
      expect(ticked()).toEqual(left);
      expect(getAll).toHaveBeenCalledTimes(reloads);
    });
  });

  it('names how many rows are ticked, not how many match, when the server gave only some of the ids', async () => {
    getMatchingIds.mockResolvedValue({ ids: ['1', '2', '3'], count: 30, capped: true });
    await grid['selectAllMatching']();
    await settle();
    expect(ticked()).toEqual(['1', '2', '3']);
    expect(alerts.showWarn).toHaveBeenCalledWith(expect.stringContaining('first 3 of 30'));
    expect(textOf(el())).toContain('The first 3 of 30 matching rows are selected');
    expect(alerts.showInfo).not.toHaveBeenCalled();
  });

  describe('Export of a list with more rows than are on screen', () => {
    const exportWith = async (answer: 'all' | 'displayed'): Promise<void> => {
      dialogs.choose.mockResolvedValue(answer);
      grid.doConfirmExport();
      await settle();
    };

    it('of all rows sends the search, filters and order in force, and no page', async () => {
      queueExport.mockResolvedValue({});
      TestBed.inject(SearchService).doSearchImmediate('smith');
      await settle();
      grid.selectedTags.set(['Donor']);
      grid.filterValues.set({ name: { op: 'contains', value: 'row' } });
      grid.sorting.set([{ id: 'name', desc: true }]);
      await grid.loadPage(0);
      await settle();
      await exportWith('all');
      expect(queueExport).toHaveBeenCalledTimes(1);
      const { options } = queueExport.mock.calls[0]?.[0] as { options: Record<string, unknown> };
      const { startRow, endRow, ...asked } = lastRequest() as Record<string, unknown>;
      expect([startRow, endRow]).toEqual([0, 25]);
      expect(options).toMatchObject(asked);
      expect(options).toMatchObject({
        searchStr: 'smith',
        tags: ['Donor'],
        sortModel: [{ colId: 'name', sort: 'desc' }],
      });
      expect(options['endRow']).toBeUndefined();
      expect(alerts.showSuccess).toHaveBeenCalledTimes(1);
    });

    it('of the displayed rows queues nothing', async () => {
      await exportWith('displayed');
      expect(queueExport).not.toHaveBeenCalled();
    });

    it('does not say that it is on its way when the server refuses it', async () => {
      queueExport.mockRejectedValueOnce(new Error('offline'));
      await exportWith('all');
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledWith(DEFAULT_DATA_GRID_CONFIG.messages.exportFailed);
    });
  });
});
