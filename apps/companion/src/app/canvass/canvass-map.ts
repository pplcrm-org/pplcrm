import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';

import type { CompanionHousehold, LatLng } from '@common/companion';
import { simplifyPath } from '@common/companion';
import { PcMap } from '@uxcommon/components/map/map';
import type { PcMapMarker, PcMapPolyline, PcMapVariant } from '@uxcommon/components/map/map-types';

import {
  doorStatus,
  entryRemaining,
  householdStance,
  isAttempted,
  segmentKeyOf,
  type WalkEntry,
} from './canvass-derive';
import { CanvassSegmentPicker } from './canvass-segment-picker';
import { CanvassStore } from './canvass-store';
import { nextSegmentLabel, scopeLabel } from './canvass-ui';
import { GeoPosition } from './geo-position';

/** What one pin says. Colour and sign both say it, so the map also reads without colour. */
interface PinStyle {
  label: string;
  variant: PcMapVariant;
  dotClass: string;
  /** Drawn inside the pin. `to_walk` and the walk view's `next` carry their walking number instead. */
  sign?: string;
}

const PINS = {
  next: { label: 'Next door', variant: 'primary', dotClass: 'bg-primary' },
  to_walk: { label: 'To walk', variant: 'warning', dotClass: 'bg-warning' },
  to_deliver: { label: 'To deliver', variant: 'warning', dotClass: 'bg-warning' },
  delivered: { label: 'Delivered', variant: 'success', dotClass: 'bg-success', sign: '✓' },
  undeliverable: { label: 'Couldn’t deliver', variant: 'info', dotClass: 'bg-info', sign: '!' },
  nobody_home: { label: 'Knocked, nobody home', variant: 'info', dotClass: 'bg-info', sign: 'N' },
  done: { label: 'Done', variant: 'success', dotClass: 'bg-success', sign: '✓' },
  dnc: { label: 'Do not contact', variant: 'error', dotClass: 'bg-error', sign: '×' },
  no_id: { label: 'No ID yet', variant: 'muted', dotClass: 'bg-base-content/40' },
  supporter: { label: 'Supporter', variant: 'success', dotClass: 'bg-success', sign: '+' },
  undecided: { label: 'Undecided or mixed', variant: 'warning', dotClass: 'bg-warning', sign: '?' },
  against: { label: 'Not supporting, refused or DNC', variant: 'error', dotClass: 'bg-error', sign: '×' },
  canvassed: { label: 'Canvassed, no stance', variant: 'neutral', dotClass: 'bg-neutral', sign: '✓' },
} as const satisfies Record<string, PinStyle>;
type PinKind = keyof typeof PINS;

const WALK_LEGEND: PinKind[] = ['next', 'to_walk', 'nobody_home', 'done', 'dnc'];
/** The same pins on both delivery views; the first also numbers the doors that are left. */
const DELIVERY_LEGEND: PinKind[] = ['next', 'to_deliver', 'delivered', 'undeliverable', 'dnc'];
const RESULTS_LEGEND: PinKind[] = ['next', 'no_id', 'supporter', 'undecided', 'against', 'canvassed'];

/** Pins fit two characters; past 99 rows the numbers drop and the line still shows the order. */
const MAX_NUMBERED_ROWS = 99;
/** A finished door's pin: smaller than a numbered one, large enough to read its sign. */
const SIGN_PIN_PX = 18;

interface LegendItem {
  label: string;
  dotClass: string;
  sign: string;
  ringed: boolean;
}

/**
 * Map view (spec §3.3), in two colourings the volunteer can switch between:
 *
 * - **Walk** (the default): visit status. Numbered pins mark the doors still to
 *   walk in the suggested order (up one house-number side, back down the other),
 *   a dashed line runs through what remains of the scoped street, and finished
 *   doors shrink to small pins with a sign. This answers "where do I go next" and "what did
 *   I miss" without reading a single address.
 * - **Results**: the same stance colours the walk-list rows use, so a door that
 *   reads green in the list can never read grey here.
 *
 * `<pc-map>` degrades to an honest placeholder without a Maps key, so this view
 * is safe everywhere. Location is only ever requested from an explicit tap on
 * "Find me on the map" — never on load.
 */
