import { Injectable, inject } from '@angular/core';
import { ConfirmDialogService } from '@frontend/services/shared-dialog.service';
import { RecordListsService } from '@frontend/services/record-lists.service';
import { SearchService } from '@frontend/services/api/search-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { DataGrid, RowOf } from '../datagrid';
import { isRecord } from '../is-record';
import { DataGridActionsService, type GridExportTable } from '../services/actions.service';
import { DataGridDataService } from '../services/data.service';
import { GridStoreService } from '../services/grid-store.service';
import type { GridRow } from '../types';
import { FetchController } from './fetch.controller';
import { QueueExportInputType } from '../../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';

interface MergeableService {
  merge?(target: string, source: string): Promise<unknown>;
  mergePersons?(target: string, source: string): Promise<unknown>;
  mergeCompanies?(target: string, source: string): Promise<unknown>;
  mergeHouseholds?(target: string, source: string): Promise<unknown>;
  /**
   * Optional: a consequence of THIS pair's merge that the confirmation must state, or null when
   * there is none. Keeps entity-specific knowledge in the entity's own service; the grid only
   * asks and shows the answer. PersonsService implements it because merging two people who both
   * hold a companion volunteer record revokes one of them.
   */
  mergeWarning?(target: string, source: string, names: { target: string; source: string }): Promise<string | null>;
}

