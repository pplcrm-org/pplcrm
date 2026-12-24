import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * Per-campaign email consent (§15). One row per (campaign, person); no row means
 * "never asked" (not sendable). Address health (bounces/spam) lives in
 * email_suppressions; the person-level DNC flag lives on persons — sendability
 * is the AND of all three, computed where recipients are selected.
 */
export class CampaignSubscriptionsRepo extends BaseRepository<'campaign_subscriptions'> {
  constructor() {
    super('campaign_subscriptions');
  }

  /**
   * Write one person's consent for one campaign. Returns the stored row.
   *
   * With `recorded_at`, the consent was given earlier than now (at a door, on a phone without signal).
   * It is then dated to that moment, and it changes nothing when the person is subscribed already or
   * has unsubscribed at that moment or later. Nothing is returned in that case, so a returned row means
   * that the person was not subscribed before and is now.
   *
   * With `only_if_changed`, a row that has this status already is left as it is and nothing is returned.
   */
  public async setStatus(
    input: {
      tenant_id: string;
      campaign_id: string;
      person_id: string;
      email: string;
      status: 'subscribed' | 'pending' | 'unsubscribed';
      consent_source: 'form' | 'import' | 'manual' | 'copied' | 'canvass';
      user_id: string;
      recorded_at?: Date;
      only_if_changed?: boolean;
    },
    trx?: Transaction<Models>,
  ) {
    const now = new Date();
    const recordedAt = input.recorded_at;
    // `consent_at` and `consent_source` are the evidence that consent was given, so they are
    // written ONLY on the transition to 'subscribed'. Unsubscribing used to null `consent_at` and
    // overwrite `consent_source`, which destroyed the proof of the original opt-in at exactly the
    // moment it is most likely to be asked for; it now records only the new status and the time.
    // On a first-ever non-subscribed row there is nothing to preserve and the columns take their
    // defaults (consent_at NULL, consent_source 'manual' — which is what every caller that passes
    // a non-subscribed status passes anyway).
    const consentFields =
      input.status === 'subscribed' ? { consent_at: recordedAt ?? now, consent_source: input.consent_source } : {};
    const statusFields = {
      status: input.status,
      email: input.email,
      unsubscribed_at: input.status === 'unsubscribed' ? now : null,
      ...consentFields,
    };
    const row = {
      tenant_id: input.tenant_id,
      campaign_id: input.campaign_id,
      person_id: input.person_id,
      createdby_id: input.user_id,
      updatedby_id: input.user_id,
      ...statusFields,
    } as OperationDataType<'campaign_subscriptions', 'insert'>;

    return this.getInsert(trx)
      .values(row)
      .onConflict((oc) => {
        const update = oc.columns(['tenant_id', 'campaign_id', 'person_id']).doUpdateSet({
          ...statusFields,
          updatedby_id: input.user_id,
          updated_at: now,
        });
        if (recordedAt == null) {
          return input.only_if_changed ? update.where('campaign_subscriptions.status', '!=', input.status) : update;
        }
        // In the statement itself, so that an unsubscribe at the same moment cannot slip past it.
        return update.where((eb) =>
          eb.or([
            eb('campaign_subscriptions.status', 'not in', ['subscribed', 'unsubscribed']),
            eb.and([
              eb('campaign_subscriptions.status', '=', 'unsubscribed'),
              eb(
                eb.fn.coalesce('campaign_subscriptions.unsubscribed_at', 'campaign_subscriptions.updated_at'),
                '<',
                recordedAt,
              ),
            ]),
          ]),
        );
      })
      .returningAll()
      .executeTakeFirst();
  }

  /** Confirm a double opt-in: every pending row for this person becomes subscribed. */
  public async confirmPending(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const now = new Date();
    return this.getUpdate(trx)
      .set({ status: 'subscribed', consent_at: now, updated_at: now })
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('status', '=', 'pending')
      .execute();
  }

