import type { PcIconNameType } from '@icons/icons.index';
import type { SortingState } from '@tanstack/table-core';

import type { QueryBuilderGroupNode } from '../../../../../../../libs/common/src';

export type SortDir = 'asc' | 'desc' | 'none';

/** Row shape served by the grid APIs: a dynamic record keyed by column field. */
export type GridRow = Record<string, unknown>;

/** An action a page adds to the bar that appears when rows are selected. */
export interface GridBulkAction {
  icon: PcIconNameType;
  id: string;
  label: string;
  /** Gets the ids of every selected row, also of those on other pages. */
  run: (ids: string[]) => void;
}

/** The kind of box a filter value is typed in. */
export type GridFilterInput = 'text' | 'number' | 'date';

/** What a page is narrowed to, for a page that turns its filters into something else. */
export interface GridFiltersInForce {
  tags: string[];
  issues: string[];
  columns: { field: string; label: string; op: string; value: unknown }[];
  /** The rules of the advanced query builder, as the server gets them. */
  rules: QueryBuilderGroupNode | null;
  /** The labels of the filters that are not a condition on a column: the search text and a list. */
  withoutRule: string[];
}

export interface HeaderRef {
  column: {
    id: string;
    getIsSorted?: () => 'asc' | 'desc' | false;
    toggleSorting?: (desc?: boolean, multi?: boolean) => void;
    clearSorting?: () => void;
    pin?: (side: 'left' | 'right' | false) => void;
    getIsPinned?: () => 'left' | 'right' | false;
    getSize?: () => number;
    setSize?: (px: number) => void;
  };
  table?: unknown;
}

/** Undo/redo snapshot of grid state, captured before/after an edit commits. */
export interface GridSnapshot {
  rows: GridRow[];
  selectedIdSet: Set<string>;
  filterValues: Record<string, unknown>;
  sorting: SortingState;
  pageIndex: number;
  pageSize: number;
  editMeta?: {
    id: string;
    field: string;
    prevValue: unknown;
    newValue: unknown;
    /** Set for a tag or issue cell, which is saved by attaching and detaching, not by `update`. */
    tagType?: 'tag' | 'issue';
  };
}

/** Minimal shape of DataGrid that GridStoreService/UndoManager depend on (avoids importing DataGrid directly). */
export interface GridHost {
  undoMgr: { pushUndo(snapshot: GridSnapshot): void };
  store: {
    rows: { (): GridRow[]; set: (rows: GridRow[]) => void };
    selectedIdSet: { (): Set<string>; set: (ids: Set<string>) => void };
    filterValues: { (): Record<string, unknown>; set: (v: Record<string, unknown>) => void };
    sorting: { (): SortingState; set: (v: SortingState) => void };
    pageIndex: { (): number; set: (v: number) => void };
    pageSize: { (): number; set: (v: number) => void };
  };
  gridSvc: {
    update(id: string, data: unknown): Promise<unknown>;
    attachTag(id: string, tag_name: string, type?: 'tag' | 'issue'): Promise<unknown>;
    detachTag(id: string, tag_name: string, type?: 'tag' | 'issue'): Promise<unknown>;
  };
  alertSvc: { showError(msg: string): void };
  updateTableWindow(start: number, end: number): void;
  startIndex(): number;
  endIndex(): number;
  /** Load the page on screen again. */
  refresh(): Promise<void>;
  triggerCellFlash(rowId: string, field: string): void;
}
