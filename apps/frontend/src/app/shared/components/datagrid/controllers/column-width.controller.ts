import { Injectable, inject } from '@angular/core';
import type { Header } from '@tanstack/table-core';
import type { DataGrid } from '../datagrid';
import type { ColumnDef as ColDef } from '../grid-defaults';
import { DataGridColumnsService } from '../services/columns.service';
import { GridStoreService } from '../services/grid-store.service';
import type { GridRow, HeaderRef } from '../types';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';

@Injectable()
export class ColumnWidthController {
  private readonly store = inject(GridStoreService);
  private readonly columnsSvc = inject(DataGridColumnsService);

  private get grid(): DataGrid<keyof Models, unknown> {
    return this.store.grid as unknown as DataGrid<keyof Models, unknown>;
  }

  /** Fields that should elastically absorb leftover width when visible, highest priority first. */
  private static readonly GROW_TEXT_FIELDS = ['description', 'notes'] as const;

  /**
   * Under {@link fitColumns}, exactly one visible column stretches to fill the leftover width so
   * short columns stay content-sized and the row still spans full width. Preference: a visible
   * description/notes column, else a column the grid flagged with `flex: true`, else the last
   * visible column. Returns `null` when content-fit sizing is off (legacy proportional stretch).
   */
  public growColumnId(): string | null {
    if (!this.grid.fitColumns()) return null;
    const headers = this.grid.leafHeaders();
    if (!headers.length) return null;
    const textCol = headers.find((h) => ColumnWidthController.GROW_TEXT_FIELDS.includes(h.column.id as never));
    if (textCol) return textCol.column.id;
    const flagged = headers.find((h) => this.grid.getColDefById(h.column.id)?.flex === true);
    if (flagged) return flagged.column.id;
    return headers[headers.length - 1]?.column.id ?? null;
  }

  /**
   * The fixed width to pin a header/cell to, or `null` to leave it elastic (`width:auto`). The
   * single {@link growColumnId} returns `null` so it soaks up the table's leftover width.
   */
  public fixedWidthPx(colId: string | null | undefined): number | null {
    if (colId && this.growColumnId() === colId) return null;
    return this.columnWidthPx(colId);
  }

  /**
   * The width all columns need. Without it the elastic column gets what is left over, which is
   * nothing on a narrow screen, instead of making the table scroll.
   */
  public tableMinWidthPx(): number | null {
    if (!this.grid.fitColumns()) return null;
    const selection = this.grid.canSelect() ? this.grid.selectionStickyWidth() : 0;
    return this.grid.leafHeaders().reduce((sum, h) => sum + this.columnWidthPx(h.column.id), selection);
  }

  public columnWidthPx(colId: string | null | undefined): number {
    if (!colId) return this.columnMinWidthPx(colId);
    return this.getColWidth(colId) ?? this.columnMinWidthPx(colId);
  }

  public columnMinWidthPx(colId: string | null | undefined): number {
    if (!colId) return 40;
    const colDef = this.grid.getColDefById(colId);
    const typeFloor = this.typeMinWidthPx(colDef);
    const configuredMin = colDef?.minWidth;
    if (typeof configuredMin === 'number' && configuredMin > 0) {
      return Math.max(configuredMin, typeFloor);
    }
    const minMap = this.grid.headerMinWidths();
    const measured = minMap[colId];
    if (typeof measured === 'number' && measured > 0) {
      return Math.max(40, Math.ceil(measured), typeFloor);
    }
    return Math.max(40, typeFloor);
  }

  /**
   * A presentation floor for column kinds whose content reads badly when squeezed: tag/issue
   * chips wrap a letter per line, and free text collapses to "[…". Keeps them legible even when
   * a column has no explicit width and its header is short.
   */
  private typeMinWidthPx(colDef: ColDef | undefined): number {
    if (!colDef) return 0;
    if (colDef.tagColumn) return 120;
    if (colDef.field === 'notes' || colDef.field === 'description') return 200;
    return 0;
  }

  private clampColumnWidth(id: string, px: number): number {
    const base = Math.max(40, Math.floor(px));
    return Math.max(this.columnMinWidthPx(id), base);
  }

  // Auto-size column based on header and currently visible cells
  public autoSizeColumn(h: Header<GridRow, unknown>) {
    const id = this.grid.getFieldFromHeader(h);
    if (!id) return;
    const table = this.grid.gridTable()?.nativeElement;
    if (!table) return;
    const px = this.columnsSvc.computeAutoSizeWidth(table, id);
    if (px > 0) this.setColWidth(id, px);
    this.store?.requestPersist();
  }

  public getColWidth(id: string): number | null {
    const min = this.columnMinWidthPx(id);
    // A user-resized width always wins (persisted in colWidths, mirrored into columnSizing).
    const stored = this.grid.colWidths()[id];
    if (typeof stored === 'number' && stored > 0) return Math.max(stored, min);
    // An explicit per-column preferred width comes next.
    const colDef = this.grid.getColDefById(id);
    if (typeof colDef?.width === 'number' && colDef.width > 0) return Math.max(colDef.width, min);
    // On content-fit grids, unsized columns fall to their content/min width and the grow column
    // soaks up the slack — so short columns stay tight instead of stretching to fill.
    if (this.grid.fitColumns()) return min;
    // Legacy grids keep TanStack's default column size so existing layouts don't shift.
    const size = this.grid.tsTable?.getColumn?.(id)?.getSize?.();
    if (typeof size === 'number' && size > 0) return Math.max(size, min);
    return min;
  }

