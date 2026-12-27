import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';
import { GIFT_COPY_METADATA } from '../../../lib/user-activity.repo';
import { logger } from '../../../logger';

const DEFAULT_JOB_ATTEMPTS = 3;

/** A background job id, as text that Postgres can always read as a bigint. */
const JOB_ID = /^\d{1,18}$/;

/** Some columns of one table's row, as a select of exactly those columns returns them. */
type Columns<T extends keyof Models, K extends keyof Selectable<Models[T]>> = Pick<Selectable<Models[T]>, K>;

/** Something that happened to one or more gifts of a donor. A pledge or a year-end run may name no gift. */
export interface GiftActivity {
  tenant_id: string;
  user_id: string;
  person_id: string | null;
  donation_ids: readonly string[];
  activity: string;
}

/** A person's name and email joined to their household's address; household columns are null without one. */
export type DonorPersonWithHousehold = Columns<'persons', 'first_name' | 'middle_names' | 'last_name' | 'email'> & {
  [K in 'street_num' | 'street1' | 'street2' | 'apt' | 'city' | 'state' | 'zip' | 'country']:
    Selectable<Models['households']>[K] | null;
};

/**
 * The queries the donations module runs against tables that belong to other modules: persons,
 * households, tenants, campaigns, files, the activity log and the background-job queue.
 */
export class DonationRelatedRepo extends BaseRepository<'user_activity'> {
  constructor() {
    super('user_activity');
  }

  private conn(trx?: Transaction<Models>): Kysely<Models> {
    return trx ?? this.db;
  }

  // ── Activity log and background jobs ────────────────────────────────────────

  /**
   * One activity entry on the donor's record, and a copy of it on each gift it is about, so that the
   * page of a gift lists that gift's own history. The copies are marked, because the activity list of
   * the whole workspace shows each event once (`isNotGiftCopy`). `person_id` is null when the donor
   * was deleted: the entry is then on the gifts alone.
   */
  public async insertGiftActivity(input: GiftActivity, trx?: Transaction<Models>): Promise<void> {
    const { tenant_id, user_id, person_id, donation_ids, activity } = input;
    const common = { tenant_id, user_id, activity, quantity: 1, createdby_id: user_id, updatedby_id: user_id };
    const onPerson =
      person_id != null || donation_ids.length === 0 ? [{ ...common, entity: 'persons', entity_id: person_id }] : [];
    const metadata = person_id == null ? null : JSON.stringify(GIFT_COPY_METADATA);
    const onGifts = donation_ids.map((id) => ({ ...common, entity: 'donations', entity_id: id, metadata }));
    await this.conn(trx)
      .insertInto('user_activity')
      .values([...onPerson, ...onGifts])
      .execute();
  }

  /**
   * The same entry, written inside the caller's transaction but allowed to fail without taking the
   * transaction down with it. In Postgres a failed statement aborts the whole transaction, so
   * catching the error alone is not enough: COMMIT would then roll back the gift, refund or dispute
   * this entry describes. The savepoint confines the failure to the activity insert.
   */
  public async insertGiftActivityBestEffort(input: GiftActivity, trx: Transaction<Models>): Promise<void> {
    await sql`SAVEPOINT donation_activity`.execute(trx);
    try {
      await this.insertGiftActivity(input, trx);
      await sql`RELEASE SAVEPOINT donation_activity`.execute(trx);
    } catch (err) {
      await sql`ROLLBACK TO SAVEPOINT donation_activity`.execute(trx);
      logger.error(
        { err, tenantId: input.tenant_id, personId: input.person_id, donationIds: input.donation_ids },
        'Failed to write donation activity entry',
      );
    }
  }

