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

type Page = { rows: Record<string, unknown>[]; count: number };

class MockGridSvc {
  refreshCount = signal(0);
  getAll = vi.fn();
  getAllArchived = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  abort = vi.fn();
  update = vi.fn().mockResolvedValue(undefined);
}

/** Rows the fake server returns for a given tag filter, so the grid's rows prove which query they answer. */
function pageFor(tags: string[] | undefined): Page {
  const key = (tags ?? []).join('+') || 'none';
  return { rows: [{ id: `row-${key}`, name: `rows for ${key}` }], count: 1 };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// UXC-1 (REVIEW8.md / REVIEW10.md): doRefresh() starts with `if (this.isRefreshing()) return;`.
// Tag, issue and advanced-filter changes go through doRefresh(); sort and search call loadPage(0)
// directly, so only the filter paths are affected (sort/search were checked and do not reproduce).
describe('DataGrid refresh (doRefresh) and filter changes', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  let component: DataGrid<'persons', unknown>;
  let svc: MockGridSvc;

  const colDefs: ColumnDef[] = [{ field: 'name', headerName: 'Name' }];

  beforeEach(async () => {
    svc = new MockGridSvc();
    svc.getAll.mockImplementation((o: { tags?: string[] }) => Promise.resolve(pageFor(o.tags)));

    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: {} },
        { provide: AbstractAPIService, useValue: svc },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('colDefs', colDefs);

    // Same init flush as the main datagrid spec (real timers), then switch to fake timers so the
    // one-second minimum spinner inside doRefresh() never depends on real time.
    fixture.detectChanges();
    await fixture.whenStable();
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const flush = () => vi.advanceTimersByTimeAsync(0);
  const pastSpinner = () => vi.advanceTimersByTimeAsync(1500);
  const lastOptions = () => svc.getAll.mock.calls.at(-1)?.[0] as { tags?: string[] };
  const rowIds = () => component.rows().map((r) => r['id']);
  const selectTags = (tags: string[]) =>
    (
      component as unknown as { tagFilter: { selectedTags: { set: (t: string[]) => void } } }
    ).tagFilter.selectedTags.set(tags);

  /**
   * KNOWN DEFECT UXC-1 (REVIEW8.md / REVIEW10.md) — a tag filter changed while the grid is still loading is never fetched.
   * Asserts the correct behaviour; expected to fail until fixed.
   * When this starts failing because the code now passes, change it.fails to it.
   */
  it.fails('fetches the new filter when it changes while a previous load is still in flight', async () => {
    const first = deferred<Page>();
    svc.getAll.mockImplementationOnce(() => first.promise);
    const callsBefore = svc.getAll.mock.calls.length;

    component.toggleTagFilter('donor', true); // starts a load that stays pending
    await flush();
    expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 1);

    component.toggleTagFilter('volunteer', true); // changed mid-load
    await flush();

    first.resolve(pageFor(['donor']));
    await pastSpinner();

    // Correct behaviour: the grid ends up showing the rows for BOTH tags.
    expect(lastOptions().tags).toEqual(['donor', 'volunteer']);
    expect(rowIds()).toEqual(['row-donor+volunteer']);
  });

  it('a refresh with no load in flight fetches with the current filter options', async () => {
    selectTags(['donor']);
    const callsBefore = svc.getAll.mock.calls.length;

    const done = component.doRefresh();
    await pastSpinner();
    await done;

    expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 1);
    expect(lastOptions().tags).toEqual(['donor']);
    expect(rowIds()).toEqual(['row-donor']);
  });

  it('two sequential refreshes make two requests, each with the filter current at the time', async () => {
    const callsBefore = svc.getAll.mock.calls.length;

    selectTags(['donor']);
    const one = component.doRefresh();
    await pastSpinner();
    await one;
    expect(rowIds()).toEqual(['row-donor']);

    selectTags(['volunteer']);
    const two = component.doRefresh();
    await pastSpinner();
    await two;

    expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 2);
    expect(lastOptions().tags).toEqual(['volunteer']);
    expect(rowIds()).toEqual(['row-volunteer']);
    expect(component.isRefreshing()).toBe(false);
  });

  it('a failed load leaves isRefreshing false so the next refresh works', async () => {
    svc.getAll.mockRejectedValueOnce(new Error('network down'));

    const failing = component.doRefresh();
    await pastSpinner();
    await failing;
    expect(component.isRefreshing()).toBe(false);

    const callsBefore = svc.getAll.mock.calls.length;
    selectTags(['donor']);
    const next = component.doRefresh();
    await pastSpinner();
    await next;

    expect(svc.getAll).toHaveBeenCalledTimes(callsBefore + 1);
    expect(rowIds()).toEqual(['row-donor']);
  });

  it('while one refresh is pending the grid reports isRefreshing, and clears it once done', async () => {
    const pending = deferred<Page>();
    svc.getAll.mockImplementationOnce(() => pending.promise);

    const done = component.doRefresh();
    await flush();
    expect(component.isRefreshing()).toBe(true);

    pending.resolve(pageFor(undefined));
    await pastSpinner();
    await done;
    expect(component.isRefreshing()).toBe(false);
  });
});