  /**
   * SendGrid unsubscribe: scoped to the campaign whose newsletter carried the link. Returns the ids of
   * the people whose consent changed.
   *
   * Newsletters go to `persons.email`, while the `email` on a consent row is the address as it was
   * when consent was recorded. The event is therefore matched on either one, ignoring case; matching
   * only the recorded address missed anyone whose address had been edited since.
   */
  public async unsubscribeByEmail(
    input: { tenant_id: string; campaign_id: string; email: string },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    const now = new Date();
    const address = input.email.trim().toLowerCase();
    const changed = await this.getUpdate(trx)
      .set({ status: 'unsubscribed', unsubscribed_at: now, updated_at: now })
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .where((eb) =>
        eb.or([
          eb('email', '=', address),
          eb(
            'person_id',
            'in',
            eb
              .selectFrom('persons')
              .select('persons.id')
              .where('persons.tenant_id', '=', input.tenant_id)
              .where('persons.email', '=', address),
          ),
        ]),
      )
      .where('status', '!=', 'unsubscribed')
      .returning('person_id')
      .execute();
    return [...new Set(changed.map((row) => String(row.person_id)))];
  }

  /** One person's consent rows across campaigns, with campaign labels (person page panel). */
  public async getForPerson(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    return this.getSelect(trx)
      .innerJoin('campaigns', 'campaigns.id', 'campaign_subscriptions.campaign_id')
      .where('campaign_subscriptions.tenant_id', '=', input.tenant_id)
      .where('campaign_subscriptions.person_id', '=', input.person_id)
      .select([
        'campaign_subscriptions.campaign_id',
        'campaign_subscriptions.email',
        'campaign_subscriptions.status',
        'campaign_subscriptions.consent_source',
        'campaign_subscriptions.consent_at',
        'campaign_subscriptions.unsubscribed_at',
        'campaigns.name as campaign_name',
        'campaigns.kind as campaign_kind',
        'campaigns.status as campaign_status',
      ])
      .orderBy('campaigns.created_at', 'desc')
      .execute();
  }

  /** Active suppressions for one email address (any reason), whatever its capitals. */
  public async getSuppressions(input: { tenant_id: string; email: string }, trx?: Transaction<Models>) {
    return (trx ?? this.db)
      .selectFrom('email_suppressions')
      .where('tenant_id', '=', input.tenant_id)
      .where('email', '=', input.email.trim().toLowerCase())
      .select(['reason', 'occurred_at'])
      .execute();
  }

  /** A person's id, email address and name; undefined when the person is not in the tenant. */
  public findPersonEmail(input: {
    tenant_id: string;
    person_id: string;
  }): Promise<Pick<Selectable<Models['persons']>, 'id' | 'email' | 'first_name' | 'last_name'> | undefined> {
    return this.db
      .selectFrom('persons')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .select(['id', 'email', 'first_name', 'last_name'])
      .executeTakeFirst();
  }

  /** A person's email address and do-not-contact settings; undefined when the person is not in the tenant. */
  public findPersonContactFlags(input: {
    tenant_id: string;
    person_id: string;
  }): Promise<
    Pick<Selectable<Models['persons']>, 'id' | 'email' | 'do_not_contact' | 'do_not_contact_channels'> | undefined
  > {
    return this.db
      .selectFrom('persons')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .select(['id', 'email', 'do_not_contact', 'do_not_contact_channels'])
      .executeTakeFirst();
  }

  /**
   * Copy every `subscribed` row from one campaign to another as `copied` consent, keeping the
   * original consent time. A person the target campaign already has a row for is left as is.
   * Returns the number of rows inserted.
   */
  public async copySubscribed(
    input: { tenant_id: string; source_campaign_id: string; target_campaign_id: string; user_id: string },
    trx: Transaction<Models>,
  ): Promise<number> {
    const inserted = await sql<{ id: string }>`
            INSERT INTO campaign_subscriptions
              (tenant_id, campaign_id, person_id, createdby_id, updatedby_id,
               email, status, consent_source, consent_at)
            SELECT tenant_id, ${input.target_campaign_id}, person_id, ${input.user_id}, ${input.user_id},
                   email, 'subscribed', 'copied', consent_at
            FROM campaign_subscriptions
            WHERE tenant_id = ${input.tenant_id}
              AND campaign_id = ${input.source_campaign_id}
              AND status = 'subscribed'
            ON CONFLICT (tenant_id, campaign_id, person_id) DO NOTHING
            RETURNING id
          `.execute(trx);
    return inserted.rows.length;
  }
}
