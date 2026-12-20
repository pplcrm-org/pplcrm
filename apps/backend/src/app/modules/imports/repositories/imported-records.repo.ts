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

  private importedHouseholdIdsQuery(trx: Transaction<Models>, tenantId: string, importId: string) {
    return trx
      .selectFrom('households')
      .select('households.id')
      .where('households.tenant_id', '=', tenantId)
      .where('households.file_id', '=', importId);
  }

  /** Remove every tag from the households one import created. */
  public async deleteTagLinksOfImportedHouseholds(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('map_households_tags')
      .where('tenant_id', '=', tenantId)
      .where('household_id', 'in', this.importedHouseholdIdsQuery(trx, tenantId, importId))
      .execute();
  }

  /** Remove the households one import created from every list. */
  public async deleteListLinksOfImportedHouseholds(
    trx: Transaction<Models>,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await trx
      .deleteFrom('map_lists_households')
      .where('tenant_id', '=', tenantId)
      .where('household_id', 'in', this.importedHouseholdIdsQuery(trx, tenantId, importId))
      .execute();
  }

  /** Delete the households one import created. */
  public async deleteImportedHouseholds(trx: Transaction<Models>, tenantId: string, importId: string): Promise<void> {
    await trx.deleteFrom('households').where('tenant_id', '=', tenantId).where('file_id', '=', importId).execute();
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
