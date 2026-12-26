import { Component, inject, signal } from '@angular/core';
import { DataGrid } from '../datagrid';
import { Icon } from '@icons/icon';

@Component({
  selector: 'pc-dg-bulk-bar',
  imports: [Icon],
  templateUrl: 'datagrid-bulk-bar.html',
})
export class DataGridBulkBarComponent {
  public readonly grid = inject(DataGrid);
  /** Whether the existing tags are offered: while typing, until one is chosen. */
  protected readonly suggesting = signal(false);

  protected onType(value: string): void {
    this.grid.bulkTagValue.set(value);
    this.suggesting.set(true);
  }

  protected pick(tag: string): void {
    this.grid.bulkTagValue.set(tag);
    this.suggesting.set(false);
  }
}
