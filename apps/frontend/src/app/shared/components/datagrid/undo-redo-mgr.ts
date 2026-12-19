import { computed, signal, type WritableSignal } from '@angular/core';
import { getUserErrorMessage } from '@frontend/services/api/user-message';

import type { GridHost, GridRow, GridSnapshot } from './types';

const MAX_SNAPSHOTS = 50;

export class UndoManager {
  private readonly isOperating = signal(false);

  private readonly undoStack = signal<GridSnapshot[]>([]);
  private readonly redoStack = signal<GridSnapshot[]>([]);
  private grid: GridHost | null = null;

  public readonly canRedo = computed(() => this.redoStack().length > 0 && !this.isOperating());
  public readonly canUndo = computed(() => this.undoStack().length > 0 && !this.isOperating());

  public getRedoSize(): number {
    return this.redoStack().length;
  }

  public getUndoSize(): number {
    return this.undoStack().length;
  }

  public initialize(api: GridHost): void {
    this.grid = api;
    this.isOperating.set(false);
  }

  public pushUndo(snapshot: GridSnapshot): void {
    this.undoStack.update((s) => {
      return [...s, snapshot].slice(-MAX_SNAPSHOTS);
    });
    this.redoStack.set([]);
  }

  public redo(): Promise<void> {
    return this.step('redo', this.redoStack, this.undoStack);
  }

  public undo(): Promise<void> {
    return this.step('undo', this.undoStack, this.redoStack);
  }

  /**
   * Save the change first and move the stacks only once it is saved. After a failure the grid keeps
   * showing what it showed before, and the same step is still there to try again.
   */
  private async step(
    action: 'undo' | 'redo',
    from: WritableSignal<GridSnapshot[]>,
    to: WritableSignal<GridSnapshot[]>,
  ): Promise<void> {
    const target = from().at(-1);
    if (this.isOperating() || !target || !this.grid) return;

    this.isOperating.set(true);
    try {
      const current = this.captureCurrentState();
      if (current && target.editMeta) current.editMeta = target.editMeta;

      if (!(await this.applySnapshot(target, action))) return;

      from.update((s) => s.filter((snapshot) => snapshot !== target));
      if (current) to.update((s) => [...s, current].slice(-MAX_SNAPSHOTS));
    } finally {
      this.isOperating.set(false);
    }
  }

  private captureCurrentState(): GridSnapshot | null {
    const store = this.grid?.store;
    if (!store) return null;

    let rowsCopy: GridRow[];
    try {
      rowsCopy = JSON.parse(JSON.stringify(store.rows() || [])) as GridRow[];
    } catch {
      rowsCopy = (store.rows() || []).map((r) => {
        const copy: GridRow = { ...r };
        if (Array.isArray(r['tags'])) copy['tags'] = [...(r['tags'] as unknown[])];
        if (Array.isArray(r['issues'])) copy['issues'] = [...(r['issues'] as unknown[])];
        return copy;
      });
    }

    return {
      rows: rowsCopy,
      selectedIdSet: new Set(store.selectedIdSet()),
      filterValues: { ...store.filterValues() },
      sorting: [...store.sorting()],
      pageIndex: store.pageIndex(),
      pageSize: store.pageSize(),
    };
  }

  /** Returns false, with the grid untouched, when the server did not confirm the change. */
  private async applySnapshot(target: GridSnapshot, actionType: 'undo' | 'redo'): Promise<boolean> {
    if (!this.grid || !this.grid.store) return false;
    const store = this.grid.store;
    const flashedCells: { id: string; field: string }[] = [];

    try {
      if (target.editMeta) {
        const { id, field, prevValue, newValue } = target.editMeta;
        await this.grid.gridSvc.update(id, { [field]: actionType === 'undo' ? prevValue : newValue });
        flashedCells.push({ id: String(id), field });
      } else {
        for (const diff of this.findRowsDiff(store.rows() || [], target.rows)) {
          await this.grid.gridSvc.update(diff.id, { [diff.field]: diff.newValue });
          flashedCells.push({ id: String(diff.id), field: diff.field });
        }
      }
    } catch (err) {
      console.error(`Failed to update backend on ${actionType}:`, err);
      // The same text the request itself already reported, so one failure has one explanation.
      this.grid.alertSvc?.showError(
        getUserErrorMessage(err, `We couldn’t confirm the ${actionType}. Reload to check the saved values.`),
      );
      return false;
    }

    store.rows.set(target.rows);
    store.selectedIdSet.set(target.selectedIdSet);
    store.filterValues.set(target.filterValues);
    store.sorting.set(target.sorting);
    store.pageIndex.set(target.pageIndex);
    store.pageSize.set(target.pageSize);

    this.grid.updateTableWindow(this.grid.startIndex(), this.grid.endIndex());

    for (const item of flashedCells) {
      if (typeof this.grid.triggerCellFlash === 'function') {
        this.grid.triggerCellFlash(item.id, item.field);
      }
    }
    return true;
  }

  private findRowsDiff(
    oldRows: GridRow[],
    newRows: GridRow[],
  ): { id: string; field: string; prevValue: unknown; newValue: unknown }[] {
    const diffs: { id: string; field: string; prevValue: unknown; newValue: unknown }[] = [];
    const oldMap = new Map<string, GridRow>();
    for (const r of oldRows) {
      if (r && r['id']) oldMap.set(String(r['id']), r);
    }
    for (const r of newRows) {
      if (!r || !r['id']) continue;
      const idStr = String(r['id']);
      const oldRow = oldMap.get(idStr);
      if (oldRow) {
        for (const key of Object.keys(r)) {
          if (key === 'id') continue;
          const val1 = oldRow[key];
          const val2 = r[key];
          if (JSON.stringify(val1) !== JSON.stringify(val2)) {
            diffs.push({ id: idStr, field: key, prevValue: val1, newValue: val2 });
          }
        }
      }
    }
    return diffs;
  }
}
