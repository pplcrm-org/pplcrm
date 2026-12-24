import type { AliasedRawBuilder, RawBuilder } from 'kysely';
import { sql } from 'kysely';

import { CLEARED, CONVERSATION } from '../../../lib/undone-knock';

export { CLEARED };

interface LastUndo {
  turf_id: string;
  household_id: string;
  id: string;
  knocked_at: Date;
}

/**
 * The last undo at each door of each turf, one row per door that has one. Left join it as
 * `last_undo` on turf and household, then ask `knockStands` about each knock.
 *
 * `window` leaves out undos outside a date range, for a report that reads only that range.
 */
export function lastUndoPerDoor(
  tenant_id: string,
  window?: { from: Date; to: Date },
): AliasedRawBuilder<LastUndo, 'last_undo'> {
  const inWindow = window
    ? sql`AND undone.knocked_at >= ${window.from} AND undone.knocked_at < ${window.to}`
    : sql.raw('');
  return sql<LastUndo>`(
    SELECT DISTINCT ON (undone.turf_id, undone.household_id)
      undone.turf_id, undone.household_id, undone.id, undone.knocked_at
    FROM turf_knocks AS undone
    WHERE undone.tenant_id = ${tenant_id} AND undone.outcome = ${CLEARED} ${inWindow}
    ORDER BY undone.turf_id, undone.household_id, undone.knocked_at DESC, undone.id DESC
  )`.as('last_undo');
}

/**
 * True for a knock that still counts, the way the volunteer's phone decides it: an undo takes back
 * the door outcomes (nobody home, refused, delivered, …) recorded before it. It never takes back a
 * survey, of the household or of one resident, or any other result recorded for one resident. The id
 * decides between a result and its undo when both carry the same time.
 */
export function knockStands(knocks: string): RawBuilder<boolean> {
  const column = (name: string) => sql.ref(`${knocks}.${name}`);
  return sql<boolean>`(${column('outcome')} <> ${CLEARED} AND (
    ${column('person_id')} IS NOT NULL
    OR ${column('outcome')} = ${CONVERSATION}
    OR last_undo.id IS NULL
    OR (${column('knocked_at')}, ${column('id')}) > (last_undo.knocked_at, last_undo.id)
  ))`;
}
