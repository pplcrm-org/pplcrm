import type { Kysely, Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** Some columns of one table's row, as a select of exactly those columns returns them. */
type Columns<T extends keyof Models, K extends keyof Selectable<Models[T]>> = Pick<Selectable<Models[T]>, K>;

export type PortalPledgeRow = Selectable<Models['donation_pledges']>;

/** A household's address columns, as the donor page reads and compares them. */
export type PortalHouseholdAddress = Columns<
  'households',
  'street_num' | 'street1' | 'street2' | 'apt' | 'city' | 'state' | 'zip' | 'country'
>;

/**
 * Every query the donor self-service portal (/g/:token) runs outside its own links table. The
 * portal reads and writes rows of several other modules' tables (persons, donations, pledges,
 * receipts, households, subscriptions, delivery requests); each query is scoped by the tenant
 * the bearer token resolved to.
 */
export class DonorPortalRepo extends BaseRepository<'persons'> {
  constructor() {
    super('persons');
  }

  private conn(trx?: Transaction<Models>): Kysely<Models> {
    return trx ?? this.db;
  }

  // ── Workspace ───────────────────────────────────────────────────────────────

  /** The workspace's admin user: the system actor for donor-initiated writes. */
  public findTenantAdminId(tenantId: string): Promise<Columns<'tenants', 'admin_id'> | undefined> {
    return this.db.selectFrom('tenants').select('admin_id').where('id', '=', tenantId).executeTakeFirst();
  }

  /** The workspace's placeholder ("no real address") household. */
  public findTenantPlaceholderHousehold(
    tenantId: string,
  ): Promise<Columns<'tenants', 'placeholder_household_id'> | undefined> {
    return this.db
      .selectFrom('tenants')
      .select(['placeholder_household_id'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
  }

  public findTenantSlug(tenantId: string): Promise<Columns<'tenants', 'slug'> | undefined> {
    return this.db.selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirst();
  }

  /** The organization's contact email and phone settings, for the "your gift changed" email. */
  public listOrganizationContactSettings(
    tenantId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'settings', 'key' | 'value'>[]> {
    return trx
      .selectFrom('settings')
      .select(['key', 'value'])
      .where('tenant_id', '=', tenantId)
      .where('key', 'in', ['organization.contact_email', 'organization.phone'])
      .execute();
  }

  public findCurrentCampaignSetting(
    tenantId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'settings', 'value'> | undefined> {
    return trx
      .selectFrom('settings')
      .select('value')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'current_campaign')
      .executeTakeFirst();
  }

  // ── Activity log and background jobs ────────────────────────────────────────

  /** One activity entry on a person's record, attributed to `userId`. */
  public async insertPersonActivity(input: {
    tenant_id: string;
    user_id: string;
    person_id: string;
    activity: string;
  }): Promise<void> {
    await this.db
      .insertInto('user_activity')
      .values({
        tenant_id: input.tenant_id,
        user_id: input.user_id,
        activity: input.activity,
        entity: 'persons',
        entity_id: input.person_id,
        quantity: 1,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .execute();
  }

  /** Queue a background job on the default queue, to run now, with three attempts. */
  public async insertPendingJob(
    tenantId: string,
    payload: Record<string, unknown>,
    trx?: Transaction<Models>,
  ): Promise<void> {
    await this.conn(trx)
      .insertInto('background_jobs')
      .values({
        tenant_id: tenantId,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify(payload),
        run_at: new Date(),
        max_attempts: 3,
      })
      .execute();
  }

  // ── The person ──────────────────────────────────────────────────────────────

  public findPersonForSummary(
    tenantId: string,
    personId: string,
  ): Promise<Columns<'persons', 'id' | 'first_name' | 'email' | 'household_id' | 'volunteer_status'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select(['id', 'first_name', 'email', 'household_id', 'volunteer_status'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .executeTakeFirst();
  }

  /** The person a staff member is sending a portal link to. */
  public findPersonForLink(
    tenantId: string,
    personId: string,
  ): Promise<Columns<'persons', 'id' | 'first_name' | 'email'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select(['id', 'first_name', 'email'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .executeTakeFirst();
  }

  public findPersonNameAndEmail(
    tenantId: string,
    personId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'persons', 'first_name' | 'email'> | undefined> {
    return trx
      .selectFrom('persons')
      .select(['first_name', 'email'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .executeTakeFirst();
  }

  public findPersonWithHousehold(
    tenantId: string,
    personId: string,
  ): Promise<Columns<'persons', 'id' | 'household_id'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select(['id', 'household_id'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .executeTakeFirst();
  }

  public findPersonHouseholdId(
    tenantId: string,
    personId: string,
  ): Promise<Columns<'persons', 'household_id'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select(['household_id'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .executeTakeFirst();
  }

  /** How many people live in a household, as the text count Postgres returns. */
  public countHouseholdMembers(tenantId: string, householdId: string): Promise<{ n: string } | undefined> {
    return this.db
      .selectFrom('persons')
      .select(({ fn }) => [fn.countAll<string>().as('n')])
      .where('tenant_id', '=', tenantId)
      .where('household_id', '=', householdId)
      .executeTakeFirst();
  }

  public async movePersonToHousehold(input: {
    tenant_id: string;
    person_id: string;
    household_id: string;
    actor_id: string;
  }): Promise<void> {
    await this.db
      .updateTable('persons')
      .set({ household_id: input.household_id, updatedby_id: input.actor_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .execute();
  }

  /** Fill an empty volunteer status with 'prospective'. Returns the number of rows changed. */
  public async markPersonProspectiveVolunteer(tenantId: string, personId: string): Promise<number> {
    const result = await this.db
      .updateTable('persons')
      .set({ volunteer_status: 'prospective', updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .where('volunteer_status', 'is', null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  // ── Giving history ──────────────────────────────────────────────────────────

  public listDonationsForPerson(
    tenantId: string,
    personId: string,
  ): Promise<
    Columns<
      'donations',
      'id' | 'amount' | 'refunded_amount' | 'currency' | 'method' | 'status' | 'created_at' | 'refunded_at'
    >[]
  > {
    return this.db
      .selectFrom('donations')
      .select(['id', 'amount', 'refunded_amount', 'currency', 'method', 'status', 'created_at', 'refunded_at'])
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .orderBy('created_at', 'desc')
      .execute();
  }

  public listPledgesForPerson(
    tenantId: string,
    personId: string,
  ): Promise<
    Columns<
      'donation_pledges',
      | 'id'
      | 'monthly_amount'
      | 'currency'
      | 'status'
      | 'started_at'
      | 'next_billing_date'
      | 'cancelled_at'
      | 'stripe_customer_id'
      | 'stripe_subscription_id'
    >[]
  > {
    return this.db
      .selectFrom('donation_pledges')
      .select([
        'id',
        'monthly_amount',
        'currency',
        'status',
        'started_at',
        'next_billing_date',
        'cancelled_at',
        'stripe_customer_id',
        'stripe_subscription_id',
      ])
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .orderBy('created_at', 'desc')
      .execute();
  }

  /** Donors see current documents only — a cancelled receipt is a staff-ledger fact. */
  public listIssuedReceiptsForPerson(
    tenantId: string,
    personId: string,
  ): Promise<Columns<'donation_receipts', 'id' | 'kind' | 'receipt_number' | 'year' | 'coverage_year' | 'file_id'>[]> {
    return this.db
      .selectFrom('donation_receipts')
      .select(['id', 'kind', 'receipt_number', 'year', 'coverage_year', 'file_id'])
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .where('status', '=', 'issued')
      .orderBy('issued_at', 'desc')
      .execute();
  }

  /**
   * Whether the donor page of this person shows anything of a campaign other than `campaignId`: a
   * gift, a monthly gift, or an issued receipt. A receipt for a whole year has no campaign of its
   * own, so it is judged by the gifts it lists.
   */
  public async hasGivingOutsideCampaign(tenantId: string, personId: string, campaignId: string): Promise<boolean> {
    const gift = await this.db
      .selectFrom('donations')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .where('campaign_id', '!=', campaignId)
      .limit(1)
      .executeTakeFirst();
    if (gift) return true;

    const pledge = await this.db
      .selectFrom('donation_pledges')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('person_id', '=', personId)
      .where('campaign_id', '!=', campaignId)
      .limit(1)
      .executeTakeFirst();
    if (pledge) return true;

    const receipt = await this.db
      .selectFrom('donation_receipts')
      .select('donation_receipts.id')
      .where('donation_receipts.tenant_id', '=', tenantId)
      .where('donation_receipts.person_id', '=', personId)
      .where('donation_receipts.status', '=', 'issued')
      .where((eb) =>
        eb.or([
          eb.and([
            eb('donation_receipts.campaign_id', 'is not', null),
            eb('donation_receipts.campaign_id', '!=', campaignId),
          ]),
          eb.exists(
            eb
              .selectFrom('donation_receipt_items')
              .innerJoin('donations', 'donations.id', 'donation_receipt_items.donation_id')
              .select('donation_receipt_items.id')
              .whereRef('donation_receipt_items.receipt_id', '=', 'donation_receipts.id')
              .where('donation_receipt_items.tenant_id', '=', tenantId)
              .where('donations.tenant_id', '=', tenantId)
              .where('donations.campaign_id', '!=', campaignId),
          ),
        ]),
      )
      .limit(1)
      .executeTakeFirst();
    return receipt != null;
  }

  public findReceiptForDownload(
    tenantId: string,
    receiptId: string,
  ): Promise<Columns<'donation_receipts', 'id' | 'person_id' | 'file_id' | 'status'> | undefined> {
    return this.db
      .selectFrom('donation_receipts')
      .select(['id', 'person_id', 'file_id', 'status'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', receiptId)
      .executeTakeFirst();
  }

  // ── Monthly gifts ───────────────────────────────────────────────────────────

  public findPledgeById(tenantId: string, pledgeId: string): Promise<PortalPledgeRow | undefined> {
    return this.db
      .selectFrom('donation_pledges')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', pledgeId)
      .executeTakeFirst();
  }

  /** Read a pledge's status and lock its row until the transaction ends. */
  public lockPledgeStatus(
    tenantId: string,
    pledgeId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'donation_pledges', 'status'> | undefined> {
    return trx
      .selectFrom('donation_pledges')
      .select('status')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', pledgeId)
      .forUpdate()
      .executeTakeFirst();
  }

  /** Read a pledge's status and monthly amount and lock its row until the transaction ends. Throws if absent. */
  public lockPledgeStatusAndAmount(
    tenantId: string,
    pledgeId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'donation_pledges', 'status' | 'monthly_amount'>> {
    return trx
      .selectFrom('donation_pledges')
      .select(['status', 'monthly_amount'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', pledgeId)
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  public async markPledgeCancelled(
    input: { tenant_id: string; pledge_id: string; actor_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('donation_pledges')
      .set({ status: 'cancelled', cancelled_at: new Date(), updatedby_id: input.actor_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.pledge_id)
      .execute();
  }

  public async updatePledgeMonthlyAmount(
    input: { tenant_id: string; pledge_id: string; monthly_amount_cents: number; actor_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('donation_pledges')
      .set({ monthly_amount: input.monthly_amount_cents, updatedby_id: input.actor_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.pledge_id)
      .execute();
  }

  /** Read the card page a pledge confirmed last and lock its row until the transaction ends. Throws if absent. */
  public lockPledgeCardSession(
    tenantId: string,
    pledgeId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'donation_pledges', 'last_card_session_id' | 'last_card_session_created_at'>> {
    return trx
      .selectFrom('donation_pledges')
      .select(['last_card_session_id', 'last_card_session_created_at'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', pledgeId)
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  /** Store the card page whose card the pledge uses now. The caller holds the row lock. */
  public async recordPledgeCardSession(
    input: { tenant_id: string; pledge_id: string; session_id: string; session_created_at: Date | null },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('donation_pledges')
      .set({
        last_card_session_id: input.session_id,
        last_card_session_created_at: input.session_created_at,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.pledge_id)
      .execute();
  }

  // ── Mailing address ─────────────────────────────────────────────────────────

  public findHouseholdAddress(tenantId: string, householdId: string): Promise<PortalHouseholdAddress | undefined> {
    return this.db
      .selectFrom('households')
      .select(['street_num', 'street1', 'street2', 'apt', 'city', 'state', 'zip', 'country'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', householdId)
      .executeTakeFirst();
  }

  // ── Email preferences ───────────────────────────────────────────────────────

  public listCampaignSubscriptionsForPerson(
    tenantId: string,
    personId: string,
  ): Promise<
    (Columns<'campaign_subscriptions', 'campaign_id' | 'status'> & {
      campaign_name: Selectable<Models['campaigns']>['name'];
    })[]
  > {
    return this.db
      .selectFrom('campaign_subscriptions')
      .innerJoin('campaigns', 'campaigns.id', 'campaign_subscriptions.campaign_id')
      .select([
        'campaign_subscriptions.campaign_id',
        'campaigns.name as campaign_name',
        'campaign_subscriptions.status',
      ])
      .where('campaign_subscriptions.tenant_id', '=', tenantId)
      .where('campaign_subscriptions.person_id', '=', personId)
      .execute();
  }

  /** `lowercasedEmail` must already be trimmed and lower-cased, as the stored address is. */
  public findEmailSuppression(
    tenantId: string,
    lowercasedEmail: string,
  ): Promise<Columns<'email_suppressions', 'id'> | undefined> {
    return this.db
      .selectFrom('email_suppressions')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('email', '=', lowercasedEmail)
      .executeTakeFirst();
  }

  public findCampaignSubscription(input: {
    tenant_id: string;
    campaign_id: string;
    person_id: string;
  }): Promise<Columns<'campaign_subscriptions', 'id' | 'status'> | undefined> {
    return this.db
      .selectFrom('campaign_subscriptions')
      .select(['id', 'status'])
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .where('person_id', '=', input.person_id)
      .executeTakeFirst();
  }

  public findPersonEmail(
    tenantId: string,
    personId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'persons', 'email'> | undefined> {
    return trx
      .selectFrom('persons')
      .select('email')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', personId)
      .executeTakeFirst();
  }

  /** Unsubscribe, unless already unsubscribed. Returns the number of rows changed. */
  public async markSubscriptionUnsubscribed(
    input: { tenant_id: string; campaign_id: string; person_id: string },
    trx: Transaction<Models>,
  ): Promise<number> {
    const result = await trx
      .updateTable('campaign_subscriptions')
      .set({ status: 'unsubscribed', unsubscribed_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .where('person_id', '=', input.person_id)
      .where('status', '!=', 'unsubscribed')
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  /** Subscribe, unless already subscribed: that keeps the record of the first consent. Returns the number of rows changed. */
  public async markSubscriptionSubscribedFromPortal(
    input: { tenant_id: string; campaign_id: string; person_id: string },
    trx: Transaction<Models>,
  ): Promise<number> {
    const result = await trx
      .updateTable('campaign_subscriptions')
      .set({
        status: 'subscribed',
        consent_source: 'donor_portal',
        consent_at: new Date(),
        unsubscribed_at: null,
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .where('person_id', '=', input.person_id)
      .where('status', '!=', 'subscribed')
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  // ── Yard signs ──────────────────────────────────────────────────────────────

  /**
   * The household's open yard-sign request, or else its newest delivered one. After two households are
   * merged, the delivered one can be newer than the open one.
   */
  public findLatestYardSignRequest(
    tenantId: string,
    householdId: string,
  ): Promise<Columns<'delivery_requests', 'status'> | undefined> {
    return (
      this.db
        .selectFrom('delivery_requests')
        .select(['status'])
        .where('tenant_id', '=', tenantId)
        .where('household_id', '=', householdId)
        // The donor page's control is a yard sign; a flyer request is a different task.
        .where('purpose', '=', 'yard_sign')
        .where('status', 'in', ['new', 'approved', 'delivered'])
        .orderBy(sql<boolean>`status IN ('new', 'approved')`, 'desc')
        .orderBy('created_at', 'desc')
        .executeTakeFirst()
    );
  }

  /** A yard-sign request for the household that is still new or approved. */
  public findOpenYardSignRequest(
    tenantId: string,
    householdId: string,
    trx: Transaction<Models>,
  ): Promise<Columns<'delivery_requests', 'id'> | undefined> {
    return (
      trx
        .selectFrom('delivery_requests')
        .select(['id'])
        .where('tenant_id', '=', tenantId)
        .where('household_id', '=', householdId)
        // Yard signs only — an open flyer request must not block the donor's sign ask.
        .where('purpose', '=', 'yard_sign')
        .where('status', 'in', ['new', 'approved'])
        .executeTakeFirst()
    );
  }

  public async insertYardSignRequest(
    input: { tenant_id: string; campaign_id: string; household_id: string; person_id: string; actor_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .insertInto('delivery_requests')
      .values({
        tenant_id: input.tenant_id,
        campaign_id: input.campaign_id,
        household_id: input.household_id,
        person_id: input.person_id,
        web_form_id: null,
        source: 'donor_portal',
        status: 'new',
        purpose: 'yard_sign',
        createdby_id: input.actor_id,
        updatedby_id: input.actor_id,
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}
