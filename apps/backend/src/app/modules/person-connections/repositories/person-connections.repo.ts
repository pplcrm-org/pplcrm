import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** The two people a connection joins and how they are related. */
export type ConnectionEndpoints = Pick<
  Selectable<Models['person_connections']>,
  'from_person_id' | 'to_person_id' | 'relation_type'
>;

export class PersonConnectionsRepo extends BaseRepository<'person_connections'> {
  constructor() {
    super('person_connections');
  }

  public async getForPerson(input: { tenant_id: string; person_id: string }) {
    const { tenant_id, person_id } = input;
    return this.db
      .selectFrom('person_connections as pc')
      .innerJoin('persons as fp', (join) =>
        join.onRef('fp.id', '=', 'pc.from_person_id').on('fp.tenant_id', '=', tenant_id),
      )
      .innerJoin('persons as tp', (join) =>
        join.onRef('tp.id', '=', 'pc.to_person_id').on('tp.tenant_id', '=', tenant_id),
      )
      .select([
        'pc.id',
        'pc.tenant_id',
        'pc.from_person_id',
        'pc.to_person_id',
        'pc.relation_type',
        'pc.custom_label',
        'pc.is_mutual',
        'pc.notes',
        'pc.created_at',
        'fp.first_name as from_first_name',
        'fp.last_name as from_last_name',
        'tp.first_name as to_first_name',
        'tp.last_name as to_last_name',
        // Spouses are usually at one address. When they are not, one of the two addresses may be old.
        sql<boolean>`pc.relation_type = 'spouse' AND fp.household_id <> tp.household_id`.as('spouse_elsewhere'),
      ])
      .where('pc.tenant_id', '=', tenant_id)
      .where((eb) =>
        eb.or([
          eb('pc.from_person_id', '=', person_id),
          eb.and([eb('pc.is_mutual', '=', true), eb('pc.to_person_id', '=', person_id)]),
        ]),
      )
      .orderBy('pc.created_at', 'desc')
      .execute();
  }

  public async countForPerson(input: { tenant_id: string; person_id: string }) {
    const { tenant_id, person_id } = input;
    const result = await this.db
      .selectFrom('person_connections as pc')
      .select(({ fn }) => [fn.count<string>('pc.id').as('cnt')])
      .where('pc.tenant_id', '=', tenant_id)
      .where((eb) =>
        eb.or([
          eb('pc.from_person_id', '=', person_id),
          eb.and([eb('pc.is_mutual', '=', true), eb('pc.to_person_id', '=', person_id)]),
        ]),
      )
      .executeTakeFirst();
    return Number(result?.cnt ?? 0);
  }

  public async deleteByPersonId(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const db = trx ?? this.db;
    const { tenant_id, person_id } = input;
    return db
      .deleteFrom('person_connections')
      .where('tenant_id', '=', tenant_id)
      .where((eb) => eb.or([eb('from_person_id', '=', person_id), eb('to_person_id', '=', person_id)]))
      .execute();
  }

  /**
   * The id of a connection of this type that already says what the new one would: one from the same
   * person to the same person, or a mutual one entered from the other person. A one-way connection from
   * the other person says something else, so it does not count.
   */
  public findExisting(input: {
    tenant_id: string;
    from_person_id: string;
    to_person_id: string;
    relation_type: ConnectionEndpoints['relation_type'];
  }): Promise<{ id: string } | undefined> {
    return this.db
      .selectFrom('person_connections')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('relation_type', '=', input.relation_type)
      .where((eb) =>
        eb.or([
          eb.and([eb('from_person_id', '=', input.from_person_id), eb('to_person_id', '=', input.to_person_id)]),
          eb.and([
            eb('is_mutual', '=', true),
            eb('from_person_id', '=', input.to_person_id),
            eb('to_person_id', '=', input.from_person_id),
          ]),
        ]),
      )
      .executeTakeFirst();
  }

  /** The two people and the relation type of one connection in the tenant. */
  public findEndpoints(input: { tenant_id: string; id: string }): Promise<ConnectionEndpoints | undefined> {
    return this.db
      .selectFrom('person_connections')
      .select(['from_person_id', 'to_person_id', 'relation_type'])
      .where('id', '=', input.id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
  }

  /** The full name of each of these people in the tenant, by id. A person without a name is left out. */
  public async findPersonNames(input: { tenant_id: string; ids: string[] }): Promise<Map<string, string>> {
    const people = await this.db
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
    const names = new Map<string, string>();
    for (const person of people) {
      const name = [person.first_name, person.last_name].filter(Boolean).join(' ');
      if (name) names.set(String(person.id), name);
    }
    return names;
  }
}
