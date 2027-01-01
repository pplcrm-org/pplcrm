import { Component, computed, input } from '@angular/core';
import type { DataGrid } from '../datagrid';
import type { ColumnDef as ColDef } from '../grid-defaults';
import type { Models } from '../../../../../../../../libs/common/src/lib/kysely.models';

/**
 * Column visibility dropdown shared by the mobile and desktop toolbars.
 * Rendered as the projected content of a `pc-grid-tool-btn` dropdown, so it
 * uses `display: contents` to stay a direct child of the DaisyUI `<details>`.
 *
 * The grid is passed in as an input rather than injected: as projected
 * content it does not reliably resolve the same `DataGrid` instance.
 *
 * `getColDefsForToolbar()` returns a plain (non-signal) array that is filled
 * in after init, so as an isolated component this would render once and stay
 * empty. `cols` reads the reactive `getColVisibilityMap()` (the colVisibility
 * signal) to recompute once the columns are populated.
 */
@Component({
  selector: 'pc-dg-columns-dropdown',
  template: `
    <ul
      class="dropdown-content pc-overlay pc-dropdown-sheet menu sm:rounded-box z-[1] flex-nowrap sm:max-h-[70vh] sm:w-64 sm:overflow-y-auto p-2"
    >
      <!-- flex-row beats DaisyUI's .menu li column stacking so the three
           bulk actions sit on one row. -->
      <li class="px-2 py-1 flex flex-row flex-wrap gap-2">
        <button i18n class="btn btn-ghost btn-xs" (click)="grid().showAllColsPublic()">Show all</button>
        <button i18n class="btn btn-ghost btn-xs" (click)="grid().hideAllColsPublic()">Hide all</button>
        <button i18n class="btn btn-ghost btn-xs" (click)="grid().resetAllWidthsPublic()">Reset widths</button>
      </li>
      @for (col of cols(); track col.field) {
        @if (col.field) {
          <li>
            <label tabindex="-1" class="label cursor-pointer justify-start gap-2">
              <input
                type="checkbox"
                class="checkbox checkbox-xs"
                [checked]="grid().getColVisibilityMap()[col.field!] !== false"
                (change)="grid().toggleColPublic(col.field!, $any($event.target).checked)"
              />
              <span>{{ col.headerName || col.field }}</span>
            </label>
          </li>
        }
      }
    </ul>
  `,
  styles: [
    `
      :host {
        display: contents;
      }
    `,
  ],
})
export class DataGridColumnsDropdownComponent {
  public readonly grid = input.required<DataGrid<keyof Models, unknown>>();

  protected readonly cols = computed<ColDef[]>(() => {
    // Establish a reactive dependency on the colVisibility signal so the list
    // recomputes once the (non-signal) column defs are populated after init.
    this.grid().getColVisibilityMap();
    return this.grid().getColDefsForToolbar();
  });
}
