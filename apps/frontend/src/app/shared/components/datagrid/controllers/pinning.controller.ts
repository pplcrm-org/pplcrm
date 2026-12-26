import { DestroyRef, Injectable, inject, signal, effect } from '@angular/core';
import type { Table } from '@tanstack/table-core';
import { DataGridColumnsService } from '../services/columns.service';
import type { GridRow } from '../types';

/** Tailwind's `max-sm`: narrower than this is a phone. */
const PHONE_QUERY = '(max-width: 639.98px)';

@Injectable()
export class PinningController {
  private readonly columnsSvc = inject(DataGridColumnsService);

  private headerWidthMap = new Map<string, number>();
  readonly pinnedLeftOffsets = signal<Record<string, number>>({});
  readonly pinnedRightOffsets = signal<Record<string, number>>({});
  private tsTable: Table<GridRow> | null = null;
  private headerWidthVer = signal(0);
  private pinStateVer = signal(0);
  private initialized = false;
  private getColWidth: ((id: string) => number | null) | null = null;
  private getSelectionWidth: (() => number) | null = null;
  private getPinState: (() => { left: string[]; right: string[] }) | null = null;

  /** On a phone the column that names the record stays in place while the others scroll sideways. */
  readonly phone = signal(false);

  constructor() {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const query = window.matchMedia(PHONE_QUERY);
      this.phone.set(query.matches);
      const follow = (ev: MediaQueryListEvent) => this.phone.set(ev.matches);
      query.addEventListener('change', follow);
      inject(DestroyRef).onDestroy(() => query.removeEventListener('change', follow));
    }

    // Create effect within injection context
    effect(() => {
      // Touch versions/signals to create dependencies
      void this.headerWidthVer();
      void this.pinStateVer();
      if (!this.initialized || !this.getSelectionWidth || !this.getColWidth || !this.getPinState) return;
      const sel = this.getSelectionWidth();
      const pin = this.getPinState();
      const { left, right } = this.columnsSvc.computePinOffsets({
        pinned: { left: pin.left || [], right: pin.right || [] },
        getColWidth: (id) => (this.getColWidth ? this.getColWidth(id) : null),
        headerWidthMap: this.headerWidthMap,
        selectionStickyWidth: sel,
      });
      this.pinnedLeftOffsets.set(left);
      this.pinnedRightOffsets.set(right);
    });
  }

  attachTable(tsTable: Table<GridRow> | undefined) {
    this.tsTable = tsTable ?? null;
  }

  init(opts: {
    getColWidth: (id: string) => number | null;
    getSelectionWidth: () => number;
    getPinState: () => { left: string[]; right: string[] };
  }) {
    if (this.initialized) return;
    this.initialized = true;
    this.getColWidth = opts.getColWidth;
    this.getSelectionWidth = opts.getSelectionWidth;
    this.getPinState = opts.getPinState;
    // Kick the effect now that getters are set
    this.notifyPinStateChanged();
  }

  notifyPinStateChanged() {
    this.pinStateVer.update((x) => x + 1);
  }

  measureHeaderWidths(table: HTMLTableElement): { selectionWidth: number | null; headerMap: Map<string, number> } {
    const measured = this.columnsSvc.measureHeaderWidths(table);
    this.headerWidthMap = measured.headerMap;
    this.headerWidthVer.update((x) => x + 1);
    return { selectionWidth: measured.selectionWidth, headerMap: measured.headerMap };
  }

  updatePinOffsets(
    tsTable: Table<GridRow> | undefined,
    getColWidth: (id: string) => number | null,
    selectionStickyWidth: number,
  ) {
    const table = tsTable ?? this.tsTable;
    const pin = table?.getState().columnPinning || { left: [], right: [] };
    const { left, right } = this.columnsSvc.computePinOffsets({
      pinned: { left: Array.isArray(pin.left) ? pin.left : [], right: Array.isArray(pin.right) ? pin.right : [] },
      getColWidth,
      headerWidthMap: this.headerWidthMap,
      selectionStickyWidth,
    });
    this.pinnedLeftOffsets.set(left);
    this.pinnedRightOffsets.set(right);
  }

  leftOffsetPx(id: string): number {
    return this.pinnedLeftOffsets()[id] || 0;
  }
  rightOffsetPx(id: string): number {
    return this.pinnedRightOffsets()[id] || 0;
  }
}
