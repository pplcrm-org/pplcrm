import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataGrid } from './datagrid';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { RecordNavigationService } from '../../../services/record-navigation.service';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import { TagOptionsService } from './services/tag-options.service';
import type { ColumnDef } from './grid-defaults';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

const ROWS = [
  { id: '1', name: 'Alice', city: 'Ottawa', notes: 'first' },
  { id: '2', name: 'Bob', city: 'Toronto', notes: 'second' },
];

class MockGridSvc {
  refreshCount = signal(0);
  getAll = vi.fn().mockImplementation(() => Promise.resolve({ rows: ROWS.map((r) => ({ ...r })), count: 2 }));
  getAllArchived = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  getMatchingIds = vi.fn().mockResolvedValue({ ids: ['1', '2'], count: 2, capped: false });
  abort = vi.fn();
  update = vi.fn().mockResolvedValue(undefined);
}

/**
 * Keyboard use of the grid (A11Y-1). jsdom does not turn Enter on a link or button into a click the
 * way a browser does, so these tests check that the control is a native, focusable one and then
 * click it. Keys the grid handles itself are sent as real key events.
 */
describe('DataGrid keyboard use', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let svc: MockGridSvc;

  const doorCols: ColumnDef[] = [
    { field: 'name', headerName: 'Name', doorColumn: true },
    { field: 'city', headerName: 'City', editable: true },
    { field: 'notes', headerName: 'Notes' },
  ];

  beforeEach(async () => {
    localStorage.clear();
    svc = new MockGridSvc();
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
    fixture.nativeElement.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  };

  const openGrid = async (colDefs: ColumnDef[], inputs: Record<string, unknown> = {}) => {
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    document.body.appendChild(fixture.nativeElement); // focus only works on attached elements
    fixture.componentRef.setInput('colDefs', colDefs);
    fixture.componentRef.setInput('disableView', false);
    fixture.componentRef.setInput('viewRoute', '/people');
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await settle();
  };

  const host = () => fixture.nativeElement as HTMLElement;
  const find = (selector: string): HTMLElement => {
    const el = host().querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Nothing rendered for ${selector}`);
    return el;
  };
  const cell = (rowId: string, col: string) => find(`tr[data-row-id="${rowId}"] td[data-col-id="${col}"]`);
  const link = (rowId: string) => find(`tr[data-row-id="${rowId}"] a[data-record-link]`);
  const press = async (key: string) => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await settle();
  };
  /** Clicks like a browser's Enter on a link would; returns whether the grid stopped the page load. */
  const click = (el: HTMLElement): boolean => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('sorts from a focusable button in the column header', async () => {
    await openGrid(doorCols);
    const label = find('th[data-col-id="city"] [data-header-label]');
    expect(label).toBeInstanceOf(HTMLButtonElement);

    label.focus();
    expect(document.activeElement).toBe(label);
    label.click();
    await settle();

    expect(find('th[data-col-id="city"]').getAttribute('aria-sort')).toBe('ascending');
  });

  it('keeps column menu items out of the Tab order until the menu is opened', async () => {
    await openGrid(doorCols);
    const menu = () => find('th[data-col-id="city"] [data-column-menu]');
    const trigger = menu().querySelector('button');
    expect(menu().querySelectorAll('button, input, select, [tabindex="0"]')).toHaveLength(1);

    trigger?.focus();
    await settle();
    expect(menu().querySelector('ul')).toBeNull();

    trigger?.click();
    await settle();
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    const item = Array.from(menu().querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sort desc');
    item?.focus();
    expect(document.activeElement).toBe(item);

    await press('Escape');
    expect(menu().querySelector('ul')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('gives each row a link to its record, which opens it once and hands over the record list', async () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const setContext = vi.spyOn(TestBed.inject(RecordNavigationService), 'setContext');
    await openGrid(doorCols);

    expect(link('2').getAttribute('href')).toBe('/people/2');
    link('2').focus();
    expect(document.activeElement).toBe(link('2'));

    expect(click(link('2'))).toBe(true);
    await settle();

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(['/people', '2']);
    expect(setContext).toHaveBeenCalledWith('/people', ['1', '2'], 2);
  });

  it('leaves a Ctrl or Cmd click to the browser, so the record opens in a new tab only', async () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await openGrid(doorCols);

    let prevented = true;
    link('2').addEventListener('click', (e) => {
      prevented = e.defaultPrevented;
      e.preventDefault();
    });
    link('2').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));

    expect(prevented).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('uses the link in the selection column when no column is the record link', async () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await openGrid([{ field: 'name', headerName: 'Name' }]);

    expect(link('1').getAttribute('aria-label')).toBe('Open detail');
    expect(link('1').getAttribute('href')).toBe('/people/1');
    click(link('1'));

    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('renders no working link when the grid opens no records', async () => {
    await openGrid(doorCols, { disableView: true });
    expect(host().querySelectorAll('tbody a[href]')).toHaveLength(0);
  });

  it('has one tab stop among the cells, and it follows the arrow keys', async () => {
    await openGrid(doorCols);
    const stops = () => Array.from(host().querySelectorAll('tbody td[tabindex="0"]'));
    expect(stops()).toEqual([cell('1', 'city')]);

    cell('1', 'city').focus();
    await press('ArrowDown');
    expect(document.activeElement).toBe(cell('2', 'city'));
    expect(stops()).toEqual([cell('2', 'city')]);

    await press('ArrowLeft');
    expect(document.activeElement).toBe(link('2'));
    await press('ArrowUp');
    expect(document.activeElement).toBe(link('1'));
  });

  it('edits a cell with Enter, saves with Enter, and keeps focus on the cell', async () => {
    await openGrid(doorCols);
    cell('1', 'city').focus();
    await press('Enter');

    const input = cell('1', 'city').querySelector('input');
    expect(document.activeElement).toBe(input);
    if (!input) throw new Error('No editor');
    input.value = 'Hamilton';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await press('Enter');

    expect(svc.update).toHaveBeenCalledTimes(1);
    expect(svc.update).toHaveBeenCalledWith('1', { city: 'Hamilton' });
    expect(cell('1', 'city').querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(cell('1', 'city'));
  });

  // frontend2-2: a click or double-click inside the open editor put the saved value back.
  it('keeps the typed text when the open editor is clicked and double-clicked', async () => {
    await openGrid(doorCols);
    click(cell('1', 'city'));
    await settle();
    const input = find('tr[data-row-id="1"] td[data-col-id="city"] input') as HTMLInputElement;
    input.value = 'Hamilton';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    click(input);
    await settle();
    expect(input.value).toBe('Hamilton');
    input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await settle();
    expect(input.value).toBe('Hamilton');

    input.focus();
    await press('Enter');
    expect(svc.update).toHaveBeenCalledExactlyOnceWith('1', { city: 'Hamilton' });
  });

  it('cancels an edit with Escape without saving, and keeps focus on the cell', async () => {
    await openGrid(doorCols);
    cell('1', 'city').focus();
    await press('Enter');
    await press('Escape');

    expect(svc.update).not.toHaveBeenCalled();
    expect(cell('1', 'city').querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(cell('1', 'city'));
  });

  it('opens the record with Enter on a cell that cannot be edited', async () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await openGrid(doorCols);
    cell('2', 'notes').focus();
    await press('Enter');

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(['/people', '2']);
  });

  describe('names for a screen reader', () => {
    const nameOf = (el: Element): string =>
      el.getAttribute('aria-label') ||
      (el as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
      el.closest('label')?.textContent?.trim() ||
      '';
    const controls = (within: Element = host()) => Array.from(within.querySelectorAll('input, select, textarea'));

    it('names every checkbox and select, and a row checkbox after its record', async () => {
      await openGrid(doorCols);
      expect(find('thead input[type="checkbox"]').getAttribute('aria-label')).toBe('Select all rows on this page');
      expect(find('tr[data-row-id="2"] input[type="checkbox"]').getAttribute('aria-label')).toBe('Select Bob');
      expect(controls().filter((el) => !nameOf(el))).toEqual([]);
    });

    it('names a row checkbox from the record itself when no column opens it', async () => {
      await openGrid([{ field: 'city', headerName: 'City' }]);
      expect(find('tr[data-row-id="1"] input[type="checkbox"]').getAttribute('aria-label')).toBe('Select Alice');
    });

    it('names a cell editor after its column', async () => {
      await openGrid(doorCols);
      cell('1', 'city').focus();
      await press('Enter');
      expect(controls(cell('1', 'city')).map(nameOf)).toEqual(['City']);
    });

    it('names every field of the filter panel after the column it filters', async () => {
      await openGrid(doorCols);
      fixture.componentInstance['showFilterPanel'].set(true);
      await settle();
      const names = controls(find('pc-dg-filter-panel')).map(nameOf);
      expect(names).toContain('City condition');
      expect(names).toContain('City value');
      expect(names.filter((name) => !name)).toEqual([]);
    });
  });
});
