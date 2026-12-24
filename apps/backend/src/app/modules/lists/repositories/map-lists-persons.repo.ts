import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { sql } from 'kysely';
import type { Selectable, Transaction } from 'kysely';

export class MapListsPersonsRepo extends BaseRepository<'map_lists_persons'> {
  constructor() {
    super('map_lists_persons');
  }

  public async deleteByPersonIds(input: { tenant_id: string; person_ids: string[] }, trx?: Transaction<Models>) {
    if (!input.person_ids.length) return 0;
    const res = await this.getDelete(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', 'in', input.person_ids)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0);
  }

  /** How many people one list's saved membership holds. */
  public async countByListId(tenantId: string, listId: string): Promise<number> {
    const result = await this.db
      .selectFrom('map_lists_persons')
      .select(({ fn }) => fn.countAll().as('count'))
      .where('tenant_id', '=', tenantId)
      .where('list_id', '=', listId)
      .executeTakeFirst();
    return Number(result?.count ?? 0);
  }

  /** The person ids of one list's saved membership. */
  public async findPersonIdsByListId(
    tenantId: string,
    listId: string,
  ): Promise<Pick<Selectable<Models['map_lists_persons']>, 'person_id'>[]> {
    return this.db
      .selectFrom('map_lists_persons')
      .select('person_id')
      .where('tenant_id', '=', tenantId)
      .where('list_id', '=', listId)
      .execute();
  }

  /**
   * Out of these ids, the people that still exist. They cannot be deleted before the transaction ends,
   * so a membership row for each of them can be inserted.
   */
  public async lockExistingPersonIds(trx: Transaction<Models>, tenantId: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await trx
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', tenantId)
      // One bound value however long the list is: one per id would pass Postgres's limit of 65535.
      .where(sql<boolean>`id = any(${ids}::bigint[])`)
      .orderBy('id')
      .forKeyShare()
      .execute();
    return rows.map((row) => String(row.id));
  }

  /**
   * Put these people on a list, in the caller's transaction. Returns the ids that were not on it
   * before; the others stay as they are. Pass ids from `lockExistingPersonIds`.
   */
  public async addMembers(
    trx: Transaction<Models>,
    input: { tenant_id: string; list_id: string; person_ids: string[]; user_id: string },
  ): Promise<string[]> {
    if (input.person_ids.length === 0) return [];
    const added = await trx
      .insertInto('map_lists_persons')
      .columns(['tenant_id', 'list_id', 'person_id', 'createdby_id', 'updatedby_id'])
      .expression(
        trx
          .selectFrom('persons')
          .select((eb) => [
            'persons.tenant_id',
            sql<string>`${input.list_id}::bigint`.as('list_id'),
            eb.ref('persons.id').as('person_id'),
            sql<string>`${input.user_id}::bigint`.as('createdby_id'),
            sql<string>`${input.user_id}::bigint`.as('updatedby_id'),
          ])
          .where('persons.tenant_id', '=', input.tenant_id)
          // One bound value however many ids there are, as in `lockExistingPersonIds`.
          .where(sql<boolean>`persons.id = any(${input.person_ids}::bigint[])`),
      )
      .onConflict((oc) => oc.columns(['tenant_id', 'list_id', 'person_id']).doNothing())
      .returning('person_id')
      .execute();
    return added.map((row) => String(row.person_id));
  }

  /** Take these people off a list. Returns how many were on it. */
  public async removeMembers(
    trx: Transaction<Models>,
    input: { tenant_id: string; list_id: string; person_ids: string[] },
  ): Promise<number> {
    const result = await trx
      .deleteFrom('map_lists_persons')
      .where('tenant_id', '=', input.tenant_id)
      .where('list_id', '=', input.list_id)
      .where(sql<boolean>`person_id = any(${input.person_ids}::bigint[])`)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  /** Remove every saved member of one list. */
  public async deleteByListId(trx: Transaction<Models>, tenantId: string, listId: string): Promise<void> {
    await trx.deleteFrom('map_lists_persons').where('tenant_id', '=', tenantId).where('list_id', '=', listId).execute();
  }

  /** Remove every saved member of several lists. */
  public async deleteByListIds(trx: Transaction<Models>, tenantId: string, listIds: string[]): Promise<void> {
    await trx
      .deleteFrom('map_lists_persons')
      .where('tenant_id', '=', tenantId)
      .where('list_id', 'in', listIds)
      .execute();
  }
}
