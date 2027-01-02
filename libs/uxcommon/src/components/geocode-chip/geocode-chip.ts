import { Component, computed, input } from '@angular/core';
import { StatusBadge } from '../status-badge/status-badge';
import type { PcStatusType } from '../status-badge/status-badge';

/** The household geocoding lifecycle as stored in `households.geocoding_status`. */
export type PcGeocodeStatus = 'success' | 'pending' | 'failed' | 'skipped' | null | undefined;

interface GeocodeChipSpec {
  label: string;
  type: PcStatusType;
}

/**
 * The single, binding surface for a household's geocode state (§6 consumers):
 * "Located / Locating… / Waiting: lookup limit / Address problem / Not geocoded" — never a hidden row.
 * Wave 2 (canvassing readiness, delivery coverage) reads the same states.
 *
 * DB status → chip:
 *  - `success`            → **Located** (success — done)
 *                           With `approximate`: **Approximate location** (info) — the pin is near the
 *                           address, not at the door.
 *  - `pending` / `null`   → **Locating…** (info — in progress)
 *                           With `overLimit`: **Waiting: lookup limit** — the paid lookups of
 *                           today or this month are used up, so this address is looked up on a later day.
 *  - `failed`             → **Address problem** (warning — needs attention)
 *  - `skipped`            → **Not geocoded** (neutral — the address is fine, it just wasn't sent for a lookup: the
 *                           plan has none, or only looks up households that somebody opens)
 */
export function geocodeChipSpec(
  status: PcGeocodeStatus | string,
  overLimit = false,
  approximate = false,
): GeocodeChipSpec {
  switch (status) {
    case 'success':
      return approximate ? { label: 'Approximate location', type: 'info' } : { label: 'Located', type: 'success' };
    case 'failed':
      return { label: 'Address problem', type: 'warning' };
    case 'skipped':
      return { label: 'Not geocoded', type: 'neutral' };
    default:
      return { label: overLimit ? 'Waiting: lookup limit' : 'Locating…', type: 'info' };
  }
}

@Component({
  selector: 'pc-geocode-chip',
  imports: [StatusBadge],
  template: ` <pc-status-badge [type]="spec().type" [size]="size()">{{ spec().label }}</pc-status-badge> `,
})
export class GeocodeChip {
  public readonly status = input<PcGeocodeStatus | string>(null);
  /** Whether a limit on address lookups is used up. Only matters while the address waits. */
  public readonly overLimit = input(false);
  /** Whether the position is only near the address. Only matters once it is located. */
  public readonly approximate = input(false);
  public readonly size = input<'sm' | 'md' | 'lg'>('sm');

  protected readonly spec = computed(() => geocodeChipSpec(this.status(), this.overLimit(), this.approximate()));
}
