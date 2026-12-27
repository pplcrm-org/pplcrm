import { Component, input } from '@angular/core';

import { GateScreen } from './gate-screen';

/**
 * Friendly dead-link page (spec §5): shown for unknown URLs and for tokens
 * that are expired or revoked. Never a bare 401 — a volunteer standing on a
 * porch gets told what to do next, not an error code.
 */
@Component({
  selector: 'pc-dead-link-page',
  imports: [GateScreen],
  template: `
    <pc-gate-screen icon="exclamation-circle" tone="neutral" heading="This link isn’t active">
      <p pcGateText class="text-base-content/70">
        It may have expired or been replaced. Ask {{ organizerName() || 'your organizer' }} to send you a new one.
      </p>
      <ng-content />
    </pc-gate-screen>
  `,
})
export class DeadLinkPage {
  public readonly organizerName = input<string | null>(null);
}