@Component({
  selector: 'pc-canvass-map',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PcMap, CanvassSegmentPicker],
  template: `
    <div class="flex flex-col gap-4 p-4">
      <header class="flex flex-col gap-0.5">
        <p class="text-2xs font-semibold uppercase tracking-[0.07em] text-base-content/50">
          {{ store.payload()?.campaign_name }}
        </p>
        <h1 class="text-xl font-bold">{{ store.payload()?.turf_name }} on the map</h1>
        <!-- The map follows the walk list's scope; saying so beats a map that quietly
             shows fewer pins than the volunteer remembers (§2). -->
        @if (store.activeSegment()) {
          <p class="text-xs text-base-content/70">
            Showing {{ scopeName() }} · {{ scopeTotal() }} of {{ store.stats().doors_total }} doors in this
            {{ store.words().area }}
          </p>
        }
      </header>

      <div class="flex gap-2" role="group" aria-label="Map view">
        @for (option of modeOptions(); track option.id) {
          <button
            type="button"
            class="btn flex-1"
            [class.btn-primary]="store.mapMode() === option.id"
            [class.btn-outline]="store.mapMode() !== option.id"
            [class.btn-secondary]="store.mapMode() !== option.id"
            [attr.aria-pressed]="store.mapMode() === option.id"
            (click)="store.mapMode.set(option.id)"
          >
            {{ option.label }}
          </button>
        }
      </div>

      @if (store.mapMode() === 'walk') {
        @if (remainingCount() > 0) {
          <p class="text-xs">
            <span class="font-semibold">{{ remainingCount() }} of {{ scopeTotal() }} doors left</span>
            on {{ scopeName() }}.
          </p>
        } @else if (scopeTotal() > 0) {
          <div class="flex flex-col gap-2 pc-panel p-3">
            <p class="font-medium">Every door on {{ scopeName() }} is done.</p>
            @if (store.crossSide(); as other) {
              <button type="button" class="btn btn-primary" (click)="store.sideFilter.set(other)">
                Switch to the {{ other }} side
              </button>
            } @else if (store.nextSegment(); as next) {
              <button type="button" class="btn btn-primary h-auto py-2" (click)="goTo(next.key)">
                {{ nextLabel(next) }}
              </button>
              <button
                type="button"
                class="btn btn-outline btn-secondary"
                [attr.aria-expanded]="pickerOpen()"
                (click)="pickerOpen.set(!pickerOpen())"
              >
                Pick another street
              </button>
              @if (pickerOpen()) {
                <pc-canvass-segment-picker (closed)="pickerOpen.set(false)" />
              }
            } @else if (store.activeSegment()) {
              <p class="text-base-content/70">No street in this {{ store.words().area }} has doors left.</p>
            }
          </div>
        }
      }

      <div class="h-[55vh] overflow-hidden rounded-lg border border-base-300">
        <pc-map
          [markers]="markers()"
          [polylines]="walkPath()"
          [userLocation]="geo.coords()"
          [ariaLabel]="'Map of this ' + store.words().area"
          (markerClicked)="openMarker($event)"
        ></pc-map>
      </div>

      @if (unmappedCount() > 0) {
        <p class="text-xs text-base-content/60">{{ unmappedMessage() }}</p>
      }

      <div class="grid grid-cols-2 gap-x-4 gap-y-2 pc-panel p-3">
        @for (item of legend(); track item.label) {
          <div class="flex items-center gap-2 text-xs text-base-content/80">
            <span
              class="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-2xs font-bold leading-none text-base-100"
              [class]="item.dotClass"
              [class.ring-4]="item.ringed"
              [class.ring-primary/25]="item.ringed"
              aria-hidden="true"
              >{{ item.sign }}</span
            >
            {{ item.label }}
          </div>
        }
      </div>

      @switch (geo.state()) {
        @case ('prompt') {
          <div class="flex items-center gap-2">
            <button type="button" class="btn btn-outline btn-primary" (click)="geo.request()">
              Find me on the map
            </button>
            <span class="text-xs text-base-content/60">Only asks for location when tapped.</span>
          </div>
        }
        @case ('locating') {
          <p class="text-xs text-base-content/70">Looking for your location…</p>
        }
        @case ('ready') {
          <div class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-2 text-xs text-base-content/70">
              <span class="h-3 w-3 shrink-0 rounded-full border-2 border-base-100 bg-info shadow"></span>
              Location on
            </span>
            <button type="button" class="btn btn-outline btn-primary" (click)="centerOnMe()">Center on me</button>
          </div>
        }
        @case ('denied') {
          <p class="text-xs text-base-content/70">
            Location is off. Turn it on in your browser settings to see yourself on the map.
          </p>
        }
      }
    </div>
  `,
})
export class CanvassMap {
  protected readonly store = inject(CanvassStore);
  protected readonly geo = inject(GeoPosition);

