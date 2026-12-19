import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DataGrid } from './datagrid';
import { DATA_GRID_CONFIG, DEFAULT_DATA_GRID_CONFIG } from './datagrid.tokens';
import type { CellParams, ColumnDef } from './grid-defaults';
import { TagOptionsService } from './services/tag-options.service';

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
        { provide: ActivatedRoute, useValue: {} },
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
