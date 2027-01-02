import { APPROXIMATE_ADDRESS } from '@common';
import { sql } from 'kysely';
import type { RawBuilder } from 'kysely';

/**
 * Walking and delivery routes lead people to a door, so they use only exact positions. An approximate one
 * (`APPROXIMATE_ADDRESS`) can be hundreds of metres away; it is good enough to find a riding, and for a
 * route the household counts as not on the map.
 */

/** In a query: the position of this household, if it has one, is at its door. */
export function isAtTheDoor(households: string): RawBuilder<boolean> {
  return sql<boolean>`${sql.ref(`${households}.type`)} IS DISTINCT FROM ${APPROXIMATE_ADDRESS}`;
}

/** The position of the door, or nulls when it is not known exactly. */
export function doorPosition(household: { lat?: number | null; lng?: number | null; type?: string | null }): {
  lat: number | null;
  lng: number | null;
} {
  return household.type === APPROXIMATE_ADDRESS
    ? { lat: null, lng: null }
    : { lat: household.lat ?? null, lng: household.lng ?? null };
}
