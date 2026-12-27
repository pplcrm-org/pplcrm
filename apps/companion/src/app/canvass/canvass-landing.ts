import { Component, computed, inject } from '@angular/core';

import { CanvassStore } from './canvass-store';
import { firstNameOf } from './canvass-ui';
import { Icon } from '@icons/icon';

/**
 * Landing view (spec §3.3): who am I signed in as, what am I assigned, and one
 * primary action. The escape hatch below the fold covers the forwarded-link
 * case the access layer can't ("this is Sam's link, not mine").
 */
@Component({
  selector: 'pc-canvass-landing',
  imports: [Icon],
  host: { class: 'flex flex-1 flex-col' },
  template: `
    @if (store.payload(); as payload) {
      <div class="flex flex-1 flex-col justify-center gap-6 p-6">
        <header class="flex flex-col gap-2 text-center">
          <p class="pc-eyebrow">{{ payload.campaign_name }}</p>
          <h1 class="text-2xl font-bold">You’re assigned {{ payload.turf_name }}</h1>
          <p class="text-base-content/70">
            {{ store.stats().doors_total }}
            {{ store.stats().doors_total === 1 ? store.words().door : store.words().doors }}
            @if (store.mode() !== 'delivery') {
              · {{ peopleCount() }} {{ peopleCount() === 1 ? 'person' : 'people' }}
            }
          </p>
        </header>

        <div class="pc-panel p-4 text-center">
          <p class="font-medium">Signed in as {{ payload.canvasser_name }}</p>
          <p class="mt-1 text-xs text-base-content/70">Results save under your name and sync to pplCRM.</p>
        </div>

        <!-- Said before the phone asks for the location, so that the question makes sense. -->
        <div class="flex items-start gap-3 pc-panel p-4">
          <pc-icon name="map-pin" [size]="5" class="mt-0.5 shrink-0 text-primary" />
          <div>
            <p class="font-medium">Your campaign sees where you are</p>
            <p class="mt-1 text-xs text-base-content/70">
              From when you press {{ store.words().start }} until you end your shift, this phone sends your location to
              the campaign about once a minute. It shows the organizer who is where. If your phone asks and you say no,
              you can still record results.
            </p>
          </div>
        </div>

        <button type="button" class="btn btn-primary w-full" (click)="store.startShift()">
          {{ store.words().start }}
        </button>

        <p class="text-center text-xs text-base-content/60">
          Not {{ firstName() }}? Ask your organizer to send you your own link.
        </p>
      </div>
    }
  `,
})
export class CanvassLanding {
  protected readonly store = inject(CanvassStore);

  protected readonly peopleCount = computed(() => this.store.households().reduce((sum, h) => sum + h.people.length, 0));

  protected firstName(): string {
    return firstNameOf(this.store.payload()?.canvasser_name ?? '');
  }
}
