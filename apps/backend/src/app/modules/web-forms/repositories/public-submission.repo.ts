import type { InsertObject, Selectable, Transaction, UpdateObject } from 'kysely';
import { sql } from 'kysely';
import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * How long the emails of a donation form wait for the payment. Longer than Stripe keeps a payment page
 * open (a day) and than it keeps reporting a payment again after a failure (three days).
 */
const HELD_FORM_MAIL_DAYS = 7;

/**
 * What a public form submission reads and writes outside `web_forms`: the workspace's defaults, the
 * person and their household, consent, tags, list membership, the activity entry, the stored
 * answers, the yard-sign request and the queued emails.
 */
export class PublicSubmissionRepo extends BaseRepository<'form_submissions'> {
  constructor() {
    super('form_submissions');
  }

  /** The household's open yard-sign delivery request, if it has one. */
  public async findOpenYardSignRequest(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string },
  ): Promise<Pick<Selectable<Models['delivery_requests']>, 'id'> | undefined> {
    return (
      trx
        .selectFrom('delivery_requests')
        .select(['id'])
        .where('tenant_id', '=', input.tenant_id)
        .where('household_id', '=', input.household_id)
        // Yard signs only: an open FLYER request on this household must not block sign intake
        // (the open-per-household index is scoped per purpose).
        .where('purpose', '=', 'yard_sign')
        .where('status', 'in', ['new', 'approved'])
        .executeTakeFirst()
    );
  }

  /** Create a yard-sign delivery request that came from a web form. Does nothing on a conflict. */
  public async insertYardSignRequest(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      campaign_id: string;
      household_id: string;
      person_id: string;
      web_form_id: string;
      user_id: string;
    },
  ): Promise<void> {
    await trx
      .insertInto('delivery_requests')
      .values({
        tenant_id: input.tenant_id,
        campaign_id: input.campaign_id,
        household_id: input.household_id,
        person_id: input.person_id,
        web_form_id: input.web_form_id,
        source: 'web_form',
        status: 'new',
        purpose: 'yard_sign',
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  /** The id of the person with this email, read outside a transaction. `lowercase_email` must already be lower case. */
  public async findPersonIdByEmail(input: {
    tenant_id: string;
    lowercase_email: string;
  }): Promise<Pick<Selectable<Models['persons']>, 'id'> | undefined> {
    return this.db
      .selectFrom('persons')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('email', '=', input.lowercase_email)
      .executeTakeFirst();
  }

  /** The household a person is put in when no address is known. */
  public async findTenantPlaceholderHousehold(
    trx: Transaction<Models>,
    tenantId: string,
  ): Promise<Pick<Selectable<Models['tenants']>, 'placeholder_household_id'> | undefined> {
    return trx.selectFrom('tenants').select(['placeholder_household_id']).where('id', '=', tenantId).executeTakeFirst();
  }

  /** The person with this email in the workspace. `lowercase_email` must already be lower case. */
  public async findPersonByEmail(
    trx: Transaction<Models>,
    input: { tenant_id: string; lowercase_email: string },
  ): Promise<
    | Pick<Selectable<Models['persons']>, 'id' | 'first_name' | 'last_name' | 'mobile' | 'household_id' | 'public_id'>
    | undefined
  > {
    return trx
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name', 'mobile', 'household_id', 'public_id'])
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
   * Add a person. Returns undefined when the workspace already has someone with this email address,
   * also when another submission added them a moment ago: this waits for that one to finish.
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

  /**
   * Record consent for one campaign from a form. Keeps a row that is already there, and then
   * returns undefined.
   */
  public async insertFormSubscription(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      campaign_id: string;
      person_id: string;
      email: string;
      status: 'pending' | 'subscribed';
      consent_at: Date | null;
      user_id: string;
    },
  ): Promise<Pick<Selectable<Models['campaign_subscriptions']>, 'id'> | undefined> {
    return trx
      .insertInto('campaign_subscriptions')
      .values({
        tenant_id: input.tenant_id,
        campaign_id: input.campaign_id,
        person_id: input.person_id,
        email: input.email,
        status: input.status,
        consent_source: 'form',
        consent_at: input.consent_at,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'campaign_id', 'person_id']).doNothing())
      .returning('id')
      .executeTakeFirst();
  }

  /** The status of a person's subscription in one campaign, or undefined when there is none. */
  public async findSubscriptionStatus(
    trx: Transaction<Models>,
    input: { tenant_id: string; campaign_id: string; person_id: string },
  ): Promise<string | undefined> {
    const row = await trx
      .selectFrom('campaign_subscriptions')
      .select('status')
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .where('person_id', '=', input.person_id)
      .executeTakeFirst();
    return row?.status;
  }

  /** Turn every pending subscription of a person into a subscribed one. Returns how many there were. */
  public async confirmPendingSubscriptions(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string },
  ): Promise<number> {
    const result = await trx
      .updateTable('campaign_subscriptions')
      .set({ status: 'subscribed', consent_at: sql`now()`, updated_at: sql`now()` })
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  /** Whether a person is subscribed in this campaign, or in any campaign when `campaign_id` is null. */
  public async isSubscribed(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string; campaign_id: string | null },
  ): Promise<boolean> {
    const { campaign_id } = input;
    const row = await trx
      .selectFrom('campaign_subscriptions')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('status', '=', 'subscribed')
      .$if(campaign_id !== null, (qb) => qb.where('campaign_id', '=', campaign_id))
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The user who created a campaign: the actor for what a person does with a link in an email. */
  public async findCampaignCreator(
    trx: Transaction<Models>,
    input: { tenant_id: string; campaign_id: string },
  ): Promise<Pick<Selectable<Models['campaigns']>, 'createdby_id'> | undefined> {
    return trx
      .selectFrom('campaigns')
      .select('createdby_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.campaign_id)
      .executeTakeFirst();
  }

  /** The tag with this exact name. `name` must already be trimmed and lower case. */
  public async findTagIdByName(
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

  /** Add a tag. Returns undefined when it is there already, also when another transaction has just added it. */
  public async insertTag(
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

  /** Give a person a tag. Returns whether it was added: false when they already had it. */
  public async insertPersonTag(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string; tag_id: string; user_id: string },
  ): Promise<boolean> {
    const added = await trx
      .insertInto('map_peoples_tags')
      .values({
        tenant_id: input.tenant_id,
        person_id: input.person_id,
        tag_id: input.tag_id,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'person_id', 'tag_id']).doNothing())
      .returning('tag_id')
      .executeTakeFirst();
    return added !== undefined;
  }

  /** Put a person on a list. Returns whether they were added: false when they were on it already. */
  public async insertListMembership(
    trx: Transaction<Models>,
    input: { tenant_id: string; person_id: string; list_id: string; user_id: string },
  ): Promise<boolean> {
    const added = await trx
      .insertInto('map_lists_persons')
      .values({
        tenant_id: input.tenant_id,
        person_id: input.person_id,
        list_id: input.list_id,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'list_id', 'person_id']).doNothing())
      .returning('list_id')
      .executeTakeFirst();
    return added !== undefined;
  }

  /** Record the public submission in the activity log of the form. */
  public async insertSubmissionActivity(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      user_id: string;
      form_id: string;
      form_name: string;
      person_id: string;
      email: string;
      /** Set for an entry typed on a volunteer's tablet at a stall. */
      stall?: { stall_link_id: string; volunteer_person_id: string | null; submitted_at: Date };
    },
  ): Promise<void> {
    await trx
      .insertInto('user_activity')
      .values({
        tenant_id: input.tenant_id,
        user_id: input.user_id,
        activity: 'submission',
        entity: 'web_forms',
        entity_id: input.form_id,
        quantity: 1,
        metadata: JSON.stringify({
          person_id: input.person_id,
          email: input.email,
          source: input.stall ? 'stall' : 'public_form',
          entity_label: input.form_name,
          actor: 'anonymous_visitor',
          ...(input.stall
            ? {
                stall_link_id: input.stall.stall_link_id,
                volunteer_person_id: input.stall.volunteer_person_id,
                submitted_at: input.stall.submitted_at.toISOString(),
              }
            : {}),
        }),
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .execute();
  }

  /** Store the answers of one submission. `answers` is the JSON text. */
  public async insertFormSubmission(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      form_id: string;
      person_id: string;
      answers: string;
      /** Set for an entry typed on a volunteer's tablet at a stall. */
      stall?: {
        submitted_at: Date;
        stall_link_id: string;
        companion_session_id: string | null;
        volunteer_person_id: string | null;
      };
    },
  ): Promise<void> {
    await trx
      .insertInto('form_submissions')
      .values({
        tenant_id: input.tenant_id,
        form_id: input.form_id,
        person_id: input.person_id,
        answers: input.answers,
        ...(input.stall ? { source: 'stall' as const, ...input.stall } : {}),
      })
      .execute();
  }

  /**
   * Queue the emails that follow a submission, and return the id of the job. It runs now, or, with
   * `awaits_payment`, only when the gift is recorded (see `releaseHeldFormMail`). A gift that is never
   * paid leaves the job waiting until `HELD_FORM_MAIL_DAYS` have passed; it then ends without an email.
   */
  public async queueFormNotification(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      form_id: string;
      thank_submitter: boolean;
      /** False keeps the staff alert back, whatever the form says. */
      alert_staff: boolean;
      awaits_payment: boolean;
      email: string;
      first_name: string | null;
      last_name: string | null;
      mobile: string | null;
      notes: string | null;
    },
  ): Promise<string> {
    const job = await trx
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'send-webform-notifications',
          formId: input.form_id,
          thankSubmitter: input.thank_submitter,
          ...(input.alert_staff ? {} : { alertStaff: false }),
          ...(input.awaits_payment ? { awaitsPayment: true } : {}),
          tenantId: input.tenant_id,
          email: input.email,
          firstName: input.first_name,
          lastName: input.last_name,
          mobile: input.mobile,
          notes: input.notes,
        }),
        run_at: input.awaits_payment ? sql<Date>`now() + make_interval(days => ${HELD_FORM_MAIL_DAYS})` : new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(job.id);
  }

  /** The workspace's `communications.double_opt_in` setting. */
  public async findDoubleOptInSetting(
    trx: Transaction<Models>,
    tenantId: string,
  ): Promise<Pick<Selectable<Models['settings']>, 'value'> | undefined> {
    return trx
      .selectFrom('settings')
      .select('value')
      .where('tenant_id', '=', tenantId)
      .where('key', '=', 'communications.double_opt_in')
      .executeTakeFirst();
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

  /** The campaign's staff-configured issue list. */
  public async findCampaignIssues(input: {
    tenant_id: string;
    id: string;
  }): Promise<Pick<Selectable<Models['campaigns']>, 'canvass_issues'> | undefined> {
    return this.db
      .selectFrom('campaigns')
      .select('canvass_issues')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }
}
