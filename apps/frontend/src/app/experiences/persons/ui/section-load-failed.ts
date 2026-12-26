import { Component, input, output } from '@angular/core';

/** Says that one section of the person page could not be loaded, and loads that section again. */
@Component({
  selector: 'pc-section-load-failed',
  template: `
    <div class="flex flex-wrap items-center gap-3 text-xs text-base-content" role="status">
      <span>We couldn’t load {{ what() }}.</span>
      <button type="button" class="btn btn-outline btn-primary btn-xs" [disabled]="busy()" (click)="retry.emit()">
        Try again
      </button>
    </div>
  `,
})
export class SectionLoadFailed {
  /** The words after "We couldn’t load", for example "donations". */
  readonly what = input.required<string>();
  readonly busy = input(false);
  readonly retry = output();
}
