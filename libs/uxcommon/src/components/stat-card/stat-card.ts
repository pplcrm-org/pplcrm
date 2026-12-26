import { Component, computed, input } from '@angular/core';

import { formatNumber } from '../../number-text';

/** One number with its name above and one line about it below. Several of them stand in a `pc-stat-strip`. */
@Component({
  selector: 'pc-stat-card',
  host: { class: 'block min-w-0 px-3 py-1' },
  template: `
    @if (title()) {
      <div class="text-xs text-base-content/70">{{ title() }}</div>
    }
    @if (loading()) {
      <!-- Known-shape placeholder for the value: a skeleton block, never a spinner (§3). -->
      <div class="skeleton mt-2 h-6 w-14 rounded"></div>
    } @else {
      <div class="mt-1 text-xl font-semibold tabular-nums" [class]="valueColorClass()">{{ shownValue() }}</div>
    }
    <div class="text-2xs text-base-content/60">
      @if (description()) {
        <span>{{ description() }}</span>
      }
      <ng-content select="[pc-stat-desc]"></ng-content>
    </div>
  `,
})
export class StatCard {
  public title = input<string>();
  /** A number is written with thousands separators; text is shown as it is. */
  public value = input<string | number>();
  /** When true, the value renders as a skeleton block instead of a number/spinner. */
  public loading = input<boolean>(false);
  public description = input<string>();
  public valueColorClass = input<string>('text-base-content');

  protected readonly shownValue = computed<string | undefined>(() => {
    const value = this.value();
    return typeof value === 'number' ? formatNumber(value) : value;
  });
}
