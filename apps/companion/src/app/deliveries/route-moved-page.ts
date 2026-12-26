import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

import { GateScreen } from '../gate/gate-screen';

/**
 * The old delivery-route links (/r/:token) retired with the driving-route system
 * (turfs-absorb-deliveries Phase 4): delivery work now goes out as delivery outings in
 * the same companion app canvassers use, reached by /t/:token links or the /canvass home.
 * An old link cannot be resolved to its replacement here — the replacement is a personal
 * link that was sent to the volunteer when the outing was re-assigned — so this page says
 * exactly that instead of a bare dead-link error.
 */
@Component({
  selector: 'pc-route-moved-page',
  imports: [GateScreen, RouterLink],
  template: `
    <pc-gate-screen icon="paper-airplane" heading="This link has moved">
      <p pcGateText class="text-base-content/70">
        Check your messages for a newer link from your organizer. If you have delivered with us before, your outing may
        already be waiting for you here.
      </p>
      <a routerLink="/canvass" class="btn btn-primary w-full">Open my outings</a>
    </pc-gate-screen>
  `,
})
export class RouteMovedPage {}
