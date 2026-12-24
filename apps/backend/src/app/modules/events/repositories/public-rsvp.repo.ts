import type { InsertObject, Selectable, Transaction, UpdateObject } from 'kysely';
import { sql } from 'kysely';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * What a public RSVP reads and writes outside the event tables: the workspace's defaults, the
 * person, and the campaign a new person is filed under.
 */
export class PublicRsvpRepo extends BaseRepository<'persons'> {
  constructor() {
    super('persons');
  }

  /** The placeholder household and the admin a public RSVP is recorded under. */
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
    Pick<Selectable<Models['persons']>, 'id' | 'first_name' | 'last_name' | 'mobile' | 'public_id'> | undefined
  > {
    return trx
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name', 'mobile', 'public_id'])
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

  /** The workspace's first campaign by creation date. */
  public async findOldestCampaignId(
    trx: Transaction<Models>,
    tenantId: string,
  ): Promise<Pick<Selectable<Models['campaigns']>, 'id'> | undefined> {
    return trx
      .selectFrom('campaigns')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .orderBy('created_at', 'asc')
      .limit(1)
      .executeTakeFirst();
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
}