  private readonly mapRef = viewChild(PcMap);

  protected readonly pickerOpen = signal(false);
  protected readonly nextLabel = nextSegmentLabel;
  protected readonly modeOptions = computed<{ id: 'walk' | 'results'; label: string }[]>(() => [
    { id: 'walk', label: this.delivery() ? 'To do' : 'Walk' },
    { id: 'results', label: 'Results' },
  ]);
  private readonly delivery = computed(() => this.store.mode() === 'delivery');

  /** The same signs the pins carry. The numbers are examples: the next door and one after it. */
  protected readonly legend = computed<LegendItem[]>(() => {
    const walk = this.store.mapMode() === 'walk';
    const numbers: Partial<Record<PinKind, string>> =
      walk && this.showNumbers() ? { next: '1', to_walk: '2', to_deliver: '2' } : {};
    const kinds = this.delivery() ? DELIVERY_LEGEND : walk ? WALK_LEGEND : RESULTS_LEGEND;
    return kinds.map((kind) => {
      const pin: PinStyle = PINS[kind];
      return {
        label: pin.label,
        dotClass: pin.dotClass,
        sign: numbers[kind] ?? pin.sign ?? '',
        ringed: kind === 'next',
      };
    });
  });

  private readonly showNumbers = computed(() => this.store.walkEntries().length <= MAX_NUMBERED_ROWS);

  /** Doors, not walk-list rows: "7 of 19 doors left" must count every flat in a building. */
  protected readonly remainingCount = computed(
    () => this.store.scopedHouseholds().filter((h) => !isAttempted(h)).length,
  );
  protected readonly scopeTotal = computed(() => this.store.scopedHouseholds().length);

  protected readonly markers = computed<PcMapMarker[]>(() =>
    this.store.mapMode() === 'walk' ? this.walkMarkers() : this.resultsMarkers(),
  );

  /**
   * The suggested path through what remains of the scoped street, as ONE
   * simplified line: doors on a straight run are skipped, so the line bends
   * only at real turns (approximation is the point — it suggests a direction,
   * it does not trace doorsteps). Drawn only when the scope is a single
   * street; across streets the cut order zig-zags and a line would lie.
   */
  protected readonly walkPath = computed<PcMapPolyline[]>(() => {
    if (this.store.mapMode() !== 'walk') return [];
    const scoped = this.store.scopedHouseholds();
    if (scoped.length === 0 || new Set(scoped.map(segmentKeyOf)).size !== 1) return [];
    const points: LatLng[] = [];
    for (const entry of this.store.walkEntries()) {
      if (!entryRemaining(entry)) continue;
      const position = entryPosition(entry);
      if (position) points.push(position);
    }
    if (points.length < 2) return [];
    return [{ path: simplifyPath(points), variant: 'primary', dashed: true, id: 'walk-path' }];
  });

  private readonly walkMarkers = computed<PcMapMarker[]>(() => {
    const entries = this.store.walkEntries();
    const seqByKey = this.store.walkSeqByKey();
    const nextKey = this.store.nextEntryKey();
    const markers: PcMapMarker[] = [];
    for (const entry of entries) {
      const position = entryPosition(entry);
      if (!position) continue;
      const seq = seqByKey.get(entry.key);
      const numbered = entryRemaining(entry) && this.showNumbers() && seq != null;
      markers.push({
        position,
        id: entry.key,
        ...pinLook(this.walkPin(entry, nextKey), this.walkTooltip(entry, seq), numbered ? String(seq) : undefined),
      });
    }
    return markers;
  });

  private readonly resultsMarkers = computed<PcMapMarker[]>(() =>
    this.store
      .scopedHouseholds()
      .filter((h) => h.lat != null && h.lng != null)
      .map((h): PcMapMarker => ({
        // lat/lng narrowed by the filter above; ?? 0 keeps the types honest.
        position: { lat: h.lat ?? 0, lng: h.lng ?? 0 },
        id: h.id,
        ...pinLook(this.resultsPin(h), h.address),
      })),
  );

  protected readonly unmappedCount = computed(
    () => this.store.scopedHouseholds().filter((h) => h.lat == null || h.lng == null).length,
  );

  /** The scope in view: "James Street", "the odd side of James Street", or "this turf". */
  protected scopeName(): string {
    return scopeLabel(this.store.activeSegment()?.street ?? null, this.store.activeSide(), this.store.words().area);
  }

  protected unmappedMessage(): string {
    const count = this.unmappedCount();
    return count === 1
      ? `1 door isn’t on the map yet. Find it in the ${this.store.words().list}.`
      : `${count} doors aren’t on the map yet. Find them in the ${this.store.words().list}.`;
  }

