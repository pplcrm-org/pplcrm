import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TagPaletteService } from '@experiences/tags/ui/tag-palette.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DataGrid } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { ColumnDef } from './grid-defaults';

const COLUMNS: ColumnDef[] = [
  { field: 'name', headerName: 'Name' },
  { field: 'tags', headerName: 'Tags', tagColumn: true },
];
/** 30 rows on two pages of 25. */
const ALL = Array.from({ length: 30 }, (_, i) => ({ id: `${i + 1}`, name: `row ${i + 1}`, tags: [] }));

describe('DataGrid bulk actions', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let grid: DataGrid<'persons', unknown>;
  const alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() };
  const attachTagToMany = vi.fn();
  const getById = vi.fn();
  const getTags = vi.fn();
  const names = (...tags: string[]) => ({ rows: tags.map((name) => ({ name })), count: tags.length });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
    fixture.detectChanges();
  };
  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const tick = async (row: number): Promise<void> => {
    el().querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]')[row]?.click();
    await settle();
  };

  beforeEach(async () => {
    localStorage.clear();
    vi.clearAllMocks();
    attachTagToMany.mockReset().mockResolvedValue(undefined);
    getById.mockReset();
    getTags.mockReset().mockResolvedValue(names('Donor'));
    TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: {} },
        {
          provide: AbstractAPIService,
          useValue: {
            refreshCount: signal(0),
            getAll: (o: { startRow?: number; endRow?: number }) =>
              Promise.resolve({ rows: ALL.slice(o.startRow ?? 0, o.endRow ?? ALL.length), count: ALL.length }),
            abort: vi.fn(),
            attachTagToMany,
            supportsTags: true,
            getById,
          },
        },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagsService, useValue: { getAll: getTags } },
        { provide: TagPaletteService, useValue: { ensurePalette: vi.fn(), colorFor: () => null } },
        { provide: AlertService, useValue: alerts },
      ],
    });
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    grid = fixture.componentInstance;
    fixture.componentRef.setInput('colDefs', COLUMNS);
    fixture.componentRef.setInput('addRoute', '/people/add');
    await settle();
  });

  afterEach(() => localStorage.clear());

  // F4:GRID-5.
  it('offers a tag made by "Add tag" in the Tags filter', async () => {
    const offered = (): (string | undefined)[] =>
      [...el().querySelectorAll('pc-dg-filter-chips pc-multiselect-filter .label-text')].map((e) =>
        e.textContent?.trim(),
      );
    expect(offered()).toContain('Donor');

    await tick(0);
    grid.openBulkTag();
    grid.bulkTagValue.set('Zebra');
    getTags.mockResolvedValue(names('Donor', 'Zebra'));
    await grid.applyBulkTag();
    await settle();

    expect(offered()).toContain('Zebra');
  });

  // UX-01. On Companies the button reported success and nothing was saved.
  it('offers "Add tag" only for records that can carry tags', async () => {
    const labels = (): string[] =>
      [...el().querySelectorAll('pc-dg-bulk-bar button')].map((b) => b.textContent?.trim() ?? '');
    await tick(0);
    expect(labels()).toContain('Add tag');

    Object.assign(TestBed.inject(AbstractAPIService), { supportsTags: false });
    await tick(1);
    expect(labels()).toContain('Export');
    expect(labels()).not.toContain('Add tag');
  });

  // UX-02. "Add to list" and "Remove from list" are such actions.
  it('gives an action of the page the ids of every ticked row, also of another page', async () => {
    const run = vi.fn();
    fixture.componentRef.setInput('bulkActions', [{ id: 'x', label: 'Add to list', icon: 'queue-list', run }]);
    await tick(0);
    grid.selectedIdSet.update((ids) => new Set([...ids, 'elsewhere']));
    await settle();
    const button = [...el().querySelectorAll<HTMLButtonElement>('pc-dg-bulk-bar button')].find(
      (b) => b.textContent?.trim() === 'Add to list',
    );
    button?.click();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toHaveLength(2);
    expect(run.mock.calls[0]?.[0]).toContain('elsewhere');
  });

  // F4:GRID-6.
  describe('Clone', () => {
    const cloned = (navigate: { mock: { calls: unknown[][] } }): unknown =>
      (navigate.mock.calls.at(-1)?.[1] as { state?: { cloneData?: unknown } } | undefined)?.state?.cloneData;

    it('opens the add page with the ticked row', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await tick(1);
      grid.doClone();
      await settle();
      expect(cloned(navigate)).toMatchObject({ id: '2', name: 'row 2' });
      expect(getById).not.toHaveBeenCalled();
    });

    it('works when the ticked row is on another page', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      getById.mockImplementation((id: string) => Promise.resolve(ALL.find((row) => row.id === id)));
      await tick(1);
      await grid.nextPage();
      await settle();
      grid.doClone();
      await settle();
      expect(cloned(navigate)).toMatchObject({ id: '2', name: 'row 2' });
    });

    it('says so when that row cannot be read', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      getById.mockRejectedValue(new Error('offline'));
      await tick(1);
      await grid.nextPage();
      await settle();
      grid.doClone();
      await settle();
      expect(navigate).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledWith('We couldn’t read the selected row. Try again.');
    });
  });
});
