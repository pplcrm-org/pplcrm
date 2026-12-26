import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';

export class MapPersonsTagRepo extends BaseRepository<'map_peoples_tags'> {
  constructor() {
    super('map_peoples_tags');
  }

  public async hasMapping(input: { tenant_id: string; person_id: string; tag_id: string }, trx?: Transaction<Models>) {
    const payload = await this.getSelect(trx)
      .select('person_id')
      .where('person_id', '=', input.person_id)
      .where('tag_id', '=', input.tag_id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
    return !!payload;
  }

  /** Give a person a tag. Returns the new row, or undefined when the person already has the tag. */
  public addIfMissing(row: OperationDataType<'map_peoples_tags', 'insert'>) {
    return this.db
      .insertInto('map_peoples_tags')
      .values(row)
      .onConflict((oc) => oc.columns(['tenant_id', 'person_id', 'tag_id']).doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  public async deleteMapping(
    input: { tenant_id: string; person_id: string; tag_id: string },
    trx?: Transaction<Models>,
  ) {
    const res = await this.getDelete(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('tag_id', '=', input.tag_id)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0) > 0;
  }

  /** Take one tag from these people. Returns the ids of those who had it. */
  public async deleteTagFromPersons(
    input: { tenant_id: string; person_ids: string[]; tag_id: string },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    if (!input.person_ids.length) return [];
    const removed = await this.getDelete(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', 'in', input.person_ids)
      .where('tag_id', '=', input.tag_id)
      .returning('person_id')
      .execute();
    return removed.map((row) => String(row.person_id));
  }

  public async deleteByPersonIds(input: { tenant_id: string; person_ids: string[] }, trx?: Transaction<Models>) {
    if (!input.person_ids.length) return 0;
    const res = await this.getDelete(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', 'in', input.person_ids)
      .executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0);
  }
}
