import { Component, input } from '@angular/core';

/** A titled part of a form, separated from the next one by a line and not by a box. */
@Component({
  selector: 'pc-card',
  host: { class: 'block border-b border-line pb-6 last:border-b-0 last:pb-0' },
  template: `
    @if (title() || subtitle()) {
      <div class="mb-3 flex items-start justify-between gap-4">
        <div class="min-w-0">
          @if (title()) {
            <h2 class="text-sm font-semibold text-base-content">{{ title() }}</h2>
          }
          @if (subtitle()) {
            <p class="mt-0.5 text-xs text-base-content/70">{{ subtitle() }}</p>
          }
        </div>
        <div class="flex max-w-full shrink-0 flex-wrap items-center gap-2">
          <ng-content select="[pc-card-actions]"></ng-content>
        </div>
      </div>
    }
    <div class="space-y-4">
      <ng-content></ng-content>
    </div>
  `,
})
export class Card {
  public title = input<string>();
  public subtitle = input<string>();
}