@Injectable()
export class BulkActionsController {
  private readonly store = inject(GridStoreService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly alertSvc = inject(AlertService);
  private readonly actionsSvc = inject(DataGridActionsService);
  private readonly dataSvc = inject(DataGridDataService);
  private readonly searchSvc = inject(SearchService);
  private readonly fetchCtrl = inject(FetchController);
  private readonly recordLists = inject(RecordListsService);

  private get grid(): DataGrid<keyof Models, unknown> {
    return this.store.grid as unknown as DataGrid<keyof Models, unknown>;
  }

  private getRowDisplayName(row: unknown): string {
    if (!isRecord(row)) return 'Unnamed Record';
    if (row['first_name'] !== undefined || row['last_name'] !== undefined) {
      const parts = [row['first_name'], row['last_name']].filter(Boolean);
      return parts.length ? parts.join(' ') : 'Unnamed Person';
    }
    if (row['street1'] !== undefined || row['street_num'] !== undefined) {
      const parts = [row['street_num'], row['street1'], row['apt'], row['city']].filter(Boolean);
      return parts.length ? parts.join(' ') : 'Unnamed Household';
    }
    if (row['name']) return String(row['name']);
    if (row['display_name']) return String(row['display_name']);
    if (row['id']) return `Record #${String(row['id'])}`;
    return 'Unnamed Record';
  }

  /** A ticked row with its fields. A row of another page is held as an id only, so its record is read. */
  private async withRecord(row: { id: string }): Promise<{ id: string } | null> {
    if (Object.keys(row).length > 1) return row;
    const record = await this.grid.readRecord(row.id);
    return record && { ...record, id: row.id };
  }

  public async confirmMerge() {
    const svc = this.grid.gridSvc as unknown as MergeableService;
    const mergeFn = svc.merge || svc.mergePersons || svc.mergeCompanies || svc.mergeHouseholds;

    if (!mergeFn) {
      this.alertSvc.showError('Merging is not supported for this data grid.');
      return;
    }

    const selectedRows = this.grid.getSelectedRows();
    if (selectedRows.length !== 2) {
      this.alertSvc.showError('Please select exactly 2 rows to merge.');
      return;
    }

    const [first, second] = selectedRows;
    if (!first || !second) return;
    const row1 = await this.withRecord(first);
    if (!row1) return;
    const row2 = await this.withRecord(second);
    if (!row2) return;
    const name1 = this.getRowDisplayName(row1);
    const name2 = this.getRowDisplayName(row2);

    const primaryChoice = await this.dialogs.choose({
      title: 'Select primary record',
      message:
        'Choose which record you want to keep as the primary record. The other record will be merged into this one and permanently deleted.',
      variant: 'info',
      choices: [
        {
          label: `${name1} (Keep this, merge the other into this)`,
          value: { target: row1, source: row2 },
        },
        {
          label: `${name2} (Keep this, merge the other into this)`,
          value: { target: row2, source: row1 },
        },
      ],
    });

    if (!primaryChoice) return;

    const targetName = this.getRowDisplayName(primaryChoice.target);
    const sourceName = this.getRowDisplayName(primaryChoice.source);

    const base = `Are you sure you want to merge "${sourceName}" into "${targetName}"? This action will permanently delete "${sourceName}" and cannot be undone.`;
    const extra = svc.mergeWarning
      ? await svc.mergeWarning(primaryChoice.target.id, primaryChoice.source.id, {
          target: targetName,
          source: sourceName,
        })
      : null;

    const confirmed = await this.dialogs.confirm({
      title: 'Confirm merge',
      message: extra ? `${base}\n\n${extra}` : base,
      variant: 'warning',
      confirmText: 'Merge',
      cancelText: 'Cancel',
    });

    if (!confirmed) return;

    const end = this.grid._loading.begin();
    try {
      if (typeof svc.merge === 'function') {
        await svc.merge(primaryChoice.target.id, primaryChoice.source.id);
      } else if (typeof svc.mergePersons === 'function') {
        await svc.mergePersons(primaryChoice.target.id, primaryChoice.source.id);
      } else if (typeof svc.mergeCompanies === 'function') {
        await svc.mergeCompanies(primaryChoice.target.id, primaryChoice.source.id);
      } else if (typeof svc.mergeHouseholds === 'function') {
        await svc.mergeHouseholds(primaryChoice.target.id, primaryChoice.source.id);
      } else {
        throw new Error('No merge service method available');
      }

      this.alertSvc.showSuccess(`Merged into "${targetName}"`);
      this.grid.clearAllSelection();
      this.reloadOtherLists();
      await this.grid.reloadAfterChange();
    } catch (err) {
      console.error(err);
      this.alertSvc.showError(err instanceof Error && err.message ? err.message : 'Merge failed');
    } finally {
      end();
    }
  }

  public async confirmDelete(
    selectedRows?: (Partial<RowOf<keyof Models>> & { id: string })[],
  ): Promise<boolean | void> {
    if (this.grid.disableDelete()) {
      this.alertSvc.showError(this.grid.config.messages.noDeletePermission);
      return true;
    }

    const overrideFn = this.grid.confirmDeleteOverride();
    if (overrideFn) {
      const selected = selectedRows || this.grid.getSelectedRows();
      const handled = await overrideFn(selected);
      if (handled === 'cancelled') return true;
      if (handled !== false) {
        await this.reloadAfterDelete();
        return true;
      }
    }

    const sent = await this.actionsSvc.confirmDeleteAndRun({
      _loading: this.grid._loading,
      dialogs: this.dialogs,
      alertSvc: this.alertSvc,
      getSelectedRows: () => selectedRows || this.grid.getSelectedRows(),
      gridSvc: this.grid.gridSvc,
      config: this.grid.config,
    });

    if (!sent) return true; // Cancelled or refused: the same rows are still selected.

    // Also after a failure: some of the rows may be deleted, and their ids must not be sent again.
    await this.reloadAfterDelete();
    return true;
  }

  /** The grid reloads itself; pages in memory that show these records in another list do not. */
  private reloadOtherLists(): void {
    const kind = this.grid.config.recordKind;
    if (kind) this.recordLists.reloadOthers(kind);
  }

  private async reloadAfterDelete(): Promise<void> {
    this.grid.clearAllSelection();
    this.reloadOtherLists();
    await this.grid.reloadAfterChange();
  }

  public doConfirmDelete() {
    void this.confirmDelete();
  }

  public doConfirmMerge() {
    void this.confirmMerge();
  }

  public async confirmExport(): Promise<void> {
    await this.actionsSvc.doExportCsv({
      dialogs: this.dialogs,
      alertSvc: this.alertSvc,
      config: this.grid.config,
      displayedCount: this.grid.displayedCount(),
      totalCount: this.grid.totalCountAll(),
      getTableForExport: () => this.tableForExport(this.grid.rows()),
      queueFullExport: () => this.queueFullExport(),
      logInstantExport: (rowCount) => this.logInstantExport(rowCount),
    });
  }

  public doConfirmExport() {
    void this.confirmExport();
  }

  /**
   * The bulk bar's Export: exactly the selected rows. Rows on screen are written at once. A
   * selection can also hold rows of other pages, of which the grid has only the ids; then the
   * server writes the whole file.
   */
  public async exportSelected(): Promise<void> {
    const ids = this.grid.getSelectedRows().map((row) => row.id);
    if (ids.length === 0) {
      this.alertSvc.showInfo('No rows to export.');
      return;
    }

    const selected = new Set(ids);
    const onScreen = this.grid.rows().filter((row) => selected.has(this.grid.toId(row)));
    if (onScreen.length === selected.size) {
      this.actionsSvc.downloadTable({
        alertSvc: this.alertSvc,
        config: this.grid.config,
        getTableForExport: () => this.tableForExport(onScreen),
        logInstantExport: (rowCount) => this.logInstantExport(rowCount),
      });
      return;
    }

    const end = this.grid._loading.begin();
    try {
      await this.queueExport({ includeArchived: this.grid.archiveMode() }, ids);
      this.alertSvc.showSuccess('Export queued. Download the file from Exports when it’s ready.');
    } catch {
      this.alertSvc.showError(this.grid.config.messages.exportFailed);
    } finally {
      end();
    }
  }

  public async selectAllMatching() {
    try {
      if (!this.fetchCtrl) return;
      const scope = this.fetchCtrl.matchScope();
      const { ids, matched, capped } = await this.fetchCtrl.selectAllMatching();
      // The search or a filter changed while the ids were being fetched. They answer a query
      // whose rows are no longer on screen, so they are dropped instead of becoming the selection.
      if (this.fetchCtrl.matchScope() !== scope) return;
      this.grid.allSelectedIds.set(ids);
      this.grid.allSelectedIdSet.set(new Set(ids));
      // The count shown and acted on is the ids actually HELD. When the server capped the
      // answer, saying `matched` here would promise a bulk action on rows the client does not
      // have — the old behaviour, which silently tagged/deleted only the first page's worth.
      this.grid.allSelectedCount.set(ids.length);
      this.grid.allSelectedMatched.set(matched);
      this.grid.allSelectedCapped.set(capped);
      this.grid.allSelected.set(ids.length > 0);
      if (capped) {
        this.alertSvc.showWarn(
          `Selected the first ${ids.length.toLocaleString()} of ${matched.toLocaleString()} matching rows. Narrow the filter to act on the rest.`,
        );
      } else {
        this.alertSvc.showInfo(`Selected ${ids.length} row(s)`);
      }
    } catch {
      this.alertSvc.showError('Failed to select all rows');
    }
  }

  public async queueFullExport(): Promise<void> {
    // No paging fields at all. The background export job (lib/jobs/handlers/export.handlers.ts)
    // builds and streams its own query and never reads startRow/endRow, so sending a huge span
    // here bought nothing — it just meant the request carried `endRow: 10_000_000`, which any
    // repository that derived a LIMIT from the span would have honoured literally.
    const options = this.dataSvc.buildGetAllOptions({
      searchStr: this.searchSvc.getFilterText(),
      tags: this.grid.selectedTags(),
      issues: this.grid.selectedIssues(),
      filterModel: this.grid.buildFilterModel(),
      sortState: this.grid.sorting(),
      includeArchived: this.grid.archiveMode(),
      advancedFilterModel: this.grid.externalAdvancedFilterModel() || this.grid.buildAdvancedFilterModel(),
      listId: this.grid.activeListId(),
    });
    await this.queueExport(options);
  }

  private async queueExport(options: QueueExportInputType['options'], selectedIds?: string[]): Promise<void> {
    await this.grid.gridSvc.queueExport({
      entity: (this.grid.config.messages.exportEntity ||
        this.grid.config.messages.exportFileName
          .replace('.csv', '')
          .replace(/-/g, '_')) as QueueExportInputType['entity'],
      options,
      columns: this.exportColumnFields(),
      fileName: this.grid.config.messages.exportFileName,
      ...(selectedIds ? { selectedIds } : {}),
    });
  }

  /** Records a direct browser-download export in Exports history so it's consistently listed
   * alongside queued exports — see pplcrm-datagrid. Fire-and-forget: never blocks or fails the
   * download the user already has. */
  public logInstantExport(rowCount: number): void {
    void this.grid.gridSvc
      .logInstantExport({
        entity: (this.grid.config.messages.exportEntity ||
          this.grid.config.messages.exportFileName
            .replace('.csv', '')
            .replace(/-/g, '_')) as QueueExportInputType['entity'],
        fileName: this.grid.config.messages.exportFileName,
        rowCount,
      })
      .catch(() => {
        // Best-effort logging only — the user already has their file.
      });
  }

  /** The fields a CSV holds: those of the columns that are not hidden, each once, with their `exportParts`. */
  private exportColumnFields(): string[] {
    const visibility = this.grid.colVisibility();
    const fields = this.grid.colDefsWithEdit
      .filter((col) => !!col.field && visibility[col.field] !== false)
      .flatMap((col) => [col.field ?? '', ...(col.exportParts ?? [])]);
    return [...new Set(fields)];
  }

  /** These rows, with the columns of an export. Reads through valueGetter, because a
   * column such as a person's Name is computed and is not a property of the row. */
  private tableForExport(gridRows: GridRow[]): GridExportTable {
    const columns = this.exportColumnFields();
    const rows = gridRows.map((row) =>
      columns.map((field) => {
        const col = this.grid.getColDefById(field);
        return col ? this.grid.getCellValue(row, col) : row[field];
      }),
    );
    return { columns, rows };
  }
}
