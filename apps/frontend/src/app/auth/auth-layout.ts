import { Component, input } from '@angular/core';
import { Alerts } from '@uxcommon/components/alerts/alerts';

/**
 * The signed-out shell: a white card on the brand wash (.pc-auth-canvas and .pc-auth-card in
 * styles.css), the same background as the marketing home page.
 *
 * Deliberately pinned to one appearance. `data-theme="light"` is not a theme choice the viewer
 * can change: the auth surface does not follow the app's light/dark toggle. Projected copy uses
 * the ordinary theme tokens, which resolve to the light values in here.
 */
@Component({
  selector: 'pc-auth-layout',
  imports: [Alerts],
  template: `
    <div class="pc-auth-canvas flex min-h-screen text-base-content" data-theme="light">
      <main class="pc-auth-card m-auto w-[26rem] max-w-[calc(100vw-2rem)] px-6 pb-7 pt-8 sm:px-9">
        <img class="mx-auto mb-6 w-[168px]" src="assets/logo.png" alt="pplCRM" />
        <pc-alerts />
        @if (heading()) {
          <div class="mb-5 text-center">
            <h1 class="text-[22px] font-bold leading-tight tracking-tight">{{ heading() }}</h1>
            @if (subheading()) {
              <p class="mt-1.5 text-[13px] text-base-content/70">{{ subheading() }}</p>
            }
          </div>
        }
        <ng-content />
      </main>
    </div>
  `,
})
export class AuthLayoutComponent {
  /** Page title above the form. Leave out where the projected content carries its own heading. */
  public readonly heading = input<string>();
  public readonly subheading = input<string>();
}
