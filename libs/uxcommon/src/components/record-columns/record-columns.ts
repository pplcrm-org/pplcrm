import { Component, input } from '@angular/core';

/**
 * The body of a record page: its tabs and working parts on the left, its properties (`[pc-record-aside]`, a
 * stack of `pc-section`) in a narrow column on the right. The properties come first in the document, so on a
 * phone they stand above the tabs.
 */
@Component({
  selector: 'pc-record-columns',
  host: { class: 'grid grid-cols-1 items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_21.25rem]' },
  template: `
    <aside class="min-w-0 lg:col-start-2 lg:row-start-1" [class.max-lg:order-last]="workFirst()" aria-label="Details">
      <ng-content select="[pc-record-aside]"></ng-content>
    </aside>
    <div class="flex min-w-0 flex-col gap-8 lg:col-start-1 lg:row-start-1">
      <ng-content></ng-content>
    </div>
  `,
})
export class RecordColumns {
  /** On a phone, show the working part above the properties. For a page people work through on site. */
  public workFirst = input<boolean>(false);
}
