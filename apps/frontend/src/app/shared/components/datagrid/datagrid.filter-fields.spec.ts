import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import type { GridFilterFields } from '@common';
import { PEOPLE_FILTER_FIELDS, SUPPORT_LEVEL_LABELS } from '@common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DataGrid } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { ColumnDef } from './grid-defaults';
import { TagOptionsService } from './services/tag-options.service';

/** A page that declares its filter columns offers only those, in every menu and from saved state. */
describe('DataGrid with declared filter columns', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let getAll: ReturnType<typeof vi.fn>;

  const colDefs: ColumnDef[] = [
    { field: 'seat_status', headerName: 'In your riding' },
    { field: 'name', headerName: 'Name' },
    { field: 'support_level', headerName: 'Support' },
    { field: 'notes', headerName: 'Notes' },
    { field: 'tags', headerName: 'Tags', tagColumn: true, cellEditorParams: { values: ['donor', 'vip'] } },
  ];
  const storageKey = `pcdg:${window.location.pathname}`;

  async function create(filterFields: GridFilterFields | null): Promise<DataGrid<'persons', unknown>> {
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', colDefs);
    fixture.componentRef.setInput('filterFields', filterFields);
    await settle();
    return fixture.componentInstance;
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  }

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const lastRequest = (): Record<string, unknown> => getAll.mock.calls.at(-1)?.[0] as Record<string, unknown>;
  const options = (select: Element | null): string[] =>
    Array.from(select?.querySelectorAll('option') ?? []).map((option) => (option.textContent ?? '').trim());

  beforeEach(async () => {
    localStorage.clear();
    getAll = vi.fn().mockResolvedValue({ rows: [{ id: '1', name: 'Ada' }], count: 1 });
    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: {} },
        { provide: AbstractAPIService, useValue: { refreshCount: signal(0), getAll, abort: vi.fn() } },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();
  });

  afterEach(() => localStorage.clear());

  it('offers only the declared columns in each menu', async () => {
    const grid = await create(PEOPLE_FILTER_FIELDS);
    expect(grid.addFilterFields().map((f) => f.field)).toEqual(['name', 'support_level']);
    expect(grid['panelFields']()).toEqual(['name', 'support_level', 'tags']);
    expect(grid['advancedFilterFields']().map((f) => f.name)).toEqual(['name', 'support_level', 'notes', 'tags']);
    // One Filter sub-menu per column header that offers one.
    const filterMenus = Array.from(host().querySelectorAll('thead li.dropdown-right > label')).filter((label) =>
      (label.textContent ?? '').includes('Filter'),
    );
    expect(filterMenus).toHaveLength(3);
  });

  it('starts a new rule on a column the rule builder offers', async () => {
    const grid = await create(PEOPLE_FILTER_FIELDS);
    grid.openAdvancedFilterBuilder();
    expect(grid.advFilterRoot().rules).toMatchObject([{ field: 'name', op: 'contains' }]);
  });

  it('still offers every column on a page that declares none', async () => {
    const grid = await create(null);
    expect(grid.addFilterFields().map((f) => f.field)).toEqual(['seat_status', 'name', 'support_level', 'notes']);
    expect(grid['panelFields']()).toEqual(['seat_status', 'name', 'support_level', 'notes', 'tags']);
  });

  it('picks a fixed-set value from a select, sends the stored value and shows its label', async () => {
    const grid = await create(PEOPLE_FILTER_FIELDS);
    grid.selectAddFilterField('support_level');
    fixture.detectChanges();
    const valueSelect = host().querySelector('select[aria-label="Value"]');
    expect(options(valueSelect).slice(1)).toEqual(Object.values(SUPPORT_LEVEL_LABELS));
    expect(grid.addFilterOperators().map((op) => op.label)).toEqual(['is', 'is set, but not', 'is set', 'is not set']);

    grid.addFilterValue.set('leaning_against');
    grid.applyAddFilter();
    await settle();
    expect(lastRequest()['filterModel']).toMatchObject({ support_level: { op: 'equals', value: 'leaning_against' } });
    expect(grid['filterChips']().map((chip) => chip.label)).toEqual(['Support: is Leaning against']);
  });

  it('filters by one tag from the header menu', async () => {
    const grid = await create(PEOPLE_FILTER_FIELDS);
    grid.onHeaderFilterChoice('tags', 'vip');
    await settle();
    expect(lastRequest()['filterModel']).toMatchObject({ tags: { op: 'equals', value: 'vip' } });
    grid.onHeaderFilterChoice('tags', '');
    await settle();
    expect(lastRequest()['filterModel']).toEqual({});
  });

  it('sends "does not contain" from the rule builder so that rows with no value match', async () => {
    const grid = await create(PEOPLE_FILTER_FIELDS);
    const rule = (field: string, op: string, value: string) => ({ kind: 'rule' as const, id: field, field, op, value });
    grid.advFilterRoot.set({
      kind: 'group',
      id: 'root',
      conjunction: 'AND',
      rules: [rule('name', 'notContains', 'Ada'), rule('support_level', 'notEquals', 'strong')],
    });
    expect(grid.buildAdvancedFilterModel()?.rules).toMatchObject([
      {
        kind: 'group',
        conjunction: 'OR',
        rules: [
          { op: 'notContains', value: 'Ada' },
          { field: 'name', op: 'isEmpty' },
        ],
      },
      // "is set, but not" leaves out people with no value.
      { kind: 'rule', field: 'support_level', op: 'notEquals' },
    ]);
  });

  describe('saved filters', () => {
    const saved = {
      seat_status: { op: 'contains', value: 'in' },
      notes: { op: 'contains', value: 'fair' },
      support_level: { op: 'contains', value: 'str' },
      tags: { op: 'in', value: ['donor', 'vip'] },
      name: { op: 'startsWith', value: 'A' },
    };

    it('are dropped when the page no longer offers them, and the others kept', async () => {
      localStorage.setItem(storageKey, JSON.stringify({ filters: saved }));
      const grid = await create(PEOPLE_FILTER_FIELDS);
      expect(grid['filterValues']()).toEqual({ name: saved.name });
      expect(lastRequest()['filterModel']).toMatchObject({ name: { op: 'startsWith', value: 'A' } });
      expect(Object.keys(lastRequest()['filterModel'] as object)).toEqual(['name']);
      expect(grid['filterChips']().map((chip) => chip.label)).toEqual(['Name: starts with A']);
      expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}').filters).toEqual({ name: saved.name });
    });

    it('are all restored on a page that declares no columns', async () => {
      localStorage.setItem(storageKey, JSON.stringify({ filters: saved }));
      const grid = await create(null);
      expect(Object.keys(grid['filterValues']())).toEqual(Object.keys(saved));
    });
  });
});
