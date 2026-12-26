import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { DataGridToolbarComponent } from './datagrid-toolbar';
import { DataGrid } from '../datagrid';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Renders the real toolbar template against a stand-in grid. State members are plain functions
 * (the template only calls them); action members are spies. `over` replaces any member.
 */
function makeGrid(over: Record<string, unknown> = {}) {
  const base = {
    // actions
    doAdd: vi.fn(),
    doClone: vi.fn(),
    doConfirmDelete: vi.fn(),
    doConfirmExport: vi.fn(),
    doConfirmMerge: vi.fn(),
    doImportCSV: vi.fn(),
    doRefresh: vi.fn().mockResolvedValue(undefined),
    undo: vi.fn(),
    redo: vi.fn(),
    filter: vi.fn(),
    openAdvancedFilterBuilder: vi.fn(),
    toggleArchiveModePublic: vi.fn(),
    showAllColsPublic: vi.fn(),
    hideAllColsPublic: vi.fn(),
    resetAllWidthsPublic: vi.fn(),
    toggleColPublic: vi.fn(),
    // state
    config: { exportOnServer: false },
    entityNoun: 'person',
    entityNounPlural: 'people',
    canAdd: () => true,
    canDelete: () => true,
    canEditRows: () => true,
    canExport: () => true,
    canImport: () => true,
    canMerge: () => true,
    plusIcon: () => 'add-home',
    disableRefresh: () => false,
    isRefreshing: () => false,
    hasSelectionState: () => false,
    hasSingleSelection: () => false,
    getCountRowSelected: () => 0,
    canUndo: () => false,
    canRedo: () => false,
    allowFilter: () => false,
    showNarrowTypeFilter: () => false,
    showTagFilter: () => false,
    showIssueFilter: () => false,
    showListFilter: () => false,
    showQueryBuilder: () => false,
    showColumnsButton: () => true,
    showArchiveIcon: () => false,
    archiveIcon: () => 'archive-box',
    archiveTip: () => 'Show archived',
    archiveModeState: () => false,
    anyFilterActive: () => false,
    hasActiveFilters: () => false,
    hasActiveAdvancedFilters: () => false,
    showFiltersState: () => false,
    showAdvancedFilterBuilder: () => false,
    selectedNarrowType: () => null,
    selectedTags: () => [],
    selectedIssues: () => [],
    selectedListId: () => null,
    availableLists: () => [],
    totalCountAll: () => 0,
    getColDefsForToolbar: () => [
      { field: 'firstName', headerName: 'First name' },
      { field: 'email', headerName: 'Email' },
    ],
    getColVisibilityMap: () => ({}),
  };
  return { ...base, ...over };
}