  public resetAllWidths() {
    this.grid.colWidths.set({});
    const sizing: Record<string, number> = {};
    this.grid.tsTable?.setOptions((prev) => ({ ...prev, state: { ...prev.state, columnSizing: sizing } }));
    this.store?.requestPersist();
  }

  // Build header resize config for directive
  public headerResizeConfig(h: Header<GridRow, unknown>) {
    return {
      header: h,
      getColWidth: (id: string) => this.getColWidth(id),
      setWidth: (col: HeaderRef['column'], id: string, w: number) => {
        const width = this.clampColumnWidth(id, w);
        try {
          if (typeof col?.setSize === 'function') col.setSize(width);
        } catch {}
        this.setColWidth(id, width);
      },
      requestPersist: () => this.store?.requestPersist(),
      selectionWidth: () => this.grid.selectionStickyWidth(),
      setSuppressHeaderDrag: (v: boolean) => {
        this.grid.suppressHeaderDrag = !!v;
      },
    } as const;
  }

  public resetColWidth(h: Header<GridRow, unknown>) {
    const id = this.grid.getFieldFromHeader(h);
    if (!id) return;
    const sizing = { ...(this.grid.tsTable?.getState().columnSizing ?? {}) };
    if (id in sizing) delete sizing[id];
    this.grid.colWidths.update((m) => {
      const next = { ...(m || {}) };
      delete next[id];
      return next;
    });
    this.grid.tsTable?.setOptions((prev) => ({ ...prev, state: { ...prev.state, columnSizing: sizing } }));
  }

  public setColWidth(id: string, px: number) {
    const next = { ...this.grid.colWidths() };
    const width = this.clampColumnWidth(id, px);
    next[id] = width;
    this.grid.colWidths.set(next);
    if (this.grid.tsTable) {
      try {
        this.grid.tsTable.setOptions((prev) => {
          const prevState = prev?.state ?? {};
          const sizing = { ...(prevState.columnSizing || {}) };
          sizing[id] = width;
          return { ...prev, state: { ...prevState, columnSizing: sizing } };
        });
      } catch {}
    }
    try {
      this.store?.requestPersist();
    } catch {}
    // After width change, recompute sticky offsets
    this.grid.updateHeaderWidths();
  }

  public computeHeaderMinWidths(table: HTMLTableElement): Record<string, number> {
    const map: Record<string, number> = {};
    const headers = table.querySelectorAll('thead th[data-col-id]');
    headers.forEach((node) => {
      const el = node as HTMLElement;
      const id = (el.dataset?.['colId'] ?? el.getAttribute('data-col-id')) || '';
      if (!id) return;
      const width = this.measureHeaderPreferredWidth(el);
      if (width > 0) map[id] = width;
    });
    return map;
  }

  private measureHeaderPreferredWidth(headerEl: HTMLElement): number {
    const doc = headerEl.ownerDocument;
    if (!doc) return 0;
    const content = headerEl.querySelector<HTMLElement>('[data-header-content]');
    if (!content) {
      const rect = headerEl.getBoundingClientRect();
      return Math.max(0, Math.ceil(rect.width));
    }
    const clone = content.cloneNode(true) as HTMLElement;
    clone.style.position = 'absolute';
    clone.style.visibility = 'hidden';
    clone.style.pointerEvents = 'none';
    clone.style.flex = '0 0 auto';
    clone.style.whiteSpace = 'nowrap';
    clone.style.width = 'auto';
    clone.style.height = 'auto';
    clone.style.maxWidth = 'unset';
    clone.style.left = '-9999px';
    clone.style.top = '0';
    const labelClone = clone.querySelector<HTMLElement>('[data-header-label]');
    if (labelClone) {
      labelClone.style.flex = '0 0 auto';
      labelClone.style.whiteSpace = 'nowrap';
    }
    doc.body.appendChild(clone);
    const contentWidth = clone.getBoundingClientRect().width;
    clone.remove();
    if (contentWidth <= 0) return 0;
    const view = doc.defaultView;
    const style = view ? view.getComputedStyle(headerEl) : null;
    const paddingLeft = style ? parseFloat(style.paddingLeft || '0') : 0;
    const paddingRight = style ? parseFloat(style.paddingRight || '0') : 0;
    const borderLeft = style ? parseFloat(style.borderLeftWidth || '0') : 0;
    const borderRight = style ? parseFloat(style.borderRightWidth || '0') : 0;
    const total =
      contentWidth + paddingLeft + paddingRight + borderLeft + borderRight + this.grid.headerAutoSizeBufferPx;
    return Math.max(0, Math.ceil(total));
  }

  public enforceWidthMinimums(mins: Record<string, number>) {
    for (const [id, min] of Object.entries(mins)) {
      const current = this.grid.colWidths()[id];
      if (typeof current === 'number' && current > 0 && current < min) {
        this.setColWidth(id, min);
      }
    }
  }
}
