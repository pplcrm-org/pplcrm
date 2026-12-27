import { Component, computed, input } from '@angular/core';
import { Icon } from '@icons/icon';

import { formatNumber } from '../../number-text';

/** The arrow's column is kept in a row without one, so that all the numbers end at the same edge. */
const PHONE_ROW =
  'max-md:grid max-md:min-h-15 max-md:grid-cols-[minmax(0,1fr)_auto_1rem] max-md:content-center max-md:items-center max-md:gap-x-3 max-md:px-3.5 max-md:py-2.5';
const PHONE_TITLE = 'max-md:col-start-1 max-md:text-sm max-md:font-medium max-md:text-base-content';
const PHONE_VALUE = 'max-md:col-start-2 max-md:row-span-2 max-md:row-start-1 max-md:mt-0 max-md:text-base';

/**
 * One number with its name above and one line about it below. Several of them stand in a `pc-stat-strip`.
 *
 * With `phoneRow` it is a row on a phone, where nothing hovers: name and line on the left, number on the right.
 * `link` ends the row in an arrow, for a card inside a link or a button; `plain` has none, for a number that
 * opens nothing. Put the cards in a `pc-phone-rows`.
 */
@Component({
  selector: 'pc-stat-card',
  imports: [Icon],
  host: {
    class: 'block min-w-0 px-3 py-1',
    '[class]': "phoneRow() ? PHONE_ROW : ''",
  },
  template: `
    @if (title()) {
      <div class="text-xs text-base-content/70" [class]="titleClass()">{{ title() }}</div>
    }
    @if (loading()) {
      <!-- Known-shape placeholder for the value: a skeleton block, never a spinner (§3). -->
      <div class="skeleton mt-2 h-6 w-14 rounded" [class]="phoneRow() ? PHONE_VALUE : ''"></div>
    } @else {
      <div class="mt-1 text-xl font-semibold tabular-nums" [class]="valueClass()" [textContent]="shownValue()"></div>
    }
    <div class="text-2xs text-base-content/60" [class]="phoneRow() ? 'max-md:col-start-1 max-md:row-start-2' : ''">
      @if (description()) {
        <span>{{ description() }}</span>
      }
      <ng-content select="[pc-stat-desc]"></ng-content>
    </div>
    @if (phoneRow() === 'link') {
      <pc-icon
        name="chevron-right"
        [size]="4"
        class="text-base-content/60 md:hidden max-md:col-start-3 max-md:row-span-2 max-md:row-start-1"
      />
    }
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
  /** On a phone, a row in a `pc-phone-rows`: `link` with an arrow at its end, `plain` without one. */
  public phoneRow = input<'link' | 'plain'>();

  protected readonly PHONE_ROW = PHONE_ROW;
  protected readonly PHONE_VALUE = PHONE_VALUE;
  protected readonly valueClass = computed(() =>
    this.phoneRow() ? `${this.valueColorClass()} ${PHONE_VALUE}` : this.valueColorClass(),
  );

  protected readonly titleClass = computed(() => (this.phoneRow() ? PHONE_TITLE : ''));

  protected readonly shownValue = computed<string | undefined>(() => {
    const value = this.value();
    return typeof value === 'number' ? formatNumber(value) : value;
  });
}
