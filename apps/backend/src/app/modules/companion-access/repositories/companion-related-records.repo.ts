import type { Insertable, Selectable, Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

type TenantRow = Selectable<Models['tenants']>;
type TurfRow = Selectable<Models['turfs']>;
type CampaignRow = Selectable<Models['campaigns']>;
type ProfileRow = Selectable<Models['profiles']>;
type AuthUserRow = Selectable<Models['authusers']>;
type PersonRow = Selectable<Models['persons']>;
type EventRow = Selectable<Models['events']>;

/**
 * What the volunteer-access flows read from, and in one case write to, tables that belong to other
 * modules: the workspace row, campaigns, turfs, user accounts and profiles, and people.
 *
 * A method with an optional `trx` runs on that transaction when one is given and on the shared
 * connection otherwise. A method with a required `trx` only ever runs inside one.
 */
export class CompanionRelatedRecordsRepo extends BaseRepository<'tenants'> {
  constructor() {
    super('tenants');
  }

  /** When the workspace was suspended, if it is. */
  public findTenantSuspension(tenantId: string): Promise<Pick<TenantRow, 'suspended_at'> | undefined> {
    return this.db.selectFrom('tenants').select('suspended_at').where('id', '=', tenantId).executeTakeFirst();
  }

  /** The household that people without an address are put in. */
  public findPlaceholderHousehold(
    tenantId: string,
    trx: Transaction<Models>,
  ): Promise<Pick<TenantRow, 'placeholder_household_id'> | undefined> {
    return trx.selectFrom('tenants').select('placeholder_household_id').where('id', '=', tenantId).executeTakeFirst();
  }

  public findCampaignKind(tenant_id: string, campaign_id: string): Promise<Pick<CampaignRow, 'kind'> | undefined> {
    return this.db
      .selectFrom('campaigns')
      .select('kind')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', campaign_id)
      .executeTakeFirst();
  }

  public findCampaignStatus(
    tenant_id: string,
    campaign_id: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<CampaignRow, 'status'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('campaigns')
      .select('status')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', campaign_id)
      .executeTakeFirst();
  }

  public findCampaignName(
    tenant_id: string,
    campaign_id: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<CampaignRow, 'name'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('campaigns')
      .select('name')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', campaign_id)
      .executeTakeFirst();
  }

  /** An event's name, end time and campaign. */
  public findEvent(
    tenant_id: string,
    event_id: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<EventRow, 'name' | 'end_time' | 'campaign_id'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('events')
      .select(['name', 'end_time', 'campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', event_id)
      .executeTakeFirst();
  }

  /** The first and last name of a person. */
  public findPersonName(
    tenant_id: string,
    person_id: string,
  ): Promise<Pick<PersonRow, 'first_name' | 'last_name'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .executeTakeFirst();
  }

  /** The turf, with the campaign it belongs to. */
  public findTurfCampaign(
    tenant_id: string,
    turf_id: string,
  ): Promise<Pick<TurfRow, 'id' | 'campaign_id'> | undefined> {
    return this.db
      .selectFrom('turfs')
      .select(['id', 'campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', turf_id)
      .executeTakeFirst();
  }

  public findTurfName(
    tenant_id: string,
    turf_id: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<TurfRow, 'name'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('turfs')
      .select('name')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', turf_id)
      .executeTakeFirst();
  }

  /** The turf, with its status and the campaign it belongs to. */
  public findTurfStatus(
    tenant_id: string,
    turf_id: string,
    trx: Transaction<Models>,
  ): Promise<Pick<TurfRow, 'id' | 'status' | 'campaign_id'> | undefined> {
    return trx
      .selectFrom('turfs')
      .select(['id', 'status', 'campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', turf_id)
      .forNoKeyUpdate()
      .executeTakeFirst();
  }

  /**
   * Marks a draft turf as active, because somebody is on it now. Any other status is left alone, so
   * a turf retired at the same moment is not reopened.
   */
  public async activateDraftTurf(
    input: { tenant_id: string; turf_id: string; user_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('turfs')
      .set({ status: 'active', updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.turf_id)
      .where('status', '=', 'draft')
      .execute();
  }

  /** The mobile number on a user's profile. */
  public findProfileMobile(tenant_id: string, user_id: string): Promise<Pick<ProfileRow, 'mobile'> | undefined> {
    return this.db
      .selectFrom('profiles')
      .select('mobile')
      .where('tenant_id', '=', tenant_id)
      .where('auth_id', '=', user_id)
      .executeTakeFirst();
  }

  /** The mobile number and notification preferences on a user's profile. */
  public findProfileMobileAndPreferences(
    tenant_id: string,
    user_id: string,
    trx: Transaction<Models>,
  ): Promise<Pick<ProfileRow, 'mobile' | 'preferences'> | undefined> {
    return trx
      .selectFrom('profiles')
      .select(['mobile', 'preferences'])
      .where('tenant_id', '=', tenant_id)
      .where('auth_id', '=', user_id)
      .executeTakeFirst();
  }

  public findUserFirstName(tenant_id: string, user_id: string): Promise<Pick<AuthUserRow, 'first_name'> | undefined> {
    return this.db
      .selectFrom('authusers')
      .select('first_name')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', user_id)
      .executeTakeFirst();
  }

  /** The admins and owners of the workspace who are neither deactivated nor deleted. */
  public findActiveAdmins(tenant_id: string, trx: Transaction<Models>): Promise<Pick<AuthUserRow, 'id' | 'email'>[]> {
    return trx
      .selectFrom('authusers')
      .select(['id', 'email'])
      .where('tenant_id', '=', tenant_id)
      .where('role', 'in', ['admin', 'owner'])
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .execute();
  }

  /** Whether this user is one of the accounts `findActiveAdmins` lists. */
  public async isActiveAdmin(tenant_id: string, user_id: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('authusers')
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', user_id)
      .where('role', 'in', ['admin', 'owner'])
      .where('deactivated_at', 'is', null)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The first name, email and mobile number of a person. */
  public findPersonContacts(
    tenant_id: string,
    person_id: string,
    trx?: Transaction<Models>,
  ): Promise<Pick<PersonRow, 'first_name' | 'email' | 'mobile'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('persons')
      .select(['first_name', 'email', 'mobile'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .executeTakeFirst();
  }

  /**
   * One person with this contact. With `email`, the person whose email equals it; it must
   * be lower case. Without it, the person whose mobile number equals `sms` or, when given, `raw`.
   */
  public findPersonIdByContact(
    tenant_id: string,
    contact: { email: string | null; sms: string | null; raw: string | null },
    trx?: Transaction<Models>,
  ): Promise<Pick<PersonRow, 'id'> | undefined> {
    const { email, sms, raw } = contact;
    let match = (trx ?? this.db).selectFrom('persons').select('id').where('tenant_id', '=', tenant_id).limit(1);
    match = email
      ? match.where('email', '=', email)
      : match.where((eb) => eb.or([eb('mobile', '=', sms), ...(raw ? [eb('mobile', '=', raw)] : [])]));
    return match.executeTakeFirst();
  }

  /**
   * Somebody whose access to the volunteer app was approved is an active volunteer (§15). Fills an empty
   * status and moves 'prospective' on; staff chose 'inactive' and 'former' by hand, so those stay.
   */
  public async activateVolunteer(
    input: { tenant_id: string; id: string; user_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('persons')
      .set({ volunteer_status: 'active', updated_at: new Date(), updatedby_id: input.user_id })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .where((eb) => eb.or([eb('volunteer_status', 'is', null), eb('volunteer_status', '=', 'prospective')]))
      .execute();
  }

  /** Adds a person and returns the new id. Throws when the insert returns no row. */
  public insertPerson(row: Insertable<Models['persons']>, trx: Transaction<Models>): Promise<Pick<PersonRow, 'id'>> {
    return trx.insertInto('persons').values(row).returning('id').executeTakeFirstOrThrow();
  }
}
