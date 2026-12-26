import { sql } from 'kysely';
import type { Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';
import { notDismissed } from '../../../lib/duplicate-queue';

/** Cross-entity duplicate-admin concerns that don't belong to persons/households/companies
 * individually: the unified queue-size count (sidebar badge + §9.3 sentence), the nightly-sweep
 * timestamp, and "Not duplicates" dismissals. See `pplcrm-migrations` for the
 * `dismissed_duplicate_groups` table this repo owns half of (the other half —
 * `recomputeAllDuplicates` skipping dismissed groups — lives in
 * `persons/services/duplicate-maintenance.service.ts`). */
export class DuplicatesRepo extends BaseRepository<'potential_duplicates'> {
  constructor() {
    super('potential_duplicates');
  }

  /** Number of duplicate GROUPS (not raw rows) waiting across every entity kind — a group_key
   * with more than one row is "a pair (or cluster) waiting for review". */
  public async countQueue(tenant_id: string): Promise<number> {
    const rows = await this.getSelect()
      .select('group_key')
      .where('tenant_id', '=', tenant_id)
      .where(notDismissed())
      .groupBy('group_key')
      .having(sql`count(id)`, '>', 1)
      .execute();
    return rows.length;
  }

  /** When the nightly sweep (`recompute_all_duplicates`) last completed. Same instant for every
   * tenant — it's one cron loop over all tenants (`handleRecomputeAllDuplicates` in
   * `jobs/handlers/maintenance.handlers.ts`), so there is no tenant_id to scope this by. */
  public async getLastSweepAt(): Promise<Date | null> {
    // NOTE: unscoped by design — this is the completion timestamp of the single global cron
    // run that sweeps every tenant in one job, not tenant-specific data. (No disable needed:
    // background_jobs is on the rule's ignoreTables list.)
    const lastJob = await this.db
      .selectFrom('background_jobs')
      .select(['updated_at'])
      .where('status', '=', 'completed')
      .where(sql`payload->>'type'`, '=', 'recompute_all_duplicates')
      .orderBy('updated_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return lastJob?.updated_at ? new Date(lastJob.updated_at) : null;
  }

  /**
   * Records a "Not duplicates" verdict for each group. The queue rows stay until the next nightly sweep,
   * and every reader of the queue leaves them out (`notDismissed`), so `restoreGroups` puts a group back
   * at the same place.
   */
  public async dismissGroups(input: { tenant_id: string; group_keys: string[]; user_id: string }): Promise<void> {
    if (input.group_keys.length === 0) return;
    await this.db
      .insertInto('dismissed_duplicate_groups')
      .values(
        [...new Set(input.group_keys)].map((group_key) => ({
          tenant_id: input.tenant_id,
          group_key,
          dismissed_by_id: input.user_id,
        })),
      )
      .onConflict((oc) => oc.columns(['tenant_id', 'group_key']).doNothing())
      .execute();
  }

  /**
   * Takes "Not duplicates" verdicts back. A group whose rows a sweep has removed in the meantime returns
   * when a sweep next rebuilds the queue of this workspace.
   */
  public async restoreGroups(input: { tenant_id: string; group_keys: string[] }): Promise<void> {
    if (input.group_keys.length === 0) return;
    await this.db
      .deleteFrom('dismissed_duplicate_groups')
      .where('tenant_id', '=', input.tenant_id)
      .where('group_key', 'in', input.group_keys)
      .execute();
  }

  /** The set of group_keys this tenant has already said "not duplicates" about — consumed by
   * `DuplicateMaintenanceService.recomputeAllDuplicates` so the sweep doesn't re-flag them.
   * `trx` is passed when the sweep runs inside someone else's transaction (demo seeding at
   * signup) so it reads the same uncommitted state the sweep is about to write against. */
  public async getDismissedGroupKeys(tenant_id: string, trx?: Transaction<Models>): Promise<Set<string>> {
    const rows = await (trx ?? this.db)
      .selectFrom('dismissed_duplicate_groups')
      .select('group_key')
      .where('tenant_id', '=', tenant_id)
      .execute();
    return new Set(rows.map((r) => r.group_key));
  }
}
