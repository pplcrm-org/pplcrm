import { Component, computed, input, output } from '@angular/core';
import { formatNumber } from '../../number-text';

/**
 * The one "Load more" button, at the end of a list that is read in parts. It says how many rows are on
 * screen and how many there are. It draws nothing when every row is shown, so no `@if` is needed round it.
 */
@Component({
  selector: 'pc-load-more',
  template: `
    @if (visible()) {
      <div class="flex justify-center py-2">
        <button
          type="button"
          class="btn btn-outline btn-primary btn-sm h-auto min-h-8 py-1"
          [disabled]="busy()"
          [attr.aria-busy]="busy()"
          (click)="more.emit()"
        >
          @if (busy()) {
            <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
          }
          {{ label() }}
          <span class="font-normal tabular-nums">({{ countText() }})</span>
        </button>
      </div>
    }
  `,
})
export class LoadMore {
  /** How many rows are on screen. */
  public readonly shown = input.required<number>();
  /** How many there are altogether; null when the server does not say. */
  public readonly total = input<number | null>(null);
  /** Only when `total` is unknown: whether there is another part to read. */
  public readonly hasMore = input<boolean>(false);
  /** True while the next part is being read. */
  public readonly busy = input<boolean>(false);
  /** "Show all" where one press shows the rest. */
  public readonly label = input<string>('Load more');
  public readonly more = output<void>();

  protected readonly visible = computed<boolean>(() => {
    const total = this.total();
    return total == null ? this.hasMore() : this.shown() < total;
  });

  protected readonly countText = computed<string>(() => {
    const shown = formatNumber(this.shown());
    const total = this.total();
    return total == null ? `${shown} shown` : `${shown} of ${formatNumber(total)} shown`;
  });
}
