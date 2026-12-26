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
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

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
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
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
    // One Filter sub-menu per column header that offers one. One menu is open at a time.
    const triggers = Array.from(host().querySelectorAll<HTMLElement>('thead [data-column-menu] > button'));
    expect(triggers.length).toBeGreaterThan(3);
    const withFilter = triggers.filter((trigger) => {
      trigger.click();
      fixture.detectChanges();
      const labels = Array.from(host().querySelectorAll('thead [data-column-menu] summary'));
      return labels.some((label) => (label.textContent ?? '').includes('Filter'));
    });
    expect(withFilter).toHaveLength(3);
  });

  it('starts a new rule on a column the rule builder offers', async () => {
    const grid = await create(PEOPLE_FILTER_FIELDS);
    grid.openAdvancedFilterBuilder();
    expect(grid.advFilter.draftRoot().rules).toMatchObject([{ field: 'name', op: 'contains' }]);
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

  describe('a column that counts something', () => {
    const COUNTS: GridFilterFields = {
      fields: { name: { kind: 'number', menus: ['columns'] }, notes: { kind: 'text', menus: ['columns'] } },
      boundaryMaps: false,
    };
    const numberInput = (selector: string): HTMLInputElement | null =>
      host().querySelector<HTMLInputElement>(`${selector}[type="number"]`);

    it('takes a whole number and an operator, and will not apply anything else', async () => {
      const grid = await create(COUNTS);
      grid.selectAddFilterField('name');
      fixture.detectChanges();
      expect(grid.addFilterOperators().map((op) => op.label)).toEqual(['equals', 'more than', 'fewer than', 'none']);
      expect(numberInput('details input')).not.toBeNull();

      const requests = getAll.mock.calls.length;
      for (const value of ['', 'many', '-1', '2.5']) {
        grid.addFilterValue.set(value);
        expect(grid.addFilterReady(), value).toBe(false);
        grid.applyAddFilter();
      }
      expect(getAll.mock.calls).toHaveLength(requests);

      grid.addFilterOp.set('gt');
      grid.addFilterValue.set('3');
      grid.applyAddFilter();
      await settle();
      expect(lastRequest()['filterModel']).toMatchObject({ name: { op: 'gt', value: '3' } });
      expect(grid['filterChips']().map((chip) => chip.label)).toEqual(['Name: more than 3']);
    });

    it('can ask for none, which needs no number', async () => {
      const grid = await create(COUNTS);
      grid.selectAddFilterField('name');
      grid.addFilterOp.set('isEmpty');
      grid.applyAddFilter();
      await settle();
      expect(lastRequest()['filterModel']).toMatchObject({ name: { op: 'isEmpty', value: '' } });
      expect(grid['filterChips']().map((chip) => chip.label)).toEqual(['Name: none']);
    });

    it('matches the exact number typed in the column header menu', async () => {
      const grid = await create(COUNTS);
      host().querySelector<HTMLElement>('thead th[data-col-id="name"] [data-column-menu] > button')?.click();
      fixture.detectChanges();
      expect(numberInput('thead input')).not.toBeNull();
      // A typed filter is sent when typing pauses, so wait for the request.
      const sends = (model: Record<string, unknown>) =>
        vi.waitFor(() => expect(lastRequest()['filterModel']).toEqual(model));
      grid.onHeaderFilterInput('name', '12');
      await sends({ name: { type: 'text', op: 'equals', value: '12' } });
      grid.onHeaderFilterInput('name', '1.5');
      await sends({});
      grid.onHeaderFilterInput('notes', '12');
      await sends({ notes: { type: 'text', op: 'contains', value: '12' } });
    });

    it('takes a number in the filter panel, and leaves out an entry that is not one', async () => {
      const grid = await create(COUNTS);
      grid.filter();
      fixture.detectChanges();
      expect(numberInput('pc-dg-filter-panel input')).not.toBeNull();
      grid['onPanelOpChange']('name', 'lt');
      grid['onPanelValueChange']('name', 'many');
      grid['applyPanelFilters']();
      expect(grid['filterValues']()).toEqual({});
      grid['onPanelValueChange']('name', '4');
      grid['applyPanelFilters']();
      expect(grid['filterValues']()).toEqual({ name: { op: 'lt', value: '4' } });
    });
  });

  it.each([true, false])('links the filter panel to the query builder only where there is one (%s)', async (shown) => {
    const grid = await create(PEOPLE_FILTER_FIELDS);
    fixture.componentRef.setInput('showQueryBuilder', shown);
    grid.filter();
    fixture.detectChanges();
    const panel = host().querySelector('pc-dg-filter-panel');
    expect(panel?.textContent?.includes('Advanced query builder')).toBe(shown);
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
