import { Component, inject } from '@angular/core';
import { DataGrid } from '@frontend/shared/components/datagrid/datagrid';
import { provideDataGridConfig } from '@frontend/shared/components/datagrid/datagrid.tokens';
import { SECONDARY_CELL_CLASS } from '@frontend/shared/components/datagrid/grid-defaults';
import type { CellParams, ColumnDef as ColDef } from '@frontend/shared/components/datagrid/grid-defaults';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { TabBar } from '@uxcommon/components/tabs/tabs';
import { EVENT_FILTER_FIELDS } from '@common';

import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { EventsFrontendService } from '../services/events-frontend-service';
import { EVENT_TABS, placesTaken, START_TIME_SUFFIX } from './event-tabs';

/** Every event page: upcoming ones, or past ones from the archive button. */
@Component({
  selector: 'pc-events-grid',
  imports: [DataGrid, GridHeaderComponent, TabBar],
  host: { class: 'block h-full' },
  template: `
    <div class="mx-auto flex h-full min-h-0 w-full max-w-7xl flex-col p-6">
      <pc-grid-header
        title="Events & shifts"
        description="Event pages guests register for, and shifts volunteers sign up for."
        helpArticle="events-shifts"
      />
      <pc-tab-bar class="mb-6" [tabs]="tabs" />
      <pc-datagrid
        class="min-h-0 flex-1"
        [colDefs]="col"
        [filterFields]="filterFields"
        addRoute="/events/pages/add"
        viewRoute="/events/pages"
        [disableView]="false"
        [enableSelection]="false"
        [disableImport]="true"
        [disableExport]="true"
        [showColumnsButton]="false"
        [showQueryBuilder]="false"
        [showArchiveIcon]="true"
        archiveIcon="archive-box-arrow-down"
        archiveTip="See past events"
      ></pc-datagrid>
    </div>
  `,
  providers: [
    { provide: AbstractAPIService, useExisting: EventsFrontendService },
    provideDataGridConfig({
      messages: {
        loadFailed: 'We couldn’t load your event pages. Refresh the page to try again.',
        entityNoun: 'event page',
        entityNounPlural: 'event pages',
        empty: { title: 'No upcoming event pages', hint: 'Create one to see it here. Past ones have their own list.' },
        archiveEmpty: { title: 'No past event pages', hint: 'They move here once they end.' },
      },
    }),
  ],
})
export class EventsGridComponent {
  private readonly dates = inject(DateFormatService);

  protected readonly tabs = EVENT_TABS;
  protected readonly filterFields = EVENT_FILTER_FIELDS;

  /** Read-only: changes are made on the event's own page, which checks times and places. */
  protected readonly col: ColDef[] = [
    { field: 'name', headerName: 'Name', editable: false, doorColumn: true, noHide: true, flex: true, minWidth: 220 },
    {
      field: 'start_time',
      headerName: 'Starts',
      editable: false,
      width: 230,
      cellClass: `${SECONDARY_CELL_CLASS} tabular-nums`,
      valueFormatter: (params: CellParams) =>
        this.dates.format(params.value as Date | string | null, this.dates.pattern() + START_TIME_SUFFIX),
    },
    { field: 'location_address', headerName: 'Location', editable: false, width: 240, cellClass: SECONDARY_CELL_CLASS },
    {
      field: 'registrations_count',
      headerName: 'Registered',
      editable: false,
      width: 140,
      cellClass: 'tabular-nums',
      valueFormatter: (params: CellParams) => placesTaken(params.value, params.data?.['capacity']),
    },
    {
      field: 'is_published',
      headerName: 'Page',
      editable: false,
      width: 120,
      cellClass: SECONDARY_CELL_CLASS,
      valueFormatter: (params: CellParams) => (params.value ? 'Published' : 'Draft'),
    },
  ];
}
