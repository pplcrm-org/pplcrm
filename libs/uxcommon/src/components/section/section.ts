import { Component, input } from '@angular/core';

/**
 * A titled part of a page, separated from the next one by a line and not by a box. For the property column
 * of a record page and for any stack of parts on the white page. Things to do with the whole part stand on
 * the right of the title (`[pc-section-actions]`).
 */
@Component({
  selector: 'pc-section',
  host: { class: 'block border-b border-line py-5 first:pt-0 last:border-b-0 last:pb-0' },
  template: `
    @if (title()) {
      <div class="mb-2 flex items-center justify-between gap-3">
        <h2 class="text-sm font-semibold text-base-content">{{ title() }}</h2>
        <ng-content select="[pc-section-actions]"></ng-content>
      </div>
    }
    <ng-content></ng-content>
  `,
})
export class Section {
  public title = input<string>();
}
