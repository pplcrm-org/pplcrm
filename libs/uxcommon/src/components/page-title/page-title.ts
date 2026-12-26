import { Directive } from '@angular/core';

/**
 * The name of a list page, on its `h1`. From 640 px the top bar shows the breadcrumb trail, which names the
 * page, so there the heading is for screen readers only. On a phone the top bar has no trail, and the
 * heading is visible.
 */
@Directive({
  selector: 'h1[pcPageTitle]',
  host: { class: 'text-xl font-semibold tracking-tight text-base-content sm:sr-only' },
})
export class PageTitle {}
