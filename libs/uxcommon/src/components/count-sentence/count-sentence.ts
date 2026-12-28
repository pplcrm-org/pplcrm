import { Component, computed, input } from '@angular/core';
import { formatNumber } from '../../number-text';

/**
 * How many records a list page holds: "5,012 total", the page's own `totalSentence`, or "43 match your
 * filters" while a filter is active. `pc-grid-header` shows it under the page name; the pages with the
 * People, Households and Companies tabs show it at the right end of their filter row.
 */
@Component({
  selector: 'pc-count-sentence',
  host: { class: 'block text-xs tabular-nums text-muted', 'aria-live': 'polite' },
  template: `{{ text() }}`,
})
export class CountSentence {
  /** Row count for the current query; null while unknown, and where the page states the total elsewhere. */
  public readonly totalCount = input<number | null>(null);

  /** Whether any user-applied filter is narrowing the results. */
  public readonly filtered = input<boolean>(false);

  /** The page's own words for the unfiltered total; stands after the matched count while a filter is active. */
  public readonly totalSentence = input<string | null>(null);

  protected readonly text = computed<string>(() => {
    const count = this.totalCount();
    const sentence = this.totalSentence();
    if (count !== null && this.filtered()) {
      const matched = count === 1 ? '1 matches your filters' : `${formatNumber(count)} match your filters`;
      return sentence ? `${matched} · ${sentence}` : matched;
    }
    if (sentence) return sentence;
    return count === null ? '' : `${formatNumber(count)} total`;
  });
}