describe('DataGridToolbarComponent (rendered)', () => {
  let fixture: ComponentFixture<DataGridToolbarComponent>;
  let grid: ReturnType<typeof makeGrid>;

  function render(over: Record<string, unknown> = {}): void {
    grid = makeGrid(over);
    TestBed.configureTestingModule({
      imports: [DataGridToolbarComponent],
      providers: [{ provide: DataGrid, useValue: grid }],
    });
    fixture = TestBed.createComponent(DataGridToolbarComponent);
    fixture.detectChanges();
  }

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  /** The two template roots: the icon row shown below lg and the group shown at lg+. */
  const mobile = (): HTMLElement => root().querySelector(':scope > ul') as HTMLElement;
  const desktop = (): HTMLElement => root().querySelector(':scope > div') as HTMLElement;
  const tool = (scope: HTMLElement, tip: string): HTMLElement | null =>
    scope.querySelector<HTMLElement>(`pc-grid-tool-btn li[data-tip="${tip}"]`);
  /** A menu row or button whose visible text contains `text`. */
  const row = (scope: HTMLElement, text: string): HTMLElement | undefined =>
    Array.from(scope.querySelectorAll<HTMLElement>('a, button')).find((el) => el.textContent?.includes(text));

  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => vi.restoreAllMocks());

  it('offers a "New {noun}" button only when the grid has an add route, and adds once per click', () => {
    render();
    const button = row(desktop(), 'New person');
    expect(button).toBeDefined();
    button?.click();
    expect(grid.doAdd).toHaveBeenCalledTimes(1);

    TestBed.resetTestingModule();
    render({ canAdd: () => false });
    expect(row(desktop(), 'New person')).toBeUndefined();
    expect(row(mobile(), 'New person')).toBeUndefined();
    tool(mobile(), 'New person')?.click();
    expect(grid.doAdd).not.toHaveBeenCalled();
  });

  it('lists Import and Export according to the disable flags, labels Export with the count, and fires each once', () => {
    render({ totalCountAll: () => 5012, anyFilterActive: () => true });
    expect(row(desktop(), 'Import from CSV')).toBeDefined();
    const exportRow = row(desktop(), 'Export 5,012 matching people');
    expect(exportRow).toBeDefined();

    row(desktop(), 'Import from CSV')?.click();
    exportRow?.click();
    expect(grid.doImportCSV).toHaveBeenCalledTimes(1);
    expect(grid.doConfirmExport).toHaveBeenCalledTimes(1);

    TestBed.resetTestingModule();
    render({ canImport: () => false, totalCountAll: () => 1 });
    expect(row(desktop(), 'Import from CSV')).toBeUndefined();
    expect(row(desktop(), 'Export 1 person')).toBeDefined();

    TestBed.resetTestingModule();
    render({ canExport: () => false });
    expect(row(desktop(), 'Import from CSV')).toBeDefined();
    expect(row(desktop(), 'Export')).toBeUndefined();

    TestBed.resetTestingModule();
    render({ canImport: () => false, canExport: () => false });
    expect(row(desktop(), 'Import from CSV')).toBeUndefined();
    expect(row(desktop(), 'Export')).toBeUndefined();
    expect(row(mobile(), 'Import CSV')).toBeUndefined();
    expect(row(mobile(), 'Export CSV')).toBeUndefined();
  });

  it('keeps Delete inert until rows are selected, then deletes once per click', () => {
    render();
    tool(mobile(), 'Delete selected row(s)')?.click();
    expect(grid.doConfirmDelete).not.toHaveBeenCalled();
    expect(mobile().textContent).toContain('Select rows to delete first');

    TestBed.resetTestingModule();
    render({ hasSelectionState: () => true });
    expect(mobile().textContent).not.toContain('Select rows to delete first');
    tool(mobile(), 'Delete selected row(s)')?.click();
    expect(grid.doConfirmDelete).toHaveBeenCalledTimes(1);
    row(mobile(), 'Delete selected')?.click();
    expect(grid.doConfirmDelete).toHaveBeenCalledTimes(2);

    TestBed.resetTestingModule();
    render({ canDelete: () => false, hasSelectionState: () => true });
    expect(row(mobile(), 'Delete selected')).toBeUndefined();
    tool(mobile(), 'Delete selected row(s)')?.click();
    expect(grid.doConfirmDelete).not.toHaveBeenCalled();
  });

  it('shows the selected count and what is needed for Merge and Clone, and acts once when allowed', () => {
    render({ getCountRowSelected: () => 1, hasSingleSelection: () => true });
    expect(mobile().textContent).toContain('Select exactly 2 rows to merge. 1 selected');
    expect(mobile().textContent).not.toContain('Select exactly one row to clone');
    row(mobile(), 'Clone')?.click();
    expect(grid.doClone).toHaveBeenCalledTimes(1);

    TestBed.resetTestingModule();
    render({ getCountRowSelected: () => 3 });
    expect(mobile().textContent).toContain('Select exactly 2 rows to merge. 3 selected');
    expect(mobile().textContent).toContain('Select exactly one row to clone');

    TestBed.resetTestingModule();
    render({ getCountRowSelected: () => 2 });
    expect(mobile().textContent).not.toContain('Select exactly 2 rows to merge');
    row(mobile(), 'Merge')?.click();
    expect(grid.doConfirmMerge).toHaveBeenCalledTimes(1);

    TestBed.resetTestingModule();
    render({ canMerge: () => false, canAdd: () => false });
    expect(row(mobile(), 'Merge')).toBeUndefined();
    expect(row(mobile(), 'Clone')).toBeUndefined();
  });

  it('runs Undo, Redo and Refresh once when available and ignores clicks when they are not', () => {
    render({ canUndo: () => true, canRedo: () => true });
    tool(desktop(), 'Undo')?.click();
    tool(desktop(), 'Redo')?.click();
    tool(desktop(), 'Refresh the grid')?.click();
    expect(grid.undo).toHaveBeenCalledTimes(1);
    expect(grid.redo).toHaveBeenCalledTimes(1);
    expect(grid.doRefresh).toHaveBeenCalledTimes(1);

    TestBed.resetTestingModule();
    render({ isRefreshing: () => true });
    tool(desktop(), 'Undo')?.click();
    tool(desktop(), 'Redo')?.click();
    tool(desktop(), 'Refresh the grid')?.click();
    expect(grid.undo).not.toHaveBeenCalled();
    expect(grid.redo).not.toHaveBeenCalled();
    expect(grid.doRefresh).not.toHaveBeenCalled();
  });

  it('shows the filter and archive buttons only when enabled and runs each once', () => {
    render({ allowFilter: () => true, showArchiveIcon: () => true });
    tool(desktop(), 'Advanced filters')?.click();
    tool(desktop(), 'Show archived')?.click();
    expect(grid.filter).toHaveBeenCalledTimes(1);
    expect(grid.toggleArchiveModePublic).toHaveBeenCalledTimes(1);
    expect(row(mobile(), 'Show archived')).toBeDefined();

    TestBed.resetTestingModule();
    render();
    expect(row(mobile(), 'Show archived')).toBeUndefined();
    expect(row(mobile(), 'Advanced filter')).toBeUndefined();
  });

  it('wires the column picker: bulk actions and per-column checkboxes reach the grid', () => {
    render();
    const picker = desktop().querySelector('pc-dg-columns-dropdown') as HTMLElement;
    expect(picker.textContent).toContain('First name');
    expect(picker.textContent).toContain('Email');

    row(picker, 'Show all')?.click();
    row(picker, 'Hide all')?.click();
    row(picker, 'Reset widths')?.click();
    expect(grid.showAllColsPublic).toHaveBeenCalledTimes(1);
    expect(grid.hideAllColsPublic).toHaveBeenCalledTimes(1);
    expect(grid.resetAllWidthsPublic).toHaveBeenCalledTimes(1);

    const box = picker.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement;
    box.click(); // checked by default (not in the hidden map) -> unchecking hides it
    expect(grid.toggleColPublic).toHaveBeenCalledWith('firstName', false);
    expect(grid.toggleColPublic).toHaveBeenCalledTimes(1);
  });
});
