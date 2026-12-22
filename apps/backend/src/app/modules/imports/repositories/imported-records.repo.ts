import type { SelectQueryBuilder, Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * One import's count of a record type attached to its people: `cnt` is the number in the
 * caller's campaign (all campaigns when the caller is not limited to one), `total` the number
 * in every campaign.
 */
export type ImportDependentCountRow = {
  file_id: string | null;
  cnt: number;
  total: string | number | bigint;
};

/**
 * The imports module's queries on the records an import created (people, households,
 * companies, tasks) and on what is attached to those people. The rows are found through
 * their `file_id`, which is the id of the import. They live here, and not in the owning
 * modules' repositories, so that the imports controller builds no query itself.
 */
export class ImportedRecordsRepo extends BaseRepository<'persons'> {
  constructor() {
    super('persons');
  }

  /** `count(*)`, limited to one campaign when `pin` is set. */
  private countInScope(campaignRef: string, pin: string | null) {
    return pin === null ? sql<number>`count(*)` : sql<number>`count(*) filter (where ${sql.ref(campaignRef)} = ${pin})`;
  }

  /** Donations of imported people, counted per import. */
  public async countDonationsByImport(tenantId: string, pin: string | null): Promise<ImportDependentCountRow[]> {
    return this.db
      .selectFrom('donations')
      .innerJoin('persons', 'persons.id', 'donations.person_id')
      .select([
        'persons.file_id',
        this.countInScope('donations.campaign_id', pin).as('cnt'),
        (eb) => eb.fn.countAll().as('total'),
      ])
      .where('donations.tenant_id', '=', tenantId)
      .where('persons.tenant_id', '=', tenantId)
      .where('persons.file_id', 'is not', null)
      .groupBy('persons.file_id')
      .execute();
  }

  /** Issued donation receipts of imported people, counted per import. */
  public async countIssuedReceiptsByImport(tenantId: string, pin: string | null): Promise<ImportDependentCountRow[]> {
    return this.db
      .selectFrom('donation_receipts')
      .innerJoin('persons', 'persons.id', 'donation_receipts.person_id')
      .select([
        'persons.file_id',
        this.countInScope('donation_receipts.campaign_id', pin).as('cnt'),
        (eb) => eb.fn.countAll().as('total'),
      ])
      .where('donation_receipts.tenant_id', '=', tenantId)
      .where('persons.tenant_id', '=', tenantId)
      .where('donation_receipts.status', '=', 'issued')
      .where('persons.file_id', 'is not', null)
      .groupBy('persons.file_id')
      .execute();
  }

  /** Event registrations of imported people, counted per import. */
  public async countEventRegistrationsByImport(
    tenantId: string,
    pin: string | null,
  ): Promise<ImportDependentCountRow[]> {
    return this.db
      .selectFrom('event_registrations')
      .innerJoin('persons', 'persons.id', 'event_registrations.person_id')
      .innerJoin('events', 'events.id', 'event_registrations.event_id')
      .select([
        'persons.file_id',
        this.countInScope('events.campaign_id', pin).as('cnt'),
        (eb) => eb.fn.countAll().as('total'),
      ])
      .where('event_registrations.tenant_id', '=', tenantId)
      .where('events.tenant_id', '=', tenantId)
      .where('persons.tenant_id', '=', tenantId)
      .where('persons.file_id', 'is not', null)
      .groupBy('persons.file_id')
      .execute();
  }

  /** Campaign subscriptions of imported people, counted per import. */
  public async countCampaignSubscriptionsByImport(
    tenantId: string,
    pin: string | null,
  ): Promise<ImportDependentCountRow[]> {
    return this.db
      .selectFrom('campaign_subscriptions')
      .innerJoin('persons', 'persons.id', 'campaign_subscriptions.person_id')
      .select([
        'persons.file_id',
        this.countInScope('campaign_subscriptions.campaign_id', pin).as('cnt'),
        (eb) => eb.fn.countAll().as('total'),
      ])
      .where('campaign_subscriptions.tenant_id', '=', tenantId)
      .where('persons.tenant_id', '=', tenantId)
      .where('persons.file_id', 'is not', null)
      .groupBy('persons.file_id')
      .execute();
  }

  /** How many issued donation receipts belong to the people of one import. */
  public async countIssuedReceiptsForImport(tenantId: string, importId: string): Promise<number> {
    const issued = await this.db
      .selectFrom('donation_receipts')
      .innerJoin('persons', 'persons.id', 'donation_receipts.person_id')
      .select((eb) => eb.fn.countAll().as('cnt'))
      .where('donation_receipts.tenant_id', '=', tenantId)
      .where('persons.tenant_id', '=', tenantId)
      .where('donation_receipts.status', '=', 'issued')
      .where('persons.file_id', '=', importId)
      .executeTakeFirst();
    return Number(issued?.cnt ?? 0);
  }

  /** Whether anyone one import created has a monthly gift that Stripe may still charge. */
  public async hasOngoingPledges(tenantId: string, importId: string): Promise<boolean> {
    const pledge = await this.db
      .selectFrom('donation_pledges')
      .innerJoin('persons', 'persons.id', 'donation_pledges.person_id')
      .select('donation_pledges.id')
      .where('donation_pledges.tenant_id', '=', tenantId)
      .where('persons.tenant_id', '=', tenantId)
      .where('donation_pledges.status', '!=', 'cancelled')
      .where('persons.file_id', '=', importId)
      .limit(1)
      .executeTakeFirst();
    return pledge != null;
  }

  // ---- Deleting what an import created ---------------------------------------------------
  // Every id is derivable from `file_id`, so dependent tables are cleared with
  // `IN (SELECT id … WHERE file_id = …)` and no id array leaves the database.

  /** The ids of the people one import created, as a subquery (not executed here). */
  public importedPersonIdsQuery(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): SelectQueryBuilder<Models, 'persons', { id: string }> {
    return trx
      .selectFrom('persons')
      .select('persons.id')
      .where('persons.tenant_id', '=', tenantId)
      .where('persons.file_id', '=', importId);
  }

  /** Remove every tag from the people one import created. */
  public async deleteTagLinksOfImportedPeople(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('map_peoples_tags')
      .where('tenant_id', '=', tenantId)
      .where('person_id', 'in', this.importedPersonIdsQuery(trx, tenantId, importId))
      .execute();
  }

  /** Remove the people one import created from every list. */
  public async deleteListLinksOfImportedPeople(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('map_lists_persons')
      .where('tenant_id', '=', tenantId)
      .where('person_id', 'in', this.importedPersonIdsQuery(trx, tenantId, importId))
      .execute();
  }

  /** Delete the people one import created. */
  public async deleteImportedPeople(trx: Transaction<Models>, tenantId: string, importId: string): Promise<void> {
    await trx.deleteFrom('persons').where('tenant_id', '=', tenantId).where('file_id', '=', importId).execute();
  }

  /**
   * The households one import created that can go with it: nobody lives there (any more), and it is
   * not the workspace's placeholder household. Run after the import's people are deleted.
   */
  private removableHouseholdIdsQuery(trx: Transaction<Models>, tenantId: string, importId: string) {
    return trx
      .selectFrom('households')
      .select('households.id')
      .where('households.tenant_id', '=', tenantId)
      .where('households.file_id', '=', importId)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('persons')
              .select('persons.id')
              .where('persons.tenant_id', '=', tenantId)
              .whereRef('persons.household_id', '=', 'households.id'),
          ),
        ),
      )
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('tenants')
              .select('tenants.id')
              .where('tenants.id', '=', tenantId)
              .whereRef('tenants.placeholder_household_id', '=', 'households.id'),
          ),
        ),
      );
  }

  /**
   * Delete the empty households one import created, with their tags and list rows. A household where
   * somebody outside the import lives stays as it is, still carrying the import's `file_id`: the
   * caller clears that next. A person must have a household, so deleting it would be refused.
   */
  public async deleteEmptyImportedHouseholds(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('map_households_tags')
      .where('tenant_id', '=', tenantId)
      .where('household_id', 'in', this.removableHouseholdIdsQuery(trx, tenantId, importId))
      .execute();
    await trx
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', tenantId)
      .where('household_id', 'in', this.removableHouseholdIdsQuery(trx, tenantId, importId))
      .execute();
    await trx
      .deleteFrom('households')
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', this.removableHouseholdIdsQuery(trx, tenantId, importId))
      .execute();
  }

  private importedCompanyIdsQuery(trx: Transaction<Models>, tenantId: string, importId: string) {
    return trx
      .selectFrom('companies')
      .select('companies.id')
      .where('companies.tenant_id', '=', tenantId)
      .where('companies.file_id', '=', importId);
  }

  /** Clear the company of every person who belongs to a company one import created. */
  public async clearCompanyOfPeopleInImportedCompanies(
    trx: Transaction<Models>,
    input: { tenant_id: string; import_id: string; user_id: string },
  ): Promise<void> {
    await trx
      .updateTable('persons')
      .set({ company_id: null, updated_at: sql`now()`, updatedby_id: input.user_id })
      .where('tenant_id', '=', input.tenant_id)
      .where('company_id', 'in', this.importedCompanyIdsQuery(trx, input.tenant_id, input.import_id))
      .execute();
  }

  /** Delete the companies one import created. */
  public async deleteImportedCompanies(trx: Transaction<Models>, tenantId: string, importId: string): Promise<void> {
    await trx.deleteFrom('companies').where('tenant_id', '=', tenantId).where('file_id', '=', importId).execute();
  }

  private importedTaskIdsQuery(trx: Transaction<Models>, tenantId: string, importId: string) {
    return trx
      .selectFrom('tasks')
      .select('tasks.id')
      .where('tasks.tenant_id', '=', tenantId)
      .where('tasks.file_id', '=', importId);
  }

  /** Delete the subtasks of the tasks one import created. */
  public async deleteSubtasksOfImportedTasks(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('task_subtasks')
      .where('tenant_id', '=', tenantId)
      .where('task_id', 'in', this.importedTaskIdsQuery(trx, tenantId, importId))
      .execute();
  }

  /** Delete the comments of the tasks one import created. */
  public async deleteCommentsOfImportedTasks(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('task_comments')
      .where('tenant_id', '=', tenantId)
      .where('task_id', 'in', this.importedTaskIdsQuery(trx, tenantId, importId))
      .execute();
  }

  /** Delete the attachments of the tasks one import created. */
  public async deleteAttachmentsOfImportedTasks(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('task_attachments')
      .where('tenant_id', '=', tenantId)
      .where('task_id', 'in', this.importedTaskIdsQuery(trx, tenantId, importId))
      .execute();
  }

  /** Delete the tasks one import created. */
  public async deleteImportedTasks(trx: Transaction<Models>, tenantId: string, importId: string): Promise<void> {
    await trx.deleteFrom('tasks').where('tenant_id', '=', tenantId).where('file_id', '=', importId).execute();
  }
}
