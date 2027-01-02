import { Component, input, output } from '@angular/core';
import { Icon } from '@icons/icon';
import { GRID_FILTER_OPERATORS, type GridFilterOption } from '@common';
import type { GridFilterInput } from '../types';

@Component({
  selector: 'pc-dg-filter-panel',
  imports: [Icon],
  templateUrl: 'datagrid-filter-panel.html',
})
export class DataGridFilterPanelComponent {
  public apply = output<void>();
  public changeOp = output<{ field: string; op: string }>();
  public changeValue = output<{ field: string; value: unknown }>();
  public clear = output<void>();
  public closePanel = output<void>();
  public openAdvanced = output<void>();
  public hasActiveFilters = input<boolean>(false);
  public inputTypeFor = input<(field: string) => GridFilterInput>((_f) => 'text');
  public isCount = input<(field: string) => boolean>((_f) => false);
  public labelFor = input<(field: string) => string>((f) => f);
  public noteFor = input<(field: string) => string | null>((_f) => null);
  public optionsFor = input<(field: string) => readonly GridFilterOption[] | null>((_f) => null);
  public operatorsFor = input<(field: string) => readonly GridFilterOption[]>((_f) => GRID_FILTER_OPERATORS.text);
  public panelFields = input<string[]>([]);
  public showAdvanced = input<boolean>(true);
  public panelFilters = input<Record<string, { op: string; value: unknown }>>({});
}
