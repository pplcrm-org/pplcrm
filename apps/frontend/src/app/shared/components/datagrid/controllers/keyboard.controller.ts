import { Injectable } from '@angular/core';
import type { ColumnDef as ColDef } from '../grid-defaults';
import type { GridRow } from '../types';

@Injectable()
export class KeyboardController {
  handleCellKeydown(
    ev: KeyboardEvent,
    helpers: {
      getColDefById: (id: string) => ColDef | undefined;
      activate: (row: GridRow, col: ColDef, cell: HTMLElement) => void;
      rows: () => GridRow[];
    },
  ) {
    const td = (ev.target as HTMLElement).closest('td') as HTMLElement | null;
    if (!td) return;
    const tr = td.parentElement as HTMLElement | null;
    if (!tr) return;
    const colId = td.getAttribute('data-col-id') || '';
    if (!colId) return;
    const key = ev.key;
    if (key === 'Enter') {
      // Enter on a link or button inside the cell belongs to that control.
      if (ev.target !== td) return;
      ev.preventDefault();
      const rowId = tr.getAttribute('data-row-id') || '';
      if (!rowId) return;
      const col = helpers.getColDefById(colId);
      if (!col) return;
      const row = helpers.rows().find((r) => String(r?.['id']) === rowId);
      if (!row) return;
      helpers.activate(row, col, td);
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
    ev.preventDefault();
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const dir = key === 'ArrowDown' ? 1 : -1;
      let rowEl: HTMLElement | null = tr;
      while (rowEl) {
        rowEl =
          dir > 0
            ? (rowEl.nextElementSibling as HTMLElement | null)
            : (rowEl.previousElementSibling as HTMLElement | null);
        if (!rowEl) break;
        const nextTd = rowEl.querySelector(`td[data-col-id="${colId}"]`) as HTMLElement | null;
        if (nextTd) {
          this.focusCell(nextTd);
          break;
        }
      }
    } else {
      const cells = Array.from(tr.querySelectorAll('td')) as HTMLElement[];
      const idx = cells.findIndex((c) => c === td);
      const nextIdx = key === 'ArrowRight' ? idx + 1 : idx - 1;
      const nextTd = cells[nextIdx];
      if (nextTd) this.focusCell(nextTd);
    }
  }

  /** A cell holding the record link hands focus to that link, so Enter opens the record. */
  private focusCell(td: HTMLElement) {
    const target = td.querySelector<HTMLElement>('a[data-record-link][href]') ?? td;
    target.focus({ preventScroll: false });
  }
}
