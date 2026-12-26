import { sql } from 'kysely';

import { BadRequestError, NotFoundError } from '../errors/app-errors';

/** The two records of a merge: `target_id` is kept, `source_id` is merged into it and deleted. */
interface MergePairIds {
  readonly target_id: string;
  readonly source_id: string;
}

const MERGEABLE_NOUNS = {
  company: 'companies',
  household: 'households',
  person: 'people',
} as const;
type MergeableNoun = keyof typeof MERGEABLE_NOUNS;

/**
 * Refuses to merge a record into itself: the merge would delete the only copy. The ids are compared
 * as numbers, because "0123" and "123" name the same row.
 */
export function assertDifferentRecords({ target_id, source_id }: MergePairIds, noun: MergeableNoun): void {
  if (BigInt(target_id) === BigInt(source_id)) {
    throw new BadRequestError(`Choose two different ${MERGEABLE_NOUNS[noun]} to merge.`);
  }
}

/**
 * Tells the two locked rows of a merge apart, or refuses when either is gone, for example because
 * someone else merged or deleted it.
 *
 * The caller must read `rows` at the start of the merge transaction with FOR UPDATE and ORDER BY id.
 * The one fixed order means that two merges of the same records in opposite directions wait for each
 * other instead of both deleting. The lock also makes any insert that names one of the records wait
 * for the merge, and such an insert is then refused by its foreign key instead of being deleted with
 * the record.
 */
export function pickMergePair<R extends { id: unknown }>(
  rows: readonly R[],
  { target_id, source_id }: MergePairIds,
  noun: MergeableNoun,
): { target: R; source: R } {
  const byId = (id: string): R | undefined => rows.find((row) => String(row.id) === String(BigInt(id)));
  const target = byId(target_id);
  const source = byId(source_id);
  if (!target || !source) {
    throw new NotFoundError(
      `One of these two ${MERGEABLE_NOUNS[noun]} no longer exists. It may have been merged or deleted already. Reload the page and try again.`,
    );
  }
  return { target, source };
}

/**
 * For an update that moves `delivery_requests` rows to the kept record. A delivered request without a
 * stored time counts as delivered at its last change (`updated_at`), and a trigger sets that column to
 * the current time on every update. So the time is written down before it is lost.
 */
export const KEEP_DELIVERY_TIME = sql<Date | null>`CASE WHEN status = 'delivered'
  THEN COALESCE(delivered_at, updated_at) ELSE delivered_at END`;
