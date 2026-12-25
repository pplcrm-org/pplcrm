import { Component, inject } from '@angular/core';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { provideDataGridConfig } from '@frontend/shared/components/datagrid/datagrid.tokens';
import { SECONDARY_CELL_CLASS } from '@frontend/shared/components/datagrid/grid-defaults';
import type { CellParams, ColumnDef as ColDef } from '@frontend/shared/components/datagrid/grid-defaults';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { EVENT_FILTER_FIELDS } from '@common';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { placesTaken } from '../../events/ui/places-taken';
import { ShiftsService } from '../services/shifts-service';

/** Every volunteer shift: upcoming ones, or past ones from the archive button. */
@Component({
  selector: 'pc-shifts-grid',
  imports: [DataGrid, GridHeaderComponent],
  host: { class: 'block h-full' },
  template: `
    <div class="mx-auto flex h-full min-h-0 w-full max-w-7xl flex-col p-6">
      <pc-grid-header
        title="Shifts"
        description="Shifts volunteers sign up for, with the people coming to each one."
        helpArticle="events-shifts"
      />
      <pc-datagrid
        class="min-h-0 flex-1"
        [colDefs]="col"
        [filterFields]="filterFields"
        addRoute="/shifts/add"
        viewRoute="/shifts"
        [disableView]="false"
        [enableSelection]="false"
        [disableImport]="true"
        [disableExport]="true"
        [showColumnsButton]="false"
        [showQueryBuilder]="false"
        [showArchiveIcon]="true"
        archiveIcon="archive-box-arrow-down"
        archiveTip="See past shifts"
      ></pc-datagrid>
    </div>
  `,
  providers: [
    { provide: AbstractAPIService, useExisting: ShiftsService },
    provideDataGridConfig({
      messages: {
        loadFailed: 'We couldn’t load your shifts. Refresh the page to try again.',
        entityNoun: 'shift',
        entityNounPlural: 'shifts',
        empty: {
          title: 'No upcoming shifts',
          hint: 'Create one to see it here. Past ones have their own list.',
        },
        archiveEmpty: { title: 'No past shifts', hint: 'They move here once they end.' },
      },
    }),
  ],
})
export class ShiftsGridComponent {
  private readonly dates = inject(DateFormatService);

  protected readonly filterFields = EVENT_FILTER_FIELDS;

  /** Read-only: changes are made on the shift's own page, which checks times and places. */
  protected readonly col: ColDef[] = [
    { field: 'name', headerName: 'Name', editable: false, doorColumn: true, noHide: true, flex: true, minWidth: 220 },
    {
      field: 'start_time',
      headerName: 'Starts',
      editable: false,
      width: 260,
      cellClass: `${SECONDARY_CELL_CLASS} tabular-nums`,
      valueFormatter: (params: CellParams) => this.dates.formatDateTime(params.value as Date | string | null),
    },
    { field: 'location_address', headerName: 'Location', editable: false, width: 240, cellClass: SECONDARY_CELL_CLASS },
    {
      field: 'volunteers_count',
      headerName: 'Signed up',
      editable: false,
      width: 140,
      cellClass: 'tabular-nums',
      valueFormatter: (params: CellParams) => placesTaken(params.value, params.data?.['capacity']),
    },
  ];
}
