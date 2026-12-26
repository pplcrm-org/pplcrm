import { Component, input } from '@angular/core';

import { PublicOrgHeader } from '../public-org-header/public-org-header';

/**
 * The frame of every page a supporter opens: the background, the width, the organization's name above
 * the panel, the loading state and the footer. It looks like the pages the server sends itself, such as
 * the donation page (`apps/backend/src/app/lib/public-page-shell.ts`); change both together.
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
    <div class="flex min-h-screen flex-col items-center bg-base-200 px-4 py-8 text-base-content">
      <main class="w-full" [class]="wide() ? 'max-w-[760px]' : 'max-w-[480px]'">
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
  `,
})
export class PublicPage {
  public readonly loading = input(false);
  /** Leave it out while the organization is not known. */
  public readonly orgName = input('');
  /** For a page with more than one short form. */
  public readonly wide = input(false);
}
