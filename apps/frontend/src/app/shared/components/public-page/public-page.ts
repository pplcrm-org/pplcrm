import { Component, DestroyRef, ElementRef, afterNextRender, inject, input, viewChild } from '@angular/core';

import { isFramed, reportFrameHeight } from '../../embed-code';
import { PublicOrgHeader } from '../public-org-header/public-org-header';

/**
 * The frame of every page a supporter opens: the background, the width, the organization's name above
 * the panel, the loading state and the footer. It looks like the pages the server sends itself, such as
 * the donation page (`apps/backend/src/app/lib/public-page-shell.ts`); change both together.
 *
 * Inside a frame on somebody else's website it tells that website how tall it is, so that the frame
 * fits (`shared/embed-code.ts`). The height is that of `#content`, not of the background around it:
 * the background fills the frame, so it would never get shorter again.
 */
@Component({
  selector: 'pc-public-page',
  imports: [PublicOrgHeader],
  // In the dark theme a panel here is lighter than the page. Inside the CRM it is the other way round,
  // so the two surface colours change places for everything on the page, fields included.
  styles: `
    :host-context([data-theme='dark']) {
      --color-base-100: #131e31;
      --color-base-200: #0b1220;
    }
  `,
  template: `
    <div class="min-h-screen bg-base-200 text-base-content">
      <div #content class="flex flex-col items-center px-4 py-8">
        <main class="w-full" [class]="wide() ? 'max-w-190' : 'max-w-120'">
          @if (loading()) {
            <div class="flex justify-center py-20" role="status">
              <span class="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
              <span class="sr-only">Loading…</span>
            </div>
          } @else {
            @if (orgName(); as name) {
              <pc-public-org-header class="mb-5 block" [name]="name" />
            }
            <ng-content />
          }
        </main>
        <footer class="mt-6 text-center text-xs text-base-content/65">
          Powered by
          <a class="link link-hover" href="https://pplcrm.com" target="_blank" rel="noopener">pplCRM</a>
        </footer>
      </div>
    </div>
  `,
})
export class PublicPage {
  public readonly loading = input(false);
  /** Leave it out while the organization is not known. */
  public readonly orgName = input('');
  /** For a page with more than one short form. */
  public readonly wide = input(false);

  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');

  constructor() {
    if (!isFramed()) return;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => destroyRef.onDestroy(reportFrameHeight(this.content().nativeElement)));
  }
}
