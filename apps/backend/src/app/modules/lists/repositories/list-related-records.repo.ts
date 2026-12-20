import type { Selectable, Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * The lists module's reads and writes on tables it does not own (campaigns, background_jobs,
 * newsletters, web_forms, teams). They live here, and not in the owning modules' repositories,
 * so that the lists controller builds no query itself and adds no import between modules.
 * The methods inherited from BaseRepository are not used.
 */
export class ListRelatedRecordsRepo extends BaseRepository<'background_jobs'> {
  constructor() {
    super('background_jobs');
  }

  /** The campaign with this id, or the workspace's office campaign when no id is given. */
  public async findCampaignOrOffice(
    tenantId: string,
    campaignId?: string,
  ): Promise<Pick<Selectable<Models['campaigns']>, 'id' | 'status'> | undefined> {
    return this.db
      .selectFrom('campaigns')
      .select(['id', 'status'])
      .where('tenant_id', '=', tenantId)
      .$if(!!campaignId, (qb) => qb.where('id', '=', campaignId as string))
      .$if(!campaignId, (qb) => qb.where('kind', '=', 'office'))
      .executeTakeFirst();
  }

  /** Queue the background job that recomputes one smart list's members. */
  public async queueListRefreshJob(
    input: { tenant_id: string; list_id: string; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    const db = trx ?? this.db;
    await db
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'refresh_list',
          list_id: input.list_id,
          tenant_id: input.tenant_id,
          user_id: input.user_id,
        }),
        run_at: new Date(),
      })
      .execute();
  }

  /** Insert already-built background job rows in the caller's transaction. */
  public async insertBackgroundJobs(
    trx: Transaction<Models>,
    jobs: OperationDataType<'background_jobs', 'insert'>[],
  ): Promise<void> {
    await trx.insertInto('background_jobs').values(jobs).execute();
  }

  /** Sent newsletters that included this list, limited to one campaign when `pin` is set. */
  public async findSentNewslettersIncludingList(
    tenantId: string,
    listId: string,
    pin: string | null,
  ): Promise<Selectable<Models['newsletters']>[]> {
    return this.db
      .selectFrom('newsletters')
      .innerJoin('map_newsletters_lists', 'map_newsletters_lists.newsletter_id', 'newsletters.id')
      .selectAll('newsletters')
      .where('newsletters.tenant_id', '=', tenantId)
      .where('newsletters.status', '=', 'sent')
      .where('map_newsletters_lists.tenant_id', '=', tenantId)
      .where('map_newsletters_lists.list_id', '=', listId)
      .where('map_newsletters_lists.mode', '=', 'include')
      .$if(pin !== null, (qb) => qb.where('newsletters.campaign_id', '=', pin))
      .execute();
  }

  /** Every newsletter that references this list. */
  public async findNewslettersUsingList(
    tenantId: string,
    listId: string,
  ): Promise<Pick<Selectable<Models['newsletters']>, 'id' | 'name' | 'campaign_id'>[]> {
    return this.db
      .selectFrom('newsletters')
      .innerJoin('map_newsletters_lists', 'map_newsletters_lists.newsletter_id', 'newsletters.id')
      .select(['newsletters.id as id', 'newsletters.name as name', 'newsletters.campaign_id as campaign_id'])
      .where('map_newsletters_lists.tenant_id', '=', tenantId)
      .where('map_newsletters_lists.list_id', '=', listId)
      .execute();
  }

  /** Every form that references this list. */
  public async findFormsUsingList(
    tenantId: string,
    listId: string,
  ): Promise<Pick<Selectable<Models['web_forms']>, 'id' | 'name' | 'campaign_id'>[]> {
    return this.db
      .selectFrom('web_forms')
      .innerJoin('map_web_forms_lists', 'map_web_forms_lists.web_form_id', 'web_forms.id')
      .select(['web_forms.id as id', 'web_forms.name as name', 'web_forms.campaign_id as campaign_id'])
      .where('map_web_forms_lists.tenant_id', '=', tenantId)
      .where('map_web_forms_lists.list_id', '=', listId)
      .execute();
  }

  /** Every team that references this list. */
  public async findTeamsUsingList(
    tenantId: string,
    listId: string,
  ): Promise<Pick<Selectable<Models['teams']>, 'id' | 'name'>[]> {
    return this.db
      .selectFrom('teams')
      .innerJoin('map_teams_lists', 'map_teams_lists.team_id', 'teams.id')
      .select(['teams.id as id', 'teams.name as name'])
      .where('map_teams_lists.tenant_id', '=', tenantId)
      .where('map_teams_lists.list_id', '=', listId)
      .execute();
  }
}
