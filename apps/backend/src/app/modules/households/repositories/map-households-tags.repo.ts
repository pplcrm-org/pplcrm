import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Selectable, Transaction } from 'kysely';

export class MapHouseholdsTagsRepo extends BaseRepository<'map_households_tags'> {
  constructor() {
    super('map_households_tags');
  }

  /** Give a household a tag. Returns the new row, or undefined when the household already has the tag. */
  public addIfMissing(row: OperationDataType<'map_households_tags', 'insert'>) {
    return this.db
      .insertInto('map_households_tags')
      .values(row)
      .onConflict((oc) => oc.columns(['tenant_id', 'household_id', 'tag_id']).doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  public async deleteMapping(tenant_id: string, household_id: string, tag_id: string, trx?: Transaction<Models>) {
    const res = await this.getDelete(trx)
      .where('tenant_id', '=', tenant_id)
      .where('household_id', '=', household_id)
      .where('tag_id', '=', tag_id)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0) > 0;
  }

  /** Take one tag from these households. Returns how many of them had it. */
  public async deleteTagFromHouseholds(input: {
    tenant_id: string;
    household_ids: string[];
    tag_id: string;
  }): Promise<number> {
    if (!input.household_ids.length) return 0;
    const res = await this.getDelete()
      .where('tenant_id', '=', input.tenant_id)
      .where('household_id', 'in', input.household_ids)
      .where('tag_id', '=', input.tag_id)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0);
  }

  public async deleteByHouseholdIds(input: { tenant_id: string; household_ids: string[] }, trx?: Transaction<Models>) {
    if (!input.household_ids.length) return 0;
    const res = await this.getDelete(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('household_id', 'in', input.household_ids)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0);
  }

  /**
   * Give one tag to each of these households that does not have it yet, in one statement.
   * Returns the households that received it.
   */
  public async addTagToHouseholdsMissingIt(input: {
    tenant_id: string;
    household_ids: string[];
    tag_id: string;
    user_id: string;
  }): Promise<Pick<Selectable<Models['map_households_tags']>, 'household_id'>[]> {
    const db = this.db;
    return (
      db
        .insertInto('map_households_tags')
        .columns(['tenant_id', 'household_id', 'tag_id', 'createdby_id', 'updatedby_id'])
        .expression(
          db
            .selectFrom('households as h')
            .select((eb) => [
              eb.val(input.tenant_id).as('tenant_id'),
              eb.ref('h.id').as('household_id'),
              eb.val(input.tag_id).as('tag_id'),
              eb.val(input.user_id).as('createdby_id'),
              eb.val(input.user_id).as('updatedby_id'),
            ])
            .where('h.tenant_id', '=', input.tenant_id)
            .where('h.id', 'in', input.household_ids)
            .where((eb) =>
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('map_households_tags as m')
                    .select('m.tag_id')
                    .where('m.tenant_id', '=', input.tenant_id)
                    .whereRef('m.household_id', '=', 'h.id')
                    .where('m.tag_id', '=', input.tag_id),
                ),
              ),
            )
            // Two bulk tags of the same households wait for each other's rows in the same order.
            .orderBy('h.id'),
        )
        // Another request may be saving the same tag: its rows are not visible to the check above.
        .onConflict((oc) => oc.columns(['tenant_id', 'household_id', 'tag_id']).doNothing())
        .returning('household_id')
        .execute()
    );
  }

  /** Insert tag links in the caller's transaction, skipping any a unique index rejects. */
  public async insertSkippingConflicts(
    trx: Transaction<Models>,
    rows: OperationDataType<'map_households_tags', 'insert'>[],
  ): Promise<void> {
    await trx
      .insertInto('map_households_tags')
      .values(rows)
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}
