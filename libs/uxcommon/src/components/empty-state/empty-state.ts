import { Component, input } from '@angular/core';
import { Icon } from '@icons/icon';
import { PcIconNameType } from '@icons/icons.index';

/**
 * The one empty-state idiom (design §3): icon + sentence naming the cause +
 * ONE projected action button. Never italic grey placeholder text.
 *
 * `bordered` (default) draws the dashed full-surface container; turn it off
 * when the surrounding surface (a table cell, a card body) already frames it.
 * `compact` is one small row without a frame, for a panel, a tab, a side column or a dialog.
 */
@Component({
  selector: 'pc-empty-state',
  imports: [Icon],
  template: `
    <div
      class="flex items-center text-center"
      [class]="
        compact()
          ? 'flex-wrap justify-center gap-x-3 gap-y-2 px-4 py-4'
          : bordered()
            ? 'flex-col gap-3 rounded-xl border border-dashed border-base-300 px-4 py-16'
            : 'flex-col gap-3 px-4 py-16'
      "
    >
      <pc-icon [name]="icon()" [size]="compact() ? 4 : 8" class="shrink-0 opacity-30" />
      <span [class]="compact() ? 'text-xs' : 'text-base font-medium'">{{ title() }}</span>
      @if (hint(); as h) {
        <span class="opacity-70" [class]="compact() ? 'text-xs' : 'text-sm'">{{ h }}</span>
      }
      <ng-content />
    </div>
  `,
})
export class EmptyState {
  public readonly bordered = input<boolean>(true);
  public readonly compact = input<boolean>(false);
  public readonly hint = input<string>();
  public readonly icon = input.required<PcIconNameType>();
  public readonly title = input.required<string>();
}
