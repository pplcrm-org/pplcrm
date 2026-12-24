import type { RawBuilder } from 'kysely';
import { sql } from 'kysely';

/** The knock outcome an undo writes. It takes back the outcome of the door and is not a visit itself. */
export const CLEARED = 'cleared';

/** The outcome of a survey. An undo is only ever made for the outcome of a door, so it never takes back a survey. */
export const CONVERSATION = 'conversation';

/**
 * True for a knock that still counts: an undo takes back the door outcomes (nobody home, refused,
 * delivered, …) recorded before it, never a survey and never what was recorded for one resident. The
 * same rule as `knockStands` in the canvassing module (`modules/canvassing/lib/standing-knock.ts`);
 * change both together. This one is for a query that reads only a few doors (one household, or a
 * subquery per person): it looks up each knock's own undo instead of joining the last undo of every
 * door in the workspace.
 */
export function knockNotUndone(knocks: string): RawBuilder<boolean> {
  const column = (name: string) => sql.ref(`${knocks}.${name}`);
  return sql<boolean>`(${column('outcome')} <> ${CLEARED} AND (
    ${column('person_id')} IS NOT NULL
    OR ${column('outcome')} = ${CONVERSATION}
    OR NOT EXISTS (
      SELECT 1 FROM turf_knocks AS undone
      WHERE undone.tenant_id = ${column('tenant_id')}
        AND undone.turf_id = ${column('turf_id')}
        AND undone.household_id = ${column('household_id')}
        AND undone.outcome = ${CLEARED}
        AND (undone.knocked_at, undone.id) > (${column('knocked_at')}, ${column('id')})
    )
  ))`;
}