  /** Queue a background job on the default queue, to run now, with three attempts unless told otherwise. */
  public async insertPendingJob(
    trx: Transaction<Models>,
    tenantId: string,
    payload: Record<string, unknown>,
    maxAttempts = DEFAULT_JOB_ATTEMPTS,
  ): Promise<void> {
    await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify(payload),
        run_at: new Date(),
        max_attempts: maxAttempts,
      })
      .execute();
  }

  /**
   * Send the emails of a public donation form now that its gift is recorded. The submission queued them
   * to wait for the payment (`PublicSubmissionRepo.queueFormNotification`). The id comes back from
   * Stripe, so one that is not a waiting job of this workspace changes nothing.
   */
  public async releaseHeldFormMail(trx: Transaction<Models>, tenantId: string, jobId: string): Promise<void> {
    if (!JOB_ID.test(jobId)) return;
    await trx
      .updateTable('background_jobs')
      .set({ run_at: sql`now()`, payload: sql`payload - 'awaitsPayment'` })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', jobId)
      .where('status', '=', 'pending')
      .where(sql<boolean>`payload ->> 'type' = 'send-webform-notifications'`)
      .execute();
  }

  // ── Persons ─────────────────────────────────────────────────────────────────

  public findPersonId(tenantId: string, personId: string): Promise<Columns<'persons', 'id'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select(['id'])
      .where('id', '=', personId)
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
  }

  /**
   * Whether another workspace has a person with this id. Row security hides that person from a
   * signed-in request, so call it with `runAcrossTenants`. It says yes or no and returns no data.
   */
  public async isPersonOfAnotherWorkspace(tenantId: string, personId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('persons')
      .select('id')
      .where('id', '=', personId)
      .where('tenant_id', '!=', tenantId)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The name and email copied onto a gift or pledge when it is recorded. */
  public findPersonNameAndEmail(
    tenantId: string,
    personId: string,
  ): Promise<Columns<'persons', 'first_name' | 'last_name' | 'email'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select(['first_name', 'last_name', 'email'])
      .where('id', '=', personId)
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
  }

  /** The donor's name, email and household address, for the snapshot frozen onto a receipt. */
  public findPersonWithHouseholdAddress(
    tenantId: string,
    personId: string,
  ): Promise<DonorPersonWithHousehold | undefined> {
    return this.db
      .selectFrom('persons')
      .leftJoin('households', 'households.id', 'persons.household_id')
      .select([
        'persons.first_name',
        'persons.middle_names',
        'persons.last_name',
        'persons.email',
        'households.street_num',
        'households.street1',
        'households.street2',
        'households.apt',
        'households.city',
        'households.state',
        'households.zip',
        'households.country',
      ])
      .where('persons.tenant_id', '=', tenantId)
      .where('persons.id', '=', personId)
      .executeTakeFirst();
  }

  // ── Workspace, campaigns, files ─────────────────────────────────────────────

  /**
   * `tenants` is looked up by primary id (it's on the tenant-scope allow-list — scoping the tenant
   * table by tenant_id would be circular).
   */
  public findTenantCountry(tenantId: string): Promise<Columns<'tenants', 'country'> | undefined> {
    return this.db.selectFrom('tenants').select('country').where('id', '=', tenantId).executeTakeFirst();
  }

  /** The donation page with this id, if it is one of this workspace's. */
  public findDonationPageId(tenantId: string, formId: string): Promise<Columns<'web_forms', 'id'> | undefined> {
    return this.db
      .selectFrom('web_forms')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', formId)
      .where('form_type', 'in', ['donation', 'recurring_donation'])
      .executeTakeFirst();
  }

  public findCampaignKindAndSeat(
    tenantId: string,
    campaignId: string,
  ): Promise<Columns<'campaigns', 'kind' | 'seat_name'> | undefined> {
    return this.db
      .selectFrom('campaigns')
      .select(['kind', 'seat_name'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', campaignId)
      .executeTakeFirst();
  }

  public listCampaignKindsAndSeats(
    tenantId: string,
    campaignIds: string[],
    trx?: Transaction<Models>,
  ): Promise<Columns<'campaigns', 'kind' | 'seat_name'>[]> {
    return (trx ?? this.db)
      .selectFrom('campaigns')
      .select(['kind', 'seat_name'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', campaignIds)
      .execute();
  }

  public findFileStorageKey(tenantId: string, fileId: string): Promise<Columns<'files', 'storage_key'> | undefined> {
    return this.db
      .selectFrom('files')
      .select(['storage_key'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', fileId)
      .executeTakeFirst();
  }
}
