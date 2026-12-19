import type { SelectQueryBuilder, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';

/**
 * End the companion (canvass / deliveries) access of people who are about to be deleted. Call it in
 * the same transaction, BEFORE the delete: the foreign keys clear `volunteer_person_id`, after which
 * the rows can no longer be found by person.
 *
 * Assignments and street claims are kept as turf history, so they are moved to their "no longer
 * active" states here. The volunteer row, its device sessions and its approval tokens are deleted by
 * the foreign keys when the person goes (2026-12-19-a migration), so every way of deleting a person
 * ends their sign-in, including one that never calls this.
 *
 * `personIds` is a list of ids or a subquery; a large import passes a subquery to stay under the
 * bind-parameter limit.
 */
export async function endVolunteerAccess(
  trx: Transaction<Models>,
  tenantId: string,
  personIds: string[] | SelectQueryBuilder<Models, 'persons', { id: string }>,
): Promise<void> {
  await trx
    .updateTable('turf_assignments')
    .set({ status: 'revoked', updated_at: sql`now()` })
    .where('tenant_id', '=', tenantId)
    .where('volunteer_person_id', 'in', personIds)
    .where('status', '=', 'active')
    .execute();

  await trx
    .updateTable('turf_segment_claims')
    .set({ released_at: sql`now()` })
    .where('tenant_id', '=', tenantId)
    .where('volunteer_person_id', 'in', personIds)
    .where('released_at', 'is', null)
    .execute();
}
