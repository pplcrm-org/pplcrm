import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** The frame of every page a supporter opens: the background, the width, the loading state and the footer. */
@Component({
  selector: 'pc-public-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex min-h-screen flex-col items-center bg-base-200 px-4 py-10 text-base-content">
      <main class="w-full" [class]="wide() ? 'max-w-[760px]' : 'max-w-[440px]'">
        @if (loading()) {
          <div class="flex justify-center py-20" role="status">
            <span class="loading loading-spinner loading-lg text-primary" aria-hidden="true"></span>
            <span class="sr-only">Loading…</span>
          </div>
        } @else {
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
  /** For a page with more than one short form. */
  public readonly wide = input(false);
}
