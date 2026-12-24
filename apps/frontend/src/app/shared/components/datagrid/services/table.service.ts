import { Injectable } from '@angular/core';
import {
  createTable,
  getCoreRowModel,
  type Updater,
  type SortingState,
  type Table,
  type TableState,
  type ColumnDef as TSColumnDef,
} from '@tanstack/table-core';
import type { ColumnDef as ColDef } from '../grid-defaults';
import type { GridRow } from '../types';

@Injectable({ providedIn: 'root' })
export class DataGridTableService {
  updateTableWindow(
    table: Table<GridRow> | undefined,
    rows: GridRow[],
    start: number,
    end: number,
    rowSelection: Record<string, boolean>,
  ) {
    const data = rows.slice(start, end);
    if (!table) return;
    table.setOptions((prev) => ({
      ...prev,
      data,
      state: {
        ...prev.state,
        rowSelection,
      },
    }));
  }

  setTableData(table: Table<GridRow> | undefined, rows: GridRow[], rowSelection: Record<string, boolean>) {
    if (!table) return;
    table.setOptions((prev) => ({
      ...prev,
      data: rows,
      state: {
        ...prev.state,
        rowSelection,
      },
    }));
  }

  createGridTable(params: {
    rows: GridRow[];
    columns: TSColumnDef<GridRow, unknown>[];
    getRowId: (row: GridRow) => string;
    state: Partial<TableState>;
    onStateChange: () => void;
    onSortingChange: (updater: Updater<SortingState>) => void;
    onRowSelectionChange: (updater: Updater<Record<string, boolean>>) => void;
    onColumnSizingChange: (updater: Updater<Record<string, number>>) => void;
  }): Table<GridRow> {
    return createTable({
      data: params.rows,
      columns: params.columns,
      getCoreRowModel: getCoreRowModel(),
      getRowId: params.getRowId,
      // not in the formal type, supported by our usage
      enableColumnResizing: true as unknown as boolean,
      state: params.state,
      initialState: {
        columnPinning: { left: [], right: [] },
        columnSizing: {},
      },
      onStateChange: params.onStateChange,
      renderFallbackValue: null as unknown,
      onSortingChange: params.onSortingChange,
      onRowSelectionChange: params.onRowSelectionChange,
      columnResizeMode: 'onChange',
      onColumnSizingChange: params.onColumnSizingChange,
    });
  }

  buildTsColumns(colDefs: ColDef[]): TSColumnDef<GridRow, unknown>[] {
    return colDefs
      .filter((c) => !!c.field)
      .map((c) => ({
        id: c.field as string,
        header: c.headerName || (c.field as string),
        accessorFn: (row: GridRow) => row?.[c.field as string],
        enableSorting: c.sortable !== false,
        // The name column's text is built from other fields, so the table cannot tell it is text.
        // Without this its first click sorts Z to A.
        ...(c.doorColumn ? { sortDescFirst: false } : {}),
        enableResizing: true,
      })) as unknown as TSColumnDef<GridRow, unknown>[];
  }
}
