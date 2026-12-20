import { Component, inject } from '@angular/core';
import { DataGrid } from '../datagrid';
import { Icon } from '@icons/icon';

@Component({
  selector: 'pc-dg-bulk-bar',
  imports: [Icon],
  templateUrl: 'datagrid-bulk-bar.html',
})
export class DataGridBulkBarComponent {
  public readonly grid = inject(DataGrid);
}
