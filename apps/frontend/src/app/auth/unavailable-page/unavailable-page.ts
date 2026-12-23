import { Component } from '@angular/core';

import { AuthLayoutComponent } from '../auth-layout';

/**
 * Shown in place of a signed-in page when the server gave no answer about the session at start-up.
 * The guard keeps the requested address in the address bar, so reloading asks for the same page.
 */
@Component({
  selector: 'pc-unavailable-page',
  imports: [AuthLayoutComponent],
  template: `
    <pc-auth-layout
      heading="We can't load pplCRM right now"
      subheading="The server did not answer, or it is receiving too many requests. You have not been signed out. Wait a minute, then try again."
    >
      <button type="button" class="btn btn-primary w-full" (click)="retry()">Try again</button>
    </pc-auth-layout>
  `,
})
export class UnavailablePage {
  protected retry(): void {
    // Opened by its own address there is no page to return to, and reloading would show this again.
    if (window.location.pathname === '/unavailable') window.location.assign('/');
    else window.location.reload();
  }
}
