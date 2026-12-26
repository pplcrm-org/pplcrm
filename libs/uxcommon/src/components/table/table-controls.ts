import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, input, viewChild } from '@angular/core';

import { EmptyState } from '../empty-state/empty-state';
import { Icon } from '../icons/icon';
import type { PcIconNameType } from '../icons/icons.index';
import type { TableFilterable, TableSorter } from './table-view';

/** A column heading that sorts: `<th pcSortHeader="donor" [view]="view">Donor</th>`. */
@Component({
  // An attribute on the <th>: a browser drops any other element from a table row.
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: 'th[pcSortHeader]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { '[attr.aria-sort]': 'state()' },
  template: `
    <!-- text-transform: a button does not inherit the header's capitals by itself -->
    <button
      type="button"
      class="inline-flex cursor-pointer items-center gap-1 text-left [text-transform:inherit]"
      (click)="view().toggleSort(pcSortHeader())"
    >
      <ng-content />
      <pc-icon [name]="icon()" [size]="4" aria-hidden="true" />
    </button>
  `,
})
export class SortHeader<K extends string> {
  /** The key of this column in the `sort` option of `createTableView`. */
  public readonly pcSortHeader = input.required<K>();
  public readonly view = input.required<TableSorter<K>>();

  protected readonly state = computed(() => this.view().ariaSort(this.pcSortHeader()));
  protected readonly icon = computed<PcIconNameType>(() => {
    if (this.state() === 'none') return 'none';
    return this.state() === 'ascending' ? 'chevron-up' : 'chevron-down';
  });
}

/** The filter box above a table, with "3 of 120 shown" beside it while something is typed. */
@Component({
  selector: 'pc-table-filter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <div class="flex flex-wrap items-center gap-3">
      <label class="input input-bordered input-sm w-full gap-2 sm:w-64">
        <pc-icon name="magnifying-glass" [size]="4" class="text-base-content/50" />
        <input
          #box
          type="search"
          autocomplete="off"
          [attr.aria-label]="label()"
          [placeholder]="label()"
          [value]="view().typed()"
          (input)="view().setTyped(box.value)"
        />
      </label>
      <!-- Always in the page: a screen reader reads a change of this text, not its first appearance. -->
      <p class="text-xs tabular-nums text-base-content/60" role="status">
        @if (view().filtering()) {
          {{ view().shown() }} of {{ view().total() }} shown
        }
      </p>
    </div>
  `,
})
export class TableFilter {
  /** What the rows are, in the plural: "pledges" gives "Filter pledges". */
  public readonly noun = input.required<string>();
  public readonly view = input.required<TableFilterable>();

  protected readonly label = computed(() => `Filter ${this.noun()}`);
  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');

  constructor() {
    // "Clear filter" disappears when it is used, so the focus goes back to the box.
    let seen: number | undefined;
    effect(() => {
      const clears = this.view().clears();
      if (seen !== undefined && clears !== seen) this.box().nativeElement.focus();
      seen = clears;
    });
  }
}

/** What a table shows when the filter matches no row. Goes in a cell that spans the table. */
@Component({
  selector: 'pc-table-no-match',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState],
  template: `
    <pc-empty-state icon="funnel" [bordered]="false" [title]="title()">
      <button type="button" class="btn btn-sm btn-outline btn-primary" (click)="view().clear()">Clear filter</button>
    </pc-empty-state>
  `,
})
export class TableNoMatch {
  /** What the rows are, in the plural: "pledges" gives "No pledges match “…”". */
  public readonly noun = input.required<string>();
  public readonly view = input.required<TableFilterable>();

  protected readonly title = computed(() => `No ${this.noun()} match “${this.view().typed().trim()}”`);
}
