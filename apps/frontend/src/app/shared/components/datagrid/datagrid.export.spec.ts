import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { DataGrid } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { CellParams, ColumnDef } from './grid-defaults';
import { TagOptionsService } from './services/tag-options.service';
import { NO_ADDRESS_PARAMS } from '../../../testing/no-address-params';

const { downloadCsv } = vi.hoisted(() => ({ downloadCsv: vi.fn() }));
vi.mock('../../csv-download', () => ({ downloadCsv }));

const COLUMNS: ColumnDef[] = [
  // Computed, like the People grid's Name: the row has no `name` property.
  { field: 'name', headerName: 'Name', valueGetter: (p: CellParams) => `${p.data?.['first']} ${p.data?.['last']}` },
  { field: 'email', headerName: 'Email' },
  { field: 'notes', headerName: 'Notes', hide: true },
];

describe('DataGrid direct export', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };

  beforeEach(async () => {
    localStorage.clear();
    downloadCsv.mockClear();
    const row = { id: '7', first: 'Jane', last: 'Doe', email: 'jane@example.com', notes: 'private', tenant_id: '1' };
    await TestBed.configureTestingModule({
      imports: [DataGrid],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: NO_ADDRESS_PARAMS },
        {
          provide: AbstractAPIService,
          useValue: {
            refreshCount: signal(0),
            getAll: vi.fn().mockResolvedValue({ rows: [row], count: 1 }),
            abort: vi.fn(),
            logInstantExport: vi.fn().mockResolvedValue({}),
          },
        },
        { provide: DATA_GRID_CONFIG, useValue: DEFAULT_DATA_GRID_CONFIG },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', COLUMNS);
    await settle();
  });

  afterEach(() => localStorage.clear());

  it('holds the visible columns only, and computed columns as shown', async () => {
    fixture.componentInstance.doConfirmExport();
    await settle();
    expect(downloadCsv).toHaveBeenCalledWith('grid-export.csv', [
      ['name', 'email'],
      ['Jane Doe', 'jane@example.com'],
    ]);
  });

  it('writes the parts of a column after it, each once, also when their own columns are hidden', async () => {
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', [
      { ...COLUMNS[0], exportParts: ['first', 'last', 'email'] },
      { field: 'first', headerName: 'First name', hide: true },
      COLUMNS[1],
    ]);
    await settle();
    fixture.componentInstance.doConfirmExport();
    await settle();
    expect(downloadCsv).toHaveBeenCalledWith('grid-export.csv', [
      ['name', 'first', 'last', 'email'],
      ['Jane Doe', 'Jane', 'Doe', 'jane@example.com'],
    ]);
  });

  it('leaves out a column the person hides', async () => {
    const grid = fixture.componentInstance as unknown as {
      colVisibility: { update: (fn: (v: Record<string, boolean>) => Record<string, boolean>) => void };
    };
    grid.colVisibility.update((v) => ({ ...v, email: false }));
    fixture.componentInstance.doConfirmExport();
    await settle();
    expect(downloadCsv.mock.calls[0]?.[1]).toEqual([['name'], ['Jane Doe']]);
  });
});

// F4:GRID-2. The bulk bar's Export button promises the selected rows, and wrote the rows on screen.
describe('DataGrid export of the selected rows', () => {
  let fixture: ComponentFixture<DataGrid<'persons', unknown>>;
  const queueExport = vi.fn();
  const logInstantExport = vi.fn();
  const choose = vi.fn();

  /** 30 rows on two pages of 25. */
  const ALL = Array.from({ length: 30 }, (_, i) => ({ id: `${i + 1}`, first: `P${i + 1}`, last: 'Doe', email: 'e' }));

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const tick = async (row: number): Promise<void> => {
    el().querySelectorAll<HTMLInputElement>('tbody input[type=checkbox]')[row]?.click();
    await settle();
  };
  const exportSelection = async (): Promise<void> => {
    const button = [...el().querySelectorAll<HTMLButtonElement>('pc-dg-bulk-bar button')].find(
      (b) => b.textContent?.trim() === 'Export',
    );
    if (!button) throw new Error('the bulk bar has no Export button');
    button.click();
    await settle();
  };

  beforeEach(async () => {
    localStorage.clear();
    downloadCsv.mockClear();
    queueExport.mockReset().mockResolvedValue({});
    logInstantExport.mockReset().mockResolvedValue({});
    choose.mockReset().mockResolvedValue('displayed');
    await TestBed.configureTestingModule({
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
            getMatchingIds: () => Promise.resolve({ ids: ALL.map((r) => r.id), count: ALL.length, capped: false }),
            abort: vi.fn(),
            logInstantExport,
            queueExport,
          },
        },
        {
          provide: DATA_GRID_CONFIG,
          useValue: {
            ...DEFAULT_DATA_GRID_CONFIG,
            messages: { ...DEFAULT_DATA_GRID_CONFIG.messages, exportEntity: 'persons', exportFileName: 'people.csv' },
          },
        },
        { provide: TagOptionsService, useValue: { getTagNames: vi.fn().mockResolvedValue([]) } },
        { provide: ConfirmDialogService, useValue: { choose, confirm: vi.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent<DataGrid<'persons', unknown>>(DataGrid);
    fixture.componentRef.setInput('colDefs', COLUMNS);
    await settle();
  });

  afterEach(() => localStorage.clear());

  it('downloads only the ticked rows when they are all on screen', async () => {
    await tick(1);
    await tick(3);
    await exportSelection();
    expect(downloadCsv).toHaveBeenCalledWith('people.csv', [
      ['name', 'email'],
      ['P2 Doe', 'e'],
      ['P4 Doe', 'e'],
    ]);
    expect(logInstantExport).toHaveBeenCalledWith(expect.objectContaining({ rowCount: 2 }));
    // The selection is the answer to "which rows": there is nothing left to ask.
    expect(choose).not.toHaveBeenCalled();
  });

  it('exports the rows ticked on several pages, by their ids', async () => {
    await tick(0);
    await fixture.componentInstance.nextPage();
    await settle();
    await tick(1);
    await exportSelection();
    expect(downloadCsv).not.toHaveBeenCalled();
    expect(queueExport).toHaveBeenCalledWith({
      entity: 'persons',
      options: { includeArchived: false },
      columns: ['name', 'email'],
      fileName: 'people.csv',
      selectedIds: ['1', '27'],
    });
  });

  it('exports what is still ticked after "Select all matching" and one row was unticked', async () => {
    await fixture.componentInstance['selectAllMatching']();
    await settle();
    await tick(0);
    await exportSelection();
    const sent = queueExport.mock.calls[0]?.[0] as { selectedIds?: string[] } | undefined;
    expect(sent?.selectedIds).toEqual(ALL.slice(1).map((r) => r.id));
  });

  it('says so when the export cannot be queued', async () => {
    queueExport.mockRejectedValueOnce(new Error('offline'));
    const showError = vi.spyOn(TestBed.inject(AlertService), 'showError');
    await tick(0);
    await fixture.componentInstance.nextPage();
    await settle();
    await exportSelection();
    expect(showError).toHaveBeenCalledWith(DEFAULT_DATA_GRID_CONFIG.messages.exportFailed);
  });
});
