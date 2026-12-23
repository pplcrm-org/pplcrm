import { sql } from 'kysely';
import type { Selectable, Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

export class MapListsHouseholdsRepo extends BaseRepository<'map_lists_households'> {
  constructor() {
    super('map_lists_households');
  }

  /** How many households one list's saved membership holds. */
  public async countByListId(tenantId: string, listId: string): Promise<number> {
    const result = await this.db
      .selectFrom('map_lists_households')
      .select(({ fn }) => fn.countAll().as('count'))
      .where('tenant_id', '=', tenantId)
      .where('list_id', '=', listId)
      .executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  /** The household ids of one list's saved membership. */
  public async findHouseholdIdsByListId(
    tenantId: string,
    listId: string,
  ): Promise<Pick<Selectable<Models['map_lists_households']>, 'household_id'>[]> {
    return this.db
      .selectFrom('map_lists_households')
      .select('household_id')
      .where('tenant_id', '=', tenantId)
      .where('list_id', '=', listId)
      .execute();
  }

  /**
   * Out of these ids, the households that still exist. They cannot be deleted before the transaction ends,
   * so a membership row for each of them can be inserted.
   */
  public async lockExistingHouseholdIds(trx: Transaction<Models>, tenantId: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await trx
      .selectFrom('households')
      .select('id')
      .where('tenant_id', '=', tenantId)
      // One bound value however long the list is: one per id would pass Postgres's limit of 65535.
      .where(sql<boolean>`id = any(${ids}::bigint[])`)
      .orderBy('id')
      .forKeyShare()
      .execute();
    return rows.map((row) => String(row.id));
  }

  /** Remove every saved member of one list. */
  public async deleteByListId(trx: Transaction<Models>, tenantId: string, listId: string): Promise<void> {
    await trx
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', tenantId)
      .where('list_id', '=', listId)
      .execute();
  }

  /** Remove every saved member of several lists. */
  public async deleteByListIds(trx: Transaction<Models>, tenantId: string, listIds: string[]): Promise<void> {
    await trx
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', tenantId)
      .where('list_id', 'in', listIds)
      .execute();
  }
}
