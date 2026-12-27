import { Component, computed, inject, signal } from '@angular/core';

import { haversineKm, type CompanionTurfChoice, type CompanionTurfChoices, type TurfMode } from '@common/companion';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';

import { CanvassStore } from './canvass-store';
import { outingWords } from './outing-words';
import { GeoPosition } from './geo-position';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';

/** What the volunteer goes there to do. */
const JOBS: Record<TurfMode, { icon: PcIconNameType; label: string }> = {
  canvass: { icon: 'chat-bubble-bottom-center-text', label: 'Canvassing' },
  gotv: { icon: 'document-check', label: 'Reminders to vote' },
  delivery: { icon: 'yard-sign', label: 'Deliveries' },
};

/**
 * Pick which turf to walk.
 *
 * Serves two jobs on purpose: it is where a volunteer lands when they have no turf yet,
 * and the switcher they reach from the walk list. Both answer the same question, so
 * they are the same screen rather than two that drift apart.
 *
 * "Available" only appears when the organizer allows roaming. Turfs someone else is
 * already walking are listed, not hidden — joining one is the group-canvass case.
 */
@Component({
  selector: 'pc-canvass-turf-picker',
  imports: [LoadingBlock, Icon],
  template: `
    <div class="flex flex-col gap-4 p-4">
      <header class="flex items-center gap-2">
        @if (canGoBack()) {
          <button
            type="button"
            class="btn btn-ghost btn-circle"
            [attr.aria-label]="'Back to the ' + store.words().list"
            (click)="back()"
          >
            <pc-icon name="chevron-left" [size]="5" />
          </button>
        }
        <div class="flex flex-col gap-0.5">
          @if (store.payload()?.campaign_name; as campaign) {
            <p class="pc-eyebrow">{{ campaign }}</p>
          }
          <h1 class="text-xl font-bold">Choose where to help</h1>
        </div>
      </header>

      @if (loading()) {
        <pc-loading-block label="Loading your assignments" />
      } @else if (choices(); as c) {
        @if (c.mine.length > 0) {
          <section class="flex flex-col gap-2">
            <p class="pc-eyebrow">Assigned to you</p>
            @for (t of sorted(c.mine); track t.turf_id) {
              <button
                type="button"
                class="flex w-full items-center gap-3 pc-panel p-3 text-left"
                [class.ring-2]="t.turf_id === currentTurfId()"
                [class.ring-primary]="t.turf_id === currentTurfId()"
                [disabled]="busy() !== null"
                (click)="open(t)"
              >
                <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <pc-icon [name]="job(t).icon" [size]="5" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block font-medium [overflow-wrap:anywhere]">{{ t.name }}</span>
                  <span class="block text-xs text-base-content/70">{{ subtitle(t) }}</span>
                </span>
                @if (t.turf_id === currentTurfId()) {
                  <span class="badge badge-primary badge-sm">Open</span>
                }
              </button>
            }
          </section>
        }

        @if (c.may_roam) {
          <section class="flex flex-col gap-2">
            <p class="pc-eyebrow">Available near you</p>
            @for (t of sorted(c.available); track t.turf_id) {
              <button
                type="button"
                class="flex w-full items-center gap-3 pc-panel p-3 text-left"
                [disabled]="busy() !== null"
                (click)="claim(t)"
              >
                <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <pc-icon [name]="job(t).icon" [size]="5" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block font-medium [overflow-wrap:anywhere]">{{ t.name }}</span>
                  <span class="block text-xs text-base-content/70">{{ subtitle(t) }}</span>
                </span>
                <span class="text-xs font-medium text-primary">
                  {{ busy() === t.turf_id ? 'Starting…' : 'Start' }}
                </span>
              </button>
            } @empty {
              <p class="pc-panel p-4 text-xs text-base-content/70">
                {{ noneAvailableReason(c) }}
              </p>
            }
          </section>
        } @else if (c.mine.length === 0) {
          <div class="flex flex-col items-center gap-2 pc-panel p-6 text-center">
            <pc-icon name="map-pin" [size]="8" />
            <p class="text-base-content/70">Your organizer hasn’t assigned you anywhere yet.</p>
            <button type="button" class="btn btn-outline btn-primary" (click)="reload()">Check again</button>
          </div>
        }

        @if (position.state() === 'prompt' && showsDistance(c)) {
          <button type="button" class="btn btn-outline btn-primary w-full" (click)="position.request()">
            Sort by what’s closest
          </button>
        } @else if (position.state() === 'denied') {
          <p class="text-xs text-base-content/60">
            Location is off, so these are listed by {{ fallbackOrderLabel(c) }}. Turn it on in your browser settings to
            sort by distance.
          </p>
        }

        @if (error(); as message) {
          <p class="text-xs text-error">{{ message }}</p>
        }
      } @else {
        <div class="flex flex-col items-center gap-2 pc-panel p-6 text-center">
          <p class="text-base-content/70">We couldn’t load your assignments. Check your connection and try again.</p>
          <button type="button" class="btn btn-outline btn-primary" (click)="reload()">Try again</button>
        </div>
      }
    </div>
  `,
})
export class CanvassTurfPicker {
  protected readonly position = inject(GeoPosition);
  protected readonly store = inject(CanvassStore);

