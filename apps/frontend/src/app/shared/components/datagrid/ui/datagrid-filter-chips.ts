import { Component, inject, signal } from '@angular/core';
import { DataGrid } from '../datagrid';
import { Icon } from '@icons/icon';
import { DataGridFilterDropdownComponent } from './datagrid-filter-dropdown';
import { MultiselectFilterComponent } from './multiselect-filter';
import { SingleselectFilterComponent } from './singleselect-filter';

@Component({
  selector: 'pc-dg-filter-chips',
  imports: [Icon, DataGridFilterDropdownComponent, MultiselectFilterComponent, SingleselectFilterComponent],
  templateUrl: 'datagrid-filter-chips.html',
})
export class DataGridFilterChipsComponent {
  public readonly grid = inject(DataGrid);
  protected readonly openOnPhone = signal(false);
}
