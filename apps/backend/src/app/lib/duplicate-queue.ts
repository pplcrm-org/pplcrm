import type { RawBuilder } from 'kysely';
import { sql } from 'kysely';

/**
 * For every query on `potential_duplicates` that shows or counts the review queue: leaves out the groups
 * for which somebody chose "Not duplicates". Their rows stay in the table until the next nightly sweep, so
 * that Undo brings a group back at its place.
 */
export function notDismissed(): RawBuilder<boolean> {
  return sql<boolean>`NOT EXISTS (
    SELECT 1 FROM dismissed_duplicate_groups AS dismissed
    WHERE dismissed.tenant_id = potential_duplicates.tenant_id
      AND dismissed.group_key = potential_duplicates.group_key
  )`;
}
