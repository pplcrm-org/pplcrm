import { Service } from '@angular/core';
import type { ConfirmDialogService } from '@frontend/services/shared-dialog.service';
import type { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { loadingGate } from '@uxcommon/loading-gate';

import { downloadCsv } from '../../../csv-download';
import { getUserErrorMessage } from '../../../../services/api/user-message';
import { DataGridConfig, deleteConfirmTitleFor, deleteSuccessMessageFor } from '../datagrid.tokens';
import type { GridRow } from '../types';

/** What a direct grid download holds: the visible column fields, and one value per column per row. */
export interface GridExportTable {
  columns: string[];
  rows: unknown[][];
}

/** A list cell (tags, household members) is written as its names, the way the grid shows it. */
function exportCellValue(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value
    .map((item: unknown) =>
      typeof item === 'object' && item !== null && 'name' in item ? String(item.name ?? '') : String(item ?? ''),
    )
    .filter((text) => text.length > 0)
    .join(', ');
}

@Service()
export class DataGridActionsService {
  /** Returns false when nothing was sent to the server, so the grid can leave the selection as it is. */
  public async confirmDeleteAndRun(ctx: DeleteCtx): Promise<boolean> {
    const { messages } = ctx.config;

    const selectedCount = ctx.getSelectedRows()?.length ?? 0;

    const ok = await ctx.dialogs.confirm({
      title: deleteConfirmTitleFor(messages, selectedCount),
      message: messages.deleteConfirmMessage,
      variant: messages.deleteConfirmVariant,
      icon: messages.deleteConfirmIcon,
      confirmText: messages.deleteConfirmText,
      cancelText: messages.deleteCancelText,
      allowBackdropClose: false,
    });
    if (!ok) return false;

    const rows = ctx.getSelectedRows();
    if (!rows.length) {
      ctx.alertSvc.showError(messages.deleteNoneSelected);
      return false;
    }

    const isNonDeletable = (row: Record<string, unknown>) => {
      if (!('deletable' in row)) return false;
      const value = (row as { deletable?: unknown }).deletable;
      if (typeof value === 'boolean') return value === false;
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        return normalized === 'false' || normalized === '0';
      }
      if (typeof value === 'number') return value === 0;
      return false;
    };

    const deletableRows = rows.filter((row) => !isNonDeletable(row as Record<string, unknown>));
    const containsNonDeletable = deletableRows.length !== rows.length;
    if (containsNonDeletable) {
      ctx.alertSvc.showError(messages.deleteSystemValues);
      return false;
    }
    if (!deletableRows.length) {
      return false;
    }

    using _ = ctx._loading.begin();

    const ids = deletableRows.map((r) => r.id);
    let ok2: boolean;
    try {
      ok2 = await ctx.gridSvc.deleteMany(ids);
    } catch (err: unknown) {
      // Records without a bulk delete are deleted one by one, so some may be gone when one is refused.
      // True makes the grid read the list again, so that it shows what the server still has.
      ctx.alertSvc.showError(getUserErrorMessage(err, messages.deleteFailed));
      return true;
    }
    if (!ok2) {
      ctx.alertSvc.showError(messages.deleteFailed);
      return true;
    }
    ctx.alertSvc.showSuccess(deleteSuccessMessageFor(messages, ids.length));
    return true;
  }

  public async doExportCsv(deps: {
    dialogs: ConfirmDialogService;
    alertSvc: AlertService;
    config: DataGridConfig;
    getTableForExport?: () => GridExportTable;
    requestFullExport?: () => Promise<{ csv: string; fileName?: string; rowCount?: number }>;
    queueFullExport?: () => Promise<void>;
    logInstantExport?: (rowCount: number) => void;
    displayedCount?: number;
    totalCount?: number;
  }) {
    const { messages } = deps.config;

    const displayedCount = deps.displayedCount ?? 0;
    const totalCount = deps.totalCount ?? displayedCount;
    const hasAllRowsVisible = totalCount <= displayedCount;

    let exportAllData = false;
    if (!hasAllRowsVisible) {
      const parts: string[] = [];
      if (totalCount > 0 && displayedCount > 0) {
        parts.push(`Only ${displayedCount} of ${totalCount} rows are currently displayed.`);
      }
      parts.push(messages.exportMessage);
      parts.push(
        deps.queueFullExport
          ? 'If you export all matches, you can download the file from Exports when it’s ready.'
          : messages.exportNavigateWarning,
      );
      // choose(), not confirm(): confirm() collapses its cancel button and a dismissal (Esc /
      // the X) into the same `false`, so closing the dialog still downloaded the displayed
      // rows. choose() returns null on dismissal — dismissing now downloads nothing.
      const choice = await deps.dialogs.choose<'all' | 'displayed'>({
        title: messages.exportTitle,
        message: parts.filter(Boolean).join('\n\n'),
        variant: 'info',
        icon: messages.exportIcon,
        choices: [
          { label: messages.exportConfirmText, value: 'all' },
          { label: messages.exportCancelText, value: 'displayed' },
        ],
      });
      if (choice === null) return;
      exportAllData = choice === 'all';
    }

    // --- "All rows" path: queue background job, return immediately ---
    if (exportAllData) {
      if (deps.queueFullExport) {
        try {
          await deps.queueFullExport();
          deps.alertSvc.showSuccess('Export queued. Download the file from Exports when it’s ready.');
        } catch {
          deps.alertSvc.showError(messages.exportFailed);
        }
        return;
      }
      // fallback: no queue callback, fall through to synchronous path
    }

    // --- "Displayed rows" path: synchronous, in-memory, direct download ---
    if (!deps.getTableForExport) return;
    this.downloadTable({ ...deps, getTableForExport: deps.getTableForExport });
  }

  /** Writes rows the browser already holds to a file, and records it in the Exports history. */
  public downloadTable(deps: {
    alertSvc: AlertService;
    config: DataGridConfig;
    getTableForExport: () => GridExportTable;
    logInstantExport?: (rowCount: number) => void;
  }): void {
    const { messages } = deps.config;
    try {
      const { columns, rows } = deps.getTableForExport();
      if (!rows.length) {
        deps.alertSvc.showInfo('No rows to export.');
        return;
      }
      const rowCount = rows.length;
      downloadCsv(messages.exportFileName || 'export.csv', [columns, ...rows.map((row) => row.map(exportCellValue))]);
      deps.logInstantExport?.(rowCount);
      deps.alertSvc.showSuccess(`${messages.exportReady} (${rowCount} rows)`);
    } catch {
      deps.alertSvc.showError(messages.exportFailed);
    }
  }
}

type DeleteCtx = {
  _loading: loadingGate;
  alertSvc: AlertService;
  config: DataGridConfig;
  dialogs: ConfirmDialogService;
  gridSvc: { deleteMany: (ids: string[]) => Promise<boolean> };

  getSelectedRows: () => (Partial<GridRow> & { id: string })[];
};
