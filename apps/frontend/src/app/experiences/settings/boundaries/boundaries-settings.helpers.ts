import {
  BOUNDARY_ROLES,
  BOUNDARY_SOURCES,
  BOUNDARY_SOURCE_LABELS,
  CHAMBER_LABELS,
  JURISDICTIONS,
  isJurisdictionId,
  regionsForCountry,
  seatLabelPluralFor,
  subdivisionLabelPluralFor,
} from '@common';
import type { BoundaryRole, BoundarySetRowType, BoundarySource } from '@common';

import type { SetFormValue } from './boundaries-settings.model';

/**
 * Functions the boundary map settings page, its shared state and its view components share. None
 * of them reads component state: each returns a value worked out from its arguments alone.
 */

export function emptySetForm(): SetFormValue {
  return { label: '', jurisdiction: 'other', role: 'seat_area', region: '', chamber: '', vintage: '', description: '' };
}

/** Narrow a stored `boundary_sets.source` string, which arrives from the wire as plain text. */
export function isBoundarySource(value: string): value is BoundarySource {
  return (BOUNDARY_SOURCES as readonly string[]).includes(value);
}

/** The same for a role chosen in a `<select>`, whose DOM value is always a string. */
export function isBoundaryRole(value: string): value is BoundaryRole {
  return (BOUNDARY_ROLES as readonly string[]).includes(value);
}

/** True for a key event born in a form control or button, whose keys must keep their own meanings. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A';
}

// ── Labels ────────────────────────────────────────────────────────────────────────────────────

/** What one map covers, in the word that jurisdiction actually uses: Wards, Ridings, Precincts. */
export function coversLabel(set: BoundarySetRowType): string {
  const jurisdiction = isJurisdictionId(set.jurisdiction) ? set.jurisdiction : 'other';
  if (set.role === 'seat_area') return seatLabelPluralFor(jurisdiction, set.region, null);
  if (set.role === 'subdivision') return subdivisionLabelPluralFor(jurisdiction, set.region);
  return 'Localities';
}

/** The second line under the covers label: the level of government, the region, the chamber. */
export function scopeLabel(set: BoundarySetRowType): string {
  const jurisdiction = isJurisdictionId(set.jurisdiction) ? set.jurisdiction : 'other';
  const spec = JURISDICTIONS[jurisdiction];
  const parts = [spec.label];
  const region = set.region
    ? (regionsForCountry(spec.country).find((entry) => entry.code === set.region)?.name ?? set.region)
    : null;
  if (region) parts.push(region);
  if (set.chamber === 'upper' || set.chamber === 'lower') parts.push(CHAMBER_LABELS[set.chamber]);
  return parts.join(' · ');
}

export function sourceLabel(set: BoundarySetRowType): string {
  return isBoundarySource(set.source) ? BOUNDARY_SOURCE_LABELS[set.source] : set.source;
}