  protected readonly busy = signal<string | null>(null);
  protected readonly choices = signal<CompanionTurfChoices | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly loading = signal(true);

  protected readonly currentTurfId = computed(() => this.store.payload()?.turf_id ?? null);
  /** Only offer to go back when there is a loaded turf to go back to. */
  protected readonly canGoBack = computed(() => this.store.payload() != null);

  constructor() {
    void this.reload();
  }

  protected back(): void {
    this.store.openList();
  }

  protected async claim(t: CompanionTurfChoice): Promise<void> {
    if (this.busy()) return;
    this.busy.set(t.turf_id);
    this.error.set(null);
    try {
      const message = await this.store.claimTurf(t.turf_id);
      if (message) this.error.set(message);
    } finally {
      this.busy.set(null);
    }
  }

  protected async open(t: CompanionTurfChoice): Promise<void> {
    if (this.busy()) return;
    if (t.turf_id === this.currentTurfId()) {
      this.store.openList();
      return;
    }
    this.busy.set(t.turf_id);
    this.error.set(null);
    try {
      if (!(await this.store.switchTurf(t.turf_id))) this.error.set(this.store.loadError());
    } finally {
      this.busy.set(null);
    }
  }

  protected async reload(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.choices.set(await this.store.fetchTurfChoices());
    } finally {
      this.loading.set(false);
    }
  }

  /**
   * Distance first when the phone has a fix, otherwise area then name — and the
   * template says which of the two is in effect rather than leaving the order a mystery.
   */
  protected sorted(list: readonly CompanionTurfChoice[]): CompanionTurfChoice[] {
    const here = this.position.coords();
    const out = [...list];
    if (here) {
      return out.sort((a, b) => (this.distanceKm(a) ?? Infinity) - (this.distanceKm(b) ?? Infinity));
    }
    return out.sort(
      (a, b) => (a.boundary_name ?? '').localeCompare(b.boundary_name ?? '') || a.name.localeCompare(b.name),
    );
  }

  /**
   * What the list is actually ordered by when there is no location fix.
   *
   * The word for an area is sent by the server (`boundary_label`) because this app has no
   * signed-in user and therefore no campaign context to derive it from. When no turf carries an
   * area at all — every turf was cut with no boundary map — the sort falls through to the name,
   * and saying otherwise would name an order the volunteer cannot see.
   */
  protected fallbackOrderLabel(c: CompanionTurfChoices): string {
    const anyArea = [...c.mine, ...c.available].some((t) => t.boundary_name != null);
    return anyArea ? c.boundary_label.toLocaleLowerCase() : 'name';
  }

  /**
   * The list is empty when nothing has been cut, when every other turf is already theirs, or
   * when the campaign has ended. The payload doesn't say which, so the text names no cause.
   */
  protected noneAvailableReason(c: CompanionTurfChoices): string {
    return c.mine.length === 0
      ? 'There’s nothing you can pick right now. Ask your organizer where to help.'
      : 'There’s nothing else you can pick right now. Ask your organizer where to help.';
  }

  /**
   * A volunteer with no assignment yet can be offered turfs from more than one campaign,
   * and then the campaign is the first thing they need to tell them apart. With one
   * campaign it is noise, so it isn't shown.
   */
  protected readonly spansCampaigns = computed(() => {
    const c = this.choices();
    if (!c) return false;
    const names = new Set([...c.mine, ...c.available].map((t) => t.campaign_name).filter(Boolean));
    return names.size > 1;
  });

  /** Any turf with a centroid can show a distance, so the prompt is worth offering. */
  protected showsDistance(c: CompanionTurfChoices): boolean {
    return [...c.mine, ...c.available].some((t) => t.centroid_lat != null && t.centroid_lng != null);
  }

  protected job(t: CompanionTurfChoice): { icon: PcIconNameType; label: string } {
    return JOBS[t.mode ?? 'canvass'];
  }

  protected subtitle(t: CompanionTurfChoice): string {
    const parts: string[] = [this.job(t).label];
    if (this.spansCampaigns() && t.campaign_name) parts.push(t.campaign_name);
    parts.push(`${t.attempted} of ${t.doors} ${outingWords(t.mode ?? 'canvass', 'walk').doors}`);
    const km = this.distanceKm(t);
    if (km != null) parts.push(km < 1 ? `${Math.round(km * 1000)} m away` : `${km.toFixed(1)} km away`);
    // A turf cut with no boundary map has no area name. Nothing is put in its place: an area name
    // is a locator here, and "unbounded" is a word about how the turf was cut, which is the
    // organizer's business rather than something a volunteer at a door can act on.
    else if (t.boundary_name) parts.push(t.boundary_name);
    if (t.canvassers > 0) {
      parts.push(t.canvassers === 1 ? '1 volunteer here' : `${t.canvassers} volunteers here`);
    }
    return parts.join(' · ');
  }

  private distanceKm(t: CompanionTurfChoice): number | null {
    const here = this.position.coords();
    if (!here || t.centroid_lat == null || t.centroid_lng == null) return null;
    return haversineKm(here, { lat: t.centroid_lat, lng: t.centroid_lng });
  }
}
