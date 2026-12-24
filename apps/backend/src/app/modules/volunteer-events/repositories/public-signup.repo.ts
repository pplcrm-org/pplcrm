import type { InsertObject, Selectable, Transaction, UpdateObject } from 'kysely';
import { sql } from 'kysely';
import { InternalError } from '../../../errors/app-errors';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * What a public volunteer signup reads and writes outside the volunteer tables: the workspace's
 * defaults, the person, their tags, the activity entry and the campaign a new person is filed under.
 */
export class PublicSignupRepo extends BaseRepository<'persons'> {
  constructor() {
    super('persons');
  }

  /** The workspace's name, for the public page. */
  public async findTenantName(tenantId: string): Promise<Pick<Selectable<Models['tenants']>, 'name'> | undefined> {
    return this.db.selectFrom('tenants').select(['name']).where('id', '=', tenantId).executeTakeFirst();
  }

  /** The placeholder household and the admin a public signup is recorded under. */
  public async findTenantSignupDefaults(
    trx: Transaction<Models>,
    tenantId: string,
  ): Promise<Pick<Selectable<Models['tenants']>, 'placeholder_household_id' | 'admin_id'> | undefined> {
    return trx
      .selectFrom('tenants')
      .select(['placeholder_household_id', 'admin_id'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }

  /** The person with this email in the workspace. `lowercase_email` must already be lower case. */
  public async findPersonByEmail(
    trx: Transaction<Models>,
    input: { tenant_id: string; lowercase_email: string },
  ): Promise<
    | Pick<
        Selectable<Models['persons']>,
        'id' | 'first_name' | 'last_name' | 'mobile' | 'volunteer_status' | 'public_id'
      >
    | undefined
  > {
    return trx
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name', 'mobile', 'volunteer_status', 'public_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('email', '=', input.lowercase_email)
      .executeTakeFirst();
  }

  public async updatePerson(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string; row: UpdateObject<Models, 'persons'> },
  ): Promise<void> {
    await trx
      .updateTable('persons')
      .set(input.row)
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /**
   * Returns undefined when the workspace already has a person with this email. The insert waits for
   * another submission that is adding that person now. A failed insert would end the whole submission.
   */
  public async insertPerson(
    trx: Transaction<Models>,
    row: InsertObject<Models, 'persons'>,
  ): Promise<Pick<Selectable<Models['persons']>, 'id'> | undefined> {
    return trx
      .insertInto('persons')
      .values(row)
      .onConflict((oc) =>
        oc
          .columns(['tenant_id', 'email'])
          // The condition of the index idx_persons_tenant_email_unique.
          .where(sql<boolean>`email IS NOT NULL AND TRIM(BOTH FROM email) <> ''`)
          .doNothing(),
      )
      .returning('id')
      .executeTakeFirst();
  }

  /** The tag with this exact name, added when there is none. `name` must already be trimmed and lower case. */
  public async findOrCreateTag(
    trx: Transaction<Models>,
    input: { tenant_id: string; name: string; user_id: string },
  ): Promise<Pick<Selectable<Models['tags']>, 'id'>> {
    const tag =
      (await this.findTagIdByName(trx, input)) ??
      (await this.insertTag(trx, input)) ??
      // Another signup added it a moment ago; the insert waited for that signup to be saved.
      (await this.findTagIdByName(trx, input));
    if (!tag) throw new InternalError('A signup tag was neither found nor added.');
    return tag;
  }

  /** The tag with this exact name. `name` must already be trimmed and lower case. */
  private async findTagIdByName(
    trx: Transaction<Models>,
    input: { tenant_id: string; name: string },
  ): Promise<Pick<Selectable<Models['tags']>, 'id'> | undefined> {
    return trx
      .selectFrom('tags')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('name', '=', input.name)
      .where('type', '=', 'tag')
      .executeTakeFirst();
  }

  /** Returns undefined when the workspace already has the tag. A failed insert would end the whole signup. */
  private async insertTag(
    trx: Transaction<Models>,
    input: { tenant_id: string; name: string; user_id: string },
  ): Promise<Pick<Selectable<Models['tags']>, 'id'> | undefined> {
    return trx
      .insertInto('tags')
      .values({
        tenant_id: input.tenant_id,
        name: input.name,
        type: 'tag',
        deletable: true,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'name', 'type']).doNothing())
      .returning('id')
      .executeTakeFirst();
  }

  /** The link between a person and a tag, if there is one. */
  public async findPersonTag(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string; tag_id: string },
  ): Promise<Pick<Selectable<Models['map_peoples_tags']>, 'person_id'> | undefined> {
    return trx
      .selectFrom('map_peoples_tags')
      .select('person_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('tag_id', '=', input.tag_id)
      .executeTakeFirst();
  }

  /** Tag a person. Does nothing when they already have the tag. */
  public async insertPersonTag(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string; tag_id: string; user_id: string },
  ): Promise<void> {
    await trx
      .insertInto('map_peoples_tags')
      .values({
        tenant_id: input.tenant_id,
        person_id: input.person_id,
        tag_id: input.tag_id,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'person_id', 'tag_id']).doNothing())
      .execute();
  }

  /** Record the public signup in the activity log of the event. */
  public async insertSignupActivity(
    trx: Transaction<Models>,
    input: { tenant_id: string; user_id: string; event_id: string; person_id: string; email: string },
  ): Promise<void> {
    await trx
      .insertInto('user_activity')
      .values({
        tenant_id: input.tenant_id,
        user_id: input.user_id,
        activity: 'signup',
        entity: 'volunteer_events',
        entity_id: input.event_id,
        quantity: 1,
        metadata: JSON.stringify({ person_id: input.person_id, email: input.email }),
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .execute();
  }

  /** The workspace's `current_campaign` setting. */
  public async findCurrentCampaignSetting(
    trx: Transaction<Models>,
    tenantId: string,
  ): Promise<Pick<Selectable<Models['settings']>, 'value'> | undefined> {
    return trx
      .selectFrom('settings')
      .select('value')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'current_campaign')
      .executeTakeFirst();
  }

  /** One campaign of the workspace, in no particular order. */
  public async findAnyCampaignId(
    trx: Transaction<Models>,
    tenantId: string,
  ): Promise<Pick<Selectable<Models['campaigns']>, 'id'> | undefined> {
    return trx.selectFrom('campaigns').select('id').where('tenant_id', '=', tenantId).limit(1).executeTakeFirst();
  }
}
