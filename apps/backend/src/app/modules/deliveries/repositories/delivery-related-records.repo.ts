import type { Selectable, Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

type PersonRow = Selectable<Models['persons']>;

/**
 * The deliveries module's reads and writes on tables it does not own (tenants, persons,
 * turfs). They live here, and not in the owning modules' repositories, so that the
 * deliveries controller builds no query itself and adds no import between modules.
 * The methods inherited from BaseRepository are not used.
 */
export class DeliveryRelatedRecordsRepo extends BaseRepository<'turfs'> {
  constructor() {
    super('turfs');
  }

  /** The workspace's placeholder household (the one with no real door). */
  public async findPlaceholderHousehold(
    tenantId: string,
  ): Promise<Pick<Selectable<Models['tenants']>, 'placeholder_household_id'> | undefined> {
    return this.db
      .selectFrom('tenants')
      .select('placeholder_household_id')
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }

  /** Which of these households are marked do-not-contact. */
  public async findHouseholdsDoNotContact(tenantId: string, householdIds: string[]): Promise<string[]> {
    const rows = await this.db
      .selectFrom('households')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', householdIds)
      .where('do_not_contact', '=', true)
      .execute();
    return rows.map((row) => String(row.id));
  }

  /** Household, do-not-contact and deceased state of these people. */
  public async findPersonsContactState(
    tenantId: string,
    personIds: string[],
  ): Promise<Pick<PersonRow, 'id' | 'household_id' | 'do_not_contact' | 'deceased_at'>[]> {
    return this.db
      .selectFrom('persons')
      .select(['id', 'household_id', 'do_not_contact', 'deceased_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', personIds)
      .execute();
  }

  /** Do-not-contact and deceased state of everyone living in these households. */
  public async findResidentsContactState(
    tenantId: string,
    householdIds: string[],
  ): Promise<Pick<PersonRow, 'household_id' | 'do_not_contact' | 'deceased_at'>[]> {
    return this.db
      .selectFrom('persons')
      .select(['household_id', 'do_not_contact', 'deceased_at'])
      .where('tenant_id', '=', tenantId)
      .where('household_id', 'in', householdIds)
      .execute();
  }

  /**
   * The delivery turfs of one campaign that are not retired, locked until `trx` ends (the same lock as
   * `TurfsRepo.lockStatus`), so that nobody is put on one while it is being retired.
   */
  public async findUnretiredDeliveryTurfs(
    trx: Transaction<Models>,
    tenantId: string,
    campaignId: string,
  ): Promise<Pick<Selectable<Models['turfs']>, 'id'>[]> {
    return trx
      .selectFrom('turfs')
      .select(['id'])
      .where('tenant_id', '=', tenantId)
      .where('campaign_id', '=', campaignId)
      .where('mode', '=', 'delivery')
      .where('status', '!=', 'retired')
      .orderBy('id')
      .forNoKeyUpdate()
      .execute();
  }

  /** Set one turf to retired. */
  public async markTurfRetired(
    trx: Transaction<Models>,
    input: { tenant_id: string; turf_id: string; user_id: string },
  ): Promise<void> {
    await trx
      .updateTable('turfs')
      .set({ status: 'retired', updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.turf_id)
      .execute();
  }
}
