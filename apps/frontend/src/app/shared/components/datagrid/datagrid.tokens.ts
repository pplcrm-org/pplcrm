import type { Provider } from '@angular/core';
import { InjectionToken } from '@angular/core';
import type { RecordKind } from '@frontend/services/record-lists.service';
import type { BaseDialogOptions } from '@frontend/services/shared-dialog.service';
import type { QueueExportInputType } from '../../../../../../../libs/common/src';

export interface DataGridConfig {
  /** The kind of record in the rows, so that lists of other kinds are reloaded after a delete or a merge. */
  recordKind?: RecordKind;
  filterToolPanelId: string;
  messages: {
    noDeletePermission: string;
    editBlocked: string;
    editFailed: string;
    loadFailed: string;

    deleteConfirmTitle: string;
    deleteConfirmMessage: string;
    deleteConfirmIcon: BaseDialogOptions['icon'];
    deleteConfirmVariant: 'danger' | 'info' | 'warning' | 'success';
    deleteConfirmText: string;
    deleteCancelText: string;
    deleteNoneSelected: string;
    deleteSystemValues: string;
    deleteFailed: string;
    deleteSuccess: string;

    exportTitle: string;
    exportMessage: string;
    exportIcon: BaseDialogOptions['icon'];
    exportConfirmText: string;
    exportCancelText: string;
    exportFailed: string;
    exportInProgress: string;
    exportReady: string;
    exportNavigateWarning: string;
    exportFileName: string;
    exportEntity: QueueExportInputType['entity'] | '';

    /** Noun used in selection & bulk-bar copy, e.g. "person"/"people". Defaults to row/rows. */
    entityNoun?: string;
    entityNounPlural?: string;

    /** Replace the default empty text, for a list whose archive button splits it in two. */
    empty?: { title: string; hint: string };
    archiveEmpty?: { title: string; hint: string };
  };
  pageSize: number;
  /**
   * The server writes every export of this grid, also a small one, because the file holds columns the
   * page does not have. It is then downloaded from Exports.
   */
  exportOnServer?: boolean;
}

export function provideDataGridConfig(
  overrides?: Partial<Omit<DataGridConfig, 'messages'>> & { messages?: Partial<DataGridConfig['messages']> },
): Provider {
  const merged: DataGridConfig = {
    ...DEFAULT_DATA_GRID_CONFIG,
    ...overrides,
    messages: {
      ...DEFAULT_DATA_GRID_CONFIG.messages,
      ...(overrides?.messages ?? {}),
    },
  };
  return { provide: DATA_GRID_CONFIG, useValue: merged };
}

export const DATA_GRID_CONFIG = new InjectionToken<DataGridConfig>('DATA_GRID_CONFIG');

/** Use the grid’s own labels when it overrides the default confirmation. */
export function deleteConfirmTitleFor(messages: DataGridConfig['messages'], count: number): string {
  if (!count || messages.deleteConfirmTitle !== DEFAULT_DATA_GRID_CONFIG.messages.deleteConfirmTitle) {
    return messages.deleteConfirmTitle;
  }
  const noun = count === 1 ? (messages.entityNoun ?? 'row') : (messages.entityNounPlural ?? 'rows');
  return `Delete ${count} ${noun}?`;
}

/**
 * Counted delete-success toast: "Deleted 1 person." — result toasts count what changed
 * (UX doctrine). A grid that overrides `deleteSuccess` keeps its custom text verbatim.
 */
export function deleteSuccessMessageFor(messages: DataGridConfig['messages'], count: number): string {
  if (messages.deleteSuccess !== DEFAULT_DATA_GRID_CONFIG.messages.deleteSuccess) return messages.deleteSuccess;
  const noun = count === 1 ? (messages.entityNoun ?? 'row') : (messages.entityNounPlural ?? 'rows');
  return `Deleted ${count} ${noun}.`;
}

export const DEFAULT_DATA_GRID_CONFIG: DataGridConfig = {
  pageSize: 25,
  filterToolPanelId: 'filters-new',
  messages: {
    noDeletePermission: 'You don’t have permission to delete these records.',
    editBlocked: 'This cell cannot be edited or deleted.',
    editFailed: 'Could not edit the row. Please try again later.',
    loadFailed: 'We couldn’t load these records. Refresh the page to try again.',

    deleteConfirmTitle: 'Delete selected records?',
    deleteConfirmMessage: 'This permanently deletes the selected records. You can’t undo this.',
    deleteConfirmIcon: 'trash',
    deleteConfirmVariant: 'danger',
    deleteConfirmText: 'Delete',
    deleteCancelText: 'Cancel',
    deleteNoneSelected: 'Please select at least one row to delete.',
    deleteSystemValues: 'Deselect the built-in records before deleting the others.',
    deleteFailed: 'We couldn’t delete the selected records.',
    deleteSuccess: 'Selected records deleted.',

    exportTitle: 'Which rows do you want to export?',
    exportMessage: 'Only visible columns are included.',
    exportIcon: 'arrow-down-tray',
    exportConfirmText: 'All matching rows',
    exportCancelText: 'Displayed rows',
    exportFailed: 'Export failed. Please try again.',
    exportInProgress: 'Preparing your export. Keep this tab open until the download starts.',
    exportReady: 'Export ready. Your download should begin momentarily.',
    exportNavigateWarning: 'Keep this tab open until the download starts.',
    exportFileName: 'grid-export.csv',
    exportEntity: '',
  },
};
