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
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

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
  const detachTagFromMany = vi.fn();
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
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        {
          provide: AbstractAPIService,
          useValue: {
            refreshCount: signal(0),
            getAll: (o: { startRow?: number; endRow?: number }) =>
              Promise.resolve({ rows: ALL.slice(o.startRow ?? 0, o.endRow ?? ALL.length), count: ALL.length }),
            abort: vi.fn(),
            attachTagToMany,
            detachTagFromMany,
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

  describe('the bulk tag box', () => {
    const buttons = () => [...el().querySelectorAll<HTMLButtonElement>('pc-dg-bulk-bar button')];
    const press = async (label: string): Promise<void> => {
      const found = buttons().find((b) => b.textContent?.trim() === label);
      if (!found) throw new Error(`no button "${label}"`);
      found.click();
      await settle();
    };
    const type = async (text: string): Promise<void> => {
      const box = el().querySelector<HTMLInputElement>('pc-dg-bulk-bar input');
      if (!box) throw new Error('no tag box');
      box.value = text;
      box.dispatchEvent(new Event('input'));
      await settle();
    };
    const offered = (): (string | undefined)[] =>
      [...el().querySelectorAll('pc-dg-bulk-bar li')].map((li) => li.textContent?.trim());

    beforeEach(async () => {
      grid.allAvailableTags.set(['donor', 'volunteer', 'volunteer captain']);
      detachTagFromMany.mockReset().mockResolvedValue(1);
      await tick(0);
      await tick(1);
    });

    // UX-37. A typing mistake made a second tag.
    it('offers the existing tags that contain the typed text, and adds the chosen one', async () => {
      await press('Add tag');
      expect(offered()).toEqual([]);
      await type('Vol');
      expect(offered()).toEqual(['volunteer', 'volunteer captain']);
      await press('volunteer');
      expect(offered()).toEqual([]);
      await press('Add');
      expect(attachTagToMany).toHaveBeenCalledExactlyOnceWith(['1', '2'], 'volunteer', 'tag');
    });

    it('removes a tag from the ticked rows and says how many had it', async () => {
      await press('Remove tag');
      await type('don');
      await press('donor');
      await press('Remove');
      expect(detachTagFromMany).toHaveBeenCalledExactlyOnceWith(['1', '2'], 'donor', 'tag');
      expect(attachTagToMany).not.toHaveBeenCalled();
      expect(alerts.showSuccess).toHaveBeenCalledWith('Removed donor from 1 row.');
      expect(el().querySelector('pc-dg-bulk-bar input'), 'the box closes').toBeNull();
    });

    it('does not report a removal when no ticked row had the tag', async () => {
      detachTagFromMany.mockResolvedValue(0);
      await press('Remove tag');
      await type('dnor');
      await press('Remove');
      expect(alerts.showSuccess).not.toHaveBeenCalled();
      expect(alerts.showInfo).toHaveBeenCalledWith('No selected row has the tag "dnor".');
    });
  });

  // UX-60. The heading could be moved only by dragging it.
  it('moves a column with its menu, past a hidden column, and remembers it', async () => {
    fixture.destroy();
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', [
      { field: 'name', headerName: 'Name' },
      { field: 'notes', headerName: 'Notes', hide: true },
      { field: 'email', headerName: 'Email' },
    ]);
    await settle();
    const order = () => [...el().querySelectorAll('th[data-col-id]')].map((th) => th.getAttribute('data-col-id'));
    const item = (col: string, label: string) =>
      [...el().querySelectorAll<HTMLButtonElement>(`th[data-col-id="${col}"] [data-column-menu] li button`)].find(
        (b) => b.textContent?.trim() === label,
      );
    expect(order()).toEqual(['name', 'email']);

    el().querySelector<HTMLElement>('th[data-col-id="email"] [data-column-menu] button')?.click();
    await settle();
    expect(item('email', 'Move right')?.disabled).toBe(true);
    item('email', 'Move left')?.click();
    await settle();
    expect(order()).toEqual(['email', 'name']);
    expect(item('email', 'Move left')?.disabled).toBe(true);

    item('email', 'Move right')?.click();
    await settle();
    expect(order()).toEqual(['name', 'email']);
    item('email', 'Move left')?.click();
    await settle();

    fixture.destroy();
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', [
      { field: 'name', headerName: 'Name' },
      { field: 'email', headerName: 'Email' },
    ]);
    await settle();
    expect(order()).toEqual(['email', 'name']);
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
