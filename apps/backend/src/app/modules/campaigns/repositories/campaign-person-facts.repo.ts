import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { SupportLevel, VotingStatus, FactSource } from '../../../../../../../libs/common/src';

/**
 * `ON CONFLICT` assignments that take the new values unless the stored fact was recorded later. The
 * comparison is part of the write, so two answers arriving together still end with the newer one.
 */
function keepNewer(fact: 'support' | 'voting', columns: readonly string[], recordedAt: Date) {
  const storedAt = sql.ref(`campaign_person_facts.${fact}_recorded_at`);
  return Object.fromEntries(
    columns.map((column) => [
      column,
      sql`CASE WHEN ${storedAt} > ${recordedAt} THEN ${sql.ref(`campaign_person_facts.${column}`)} ELSE ${sql.ref(`excluded.${column}`)} END`,
    ]),
  );
}

/**
 * Campaign-scoped person facts (§15): support level + voting status, one row per
 * (campaign, person). No row / NULL field = Unknown. Upserts touch only the
 * fields the caller provided — a knock that records support must not wipe an
 * earlier voting status, and vice versa.
 *
 * A reset to Unknown stores who did it, how and when, like any other value, so that an older answer
 * from a phone that was offline does not replace it. `*_recorded_at` therefore does not mean that
 * there is an answer: only the value itself does.
 */
export class CampaignPersonFactsRepo extends BaseRepository<'campaign_person_facts'> {
  constructor() {
    super('campaign_person_facts');
  }

  public async upsertFact(
    input: {
      tenant_id: string;
      campaign_id: string;
      person_id: string;
      user_id: string;
      /** undefined = leave unchanged; null = reset to Unknown. */
      support_level?: SupportLevel | null;
      voting_status?: VotingStatus | null;
      source: FactSource;
      /**
       * When the answer was given, for a source that can arrive late (a phone that was offline).
       * A stored value recorded after this time is kept. Leave out to record the value as of now.
       */
      recorded_at?: Date;
    },
    trx?: Transaction<Models>,
  ) {
    const now = new Date();
    const recordedAt = input.recorded_at ?? now;
    const hasSupport = input.support_level !== undefined;
    const hasVoting = input.voting_status !== undefined;
    if (!hasSupport && !hasVoting) return undefined;

    const supportFields = hasSupport
      ? {
          support_level: input.support_level,
          support_source: input.source,
          support_recorded_by: input.user_id,
          support_recorded_at: recordedAt,
        }
      : {};
    const votingFields = hasVoting
      ? {
          voting_status: input.voting_status,
          voting_source: input.source,
          voting_recorded_by: input.user_id,
          voting_recorded_at: recordedAt,
        }
      : {};

    const row = {
      tenant_id: input.tenant_id,
      campaign_id: input.campaign_id,
      person_id: input.person_id,
      createdby_id: input.user_id,
      updatedby_id: input.user_id,
      ...supportFields,
      ...votingFields,
    } as OperationDataType<'campaign_person_facts', 'insert'>;

    return this.getInsert(trx)
      .values(row)
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'campaign_id', 'person_id']).doUpdateSet({
          ...(input.recorded_at ? keepNewer('support', Object.keys(supportFields), recordedAt) : supportFields),
          ...(input.recorded_at ? keepNewer('voting', Object.keys(votingFields), recordedAt) : votingFields),
          updatedby_id: input.user_id,
          updated_at: now,
        }),
      )
      .returningAll()
      .executeTakeFirst();
  }

  /** All of one person's facts across campaigns, newest campaign first — the history panel. */
  public async getForPerson(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    return this.getSelect(trx)
      .innerJoin('campaigns', 'campaigns.id', 'campaign_person_facts.campaign_id')
      .where('campaign_person_facts.tenant_id', '=', input.tenant_id)
      .where('campaign_person_facts.person_id', '=', input.person_id)
      .select([
        'campaign_person_facts.campaign_id',
        'campaign_person_facts.support_level',
        'campaign_person_facts.support_source',
        'campaign_person_facts.support_recorded_at',
        'campaign_person_facts.voting_status',
        'campaign_person_facts.voting_source',
        'campaign_person_facts.voting_recorded_at',
        'campaigns.name as campaign_name',
        'campaigns.kind as campaign_kind',
        'campaigns.status as campaign_status',
      ])
      .orderBy('campaigns.created_at', 'desc')
      .execute();
  }

  /**
   * Copy every non-null support level from one campaign to another as `carryover` rows. A person
   * the target campaign already has a row for is left as is. Returns the number of rows inserted.
   */
  public async copySupportLevels(
    input: { tenant_id: string; source_campaign_id: string; target_campaign_id: string; user_id: string },
    trx: Transaction<Models>,
  ): Promise<number> {
    const inserted = await sql<{ id: string }>`
            INSERT INTO campaign_person_facts
              (tenant_id, campaign_id, person_id, createdby_id, updatedby_id,
               support_level, support_source, support_recorded_by, support_recorded_at)
            SELECT tenant_id, ${input.target_campaign_id}, person_id, ${input.user_id}, ${input.user_id},
                   support_level, 'carryover', ${input.user_id}, now()
            FROM campaign_person_facts
            WHERE tenant_id = ${input.tenant_id}
              AND campaign_id = ${input.source_campaign_id}
              AND support_level IS NOT NULL
            ON CONFLICT (tenant_id, campaign_id, person_id) DO NOTHING
            RETURNING id
          `.execute(trx);
    return inserted.rows.length;
  }
}