  protected goTo(streetKey: string): void {
    this.pickerOpen.set(false);
    this.store.chooseSegment(streetKey);
  }

  protected centerOnMe(): void {
    const coords = this.geo.coords();
    if (coords) this.mapRef()?.focusOn([coords]);
  }

  protected openMarker(marker: PcMapMarker): void {
    const id = marker.id;
    if (id == null) return;
    if (this.store.mapMode() === 'results') {
      this.store.view.set({ kind: 'household', household_id: id });
      return;
    }
    // Walk-mode ids are walk-list row keys: a household id, or a folded building's key.
    const entry = this.store.walkEntries().find((e) => e.key === id);
    if (!entry) return;
    if (entry.kind === 'building') this.store.view.set({ kind: 'building', building_key: entry.key });
    else this.store.view.set({ kind: 'household', household_id: entry.household.id });
  }

  private walkPin(entry: WalkEntry, nextKey: string | null): PinKind {
    if (!this.delivery() || entry.key === nextKey) return walkPin(entry, nextKey);
    if (entry.kind === 'door') return deliveryPin(entry.household);
    return entry.attempted < entry.units.length ? 'to_deliver' : 'delivered';
  }

  private walkTooltip(entry: WalkEntry, seq: number | undefined): string {
    const prefix = seq == null ? '' : `${seq} · `;
    if (entry.kind === 'building') {
      return `${prefix}${entry.address} · ${entry.attempted} of ${entry.units.length} units done`;
    }
    return `${prefix}${entry.household.address}`;
  }

  /**
   * Pin for the Results view, from the same `householdStance` the walk
   * list colours its rows by — so a door that reads green in the list can never
   * read grey on the map.
   *
   * Stance wins over "not visited yet" wherever there is one: an un-knocked door
   * the CRM already IDs as a supporter is exactly the door this view points at.
   */
  private resultsPin(h: CompanionHousehold): PinKind {
    if (h.id === this.store.nextDoorId()) return 'next';
    if (this.delivery()) return deliveryPin(h);
    if (h.dnc) return 'against';
    const status = doorStatus(h);
    if (status === 'dnc' || status === 'outcome:refused') return 'against';
    switch (householdStance(h)) {
      case 'supporter':
        return 'supporter';
      case 'non_supporter':
        return 'against';
      case 'undecided':
      case 'mixed':
        return 'undecided';
      case null:
        return status === 'canvassed' ? 'canvassed' : 'no_id';
      default:
        return 'no_id';
    }
  }
}

/** Where an entry sits on the map: the door itself, or a building's first located unit. */
function entryPosition(entry: WalkEntry): LatLng | null {
  const households = entry.kind === 'door' ? [entry.household] : entry.units;
  for (const h of households) {
    if (h.lat != null && h.lng != null) return { lat: h.lat, lng: h.lng };
  }
  return null;
}

/** How a pin of this kind looks. Its name says the state too, for a screen reader or a pointer. */
function pinLook(
  kind: PinKind,
  name: string,
  number?: string,
): Pick<PcMapMarker, 'tooltip' | 'variant' | 'label' | 'size' | 'halo'> {
  const pin: PinStyle = PINS[kind];
  return {
    tooltip: `${name} · ${pin.label}`,
    variant: pin.variant,
    label: number ?? pin.sign,
    size: number == null && pin.sign ? SIGN_PIN_PX : undefined,
    halo: kind === 'next',
  };
}

/**
 * Pin for the Walk view: visit status, not politics. The one nuance is
 * `no_answer`, kept visually apart from "done" because a door nobody answered
 * is worth a second try on the way back.
 */
function walkPin(entry: WalkEntry, nextKey: string | null): PinKind {
  if (entry.key === nextKey) return 'next';
  if (entry.kind === 'building') {
    return entry.attempted < entry.units.length ? 'to_walk' : 'done';
  }
  const h = entry.household;
  const status = doorStatus(h);
  if (status === 'dnc') return 'dnc';
  if (status === 'outcome:no_answer') return 'nobody_home';
  return isAttempted(h) ? 'done' : 'to_walk';
}

/** Pin for a door of a delivery outing: only what happened to the delivery. */
function deliveryPin(h: CompanionHousehold): PinKind {
  if (h.delivery_status === 'delivered') return 'delivered';
  if (h.delivery_status === 'undeliverable') return 'undeliverable';
  return h.dnc ? 'dnc' : 'to_deliver';
}
