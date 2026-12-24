import type { Selectable } from 'kysely';
import { sql } from 'kysely';

import { TASK_OPEN_STATUSES } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';
import { knockStands, lastUndoPerDoor } from '../../canvassing/lib/standing-knock';

/** Inbox / Sent folder ids, as everywhere else in the emails module. */
const INBOX_FOLDER_ID = '11';
const SENT_FOLDER_ID = '3';

/**
 * Hard cap on rows either SLA-breach candidate query returns, oldest first (REVIEW7 A2). The
 * calendar-age pre-filter bounds candidates by predicate only, so a workspace that stops working
 * its inbox for a month could push tens of thousands of rows through every dashboard load. Past the cap the breach COUNT reads "at least this many";
 * oldest-first means the rows shown are the longest-breached ones, which is what triage needs.
 */
const BREACH_CANDIDATE_CAP = 2000;

/** An open inbox email older than the response deadline, with the times of its first responses. */
export interface BreachedEmailCandidate {
  id: string;
  from_email: string | null;
  subject: string | null;
  created_at: Date;
  assigned_to: string | null;
  first_comment_at: Date | null;
  first_outbound_at: Date | null;
}

/** The open inbox emails of one assignee (null: nobody), and when the oldest of them arrived. */
export interface OpenInboxCountRow {
  assigned_to: Selectable<Models['emails']>['assigned_to'];
  /** In the counted campaign, or in all of them. */
  cnt: string;
  /** The arrival of the oldest of those; null when there is none. */
  oldest: Date | null;
  /** In every campaign the caller may see. */
  cnt_all: string;
}

/** The live (not precomputed) reads of the dashboard. Every one is limited to one workspace. */
export class DashboardRepo extends BaseRepository<'emails'> {
  constructor() {
    super('emails');
  }

  /**
   * Open inbox emails created at or before `cutoff` that are not marked as replied, oldest first, each
   * with the time of its first comment and of the first email its campaign sent to its sender.
   * `campaignId` limits the result to one campaign.
   *
   * The replied marker is needed besides the sent mail: a reply goes to the Reply-To address, which can
   * differ from the sender's. It holds the time of the latest reply, so it is not a first-response time.
   *
   * The first reply is found as in readResponseStats (dashboard-stats.service.ts), which says why: by
   * sorting the emails and the sent mail together instead of looking replies up per email.
   */
  public async findBreachedEmailCandidates(
    tenant_id: string,
    campaignId: string | null,
    cutoff: Date,
  ): Promise<BreachedEmailCandidate[]> {
    const res = await sql<BreachedEmailCandidate>`
      WITH candidates AS MATERIALIZED (
        SELECT
          e.id, e.campaign_id, e.from_email, e.subject, e.created_at, e.assigned_to, btrim(e.from_email) AS address
        FROM emails e
        WHERE e.tenant_id = ${tenant_id}
          AND e.folder_id = ${INBOX_FOLDER_ID}
          AND e.status = 'open'
          AND e.detached_at IS NULL
          AND e.replied_at IS NULL
          AND (${campaignId}::bigint IS NULL OR e.campaign_id = ${campaignId}::bigint)
          AND e.created_at <= ${cutoff}
        ORDER BY e.created_at ASC, e.id ASC
        LIMIT ${BREACH_CANDIDATE_CAP}
      ),
      sent AS MATERIALIZED (
        SELECT e2.campaign_id, r.email AS address, e2.created_at
        FROM emails e2
        JOIN email_recipients r ON r.email_id = e2.id AND r.tenant_id = ${tenant_id} AND r.kind = 'to'
        WHERE e2.tenant_id = ${tenant_id}
          AND e2.folder_id = ${SENT_FOLDER_ID}
          -- A reply is later than the email it answers.
          AND e2.created_at > (SELECT min(created_at) FROM candidates)
      ),
      timeline AS (
        SELECT id, from_email, subject, created_at, assigned_to,
          -- An arrival sorts before mail sent at the same moment, so that mail is not its reply.
          -- Mail of another campaign to the same person does not answer this one.
          min(created_at) FILTER (WHERE id IS NULL)
            OVER (PARTITION BY campaign_id, address ORDER BY created_at DESC, (id IS NULL)) AS first_outbound_at
        FROM (
          SELECT id, campaign_id, from_email, subject, created_at, assigned_to, address FROM candidates
          UNION ALL
          SELECT NULL, campaign_id, NULL, NULL, created_at, NULL, address FROM sent WHERE address IS NOT NULL
        ) mail
      )
      SELECT
        e.id::text AS id,
        e.from_email,
        e.subject,
        e.created_at,
        e.assigned_to::text AS assigned_to,
        cm.first_comment_at,
        e.first_outbound_at
      FROM timeline e
      LEFT JOIN LATERAL (
        SELECT min(c.created_at) AS first_comment_at
        FROM email_comments c
        WHERE c.tenant_id = ${tenant_id} AND c.email_id = e.id
      ) cm ON true
      WHERE e.id IS NOT NULL
      ORDER BY e.created_at ASC, e.id ASC
    `.execute(this.db);
    return res.rows;
  }

  /** Open tasks created at or before `cutoff`, oldest first. */
  public findOpenTasksCreatedBefore(
    tenant_id: string,
    cutoff: Date,
  ): Promise<Pick<Selectable<Models['tasks']>, 'id' | 'name' | 'created_at' | 'assigned_to'>[]> {
    return (
      this.db
        .selectFrom('tasks')
        .select(['id', 'name', 'created_at', 'assigned_to'])
        .where('tenant_id', '=', tenant_id)
        .where('status', 'in', [...TASK_OPEN_STATUSES])
        .where('created_at', '<=', cutoff)
        .orderBy('created_at', 'asc')
        // The result is cut into pages afterwards, so equal times need a fixed order too.
        .orderBy('id', 'asc')
        .limit(BREACH_CANDIDATE_CAP)
        .execute()
    );
  }

  /** The id and name of every user of the workspace. */
  public listUserNames(
    tenant_id: string,
  ): Promise<Pick<Selectable<Models['authusers']>, 'id' | 'first_name' | 'last_name'>[]> {
    return this.db
      .selectFrom('authusers')
      .select(['id', 'first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .execute();
  }

  /**
   * The number of open inbox emails per assignee in one campaign (null: all), with the arrival time of
   * the oldest one, and their number in every campaign the caller may see. `campaignPin` is the only
   * campaign of a caller who is limited to one.
   */
  public countOpenInboxEmailsByAssignee(
    tenant_id: string,
    campaignPin: string | null,
    campaignId: string | null,
  ): Promise<OpenInboxCountRow[]> {
    const counted = sql`FILTER (WHERE ${campaignId}::bigint IS NULL OR campaign_id = ${campaignId}::bigint)`;
    return this.db
      .selectFrom('emails')
      .select([
        'assigned_to',
        sql<string>`count(*) ${counted}`.as('cnt'),
        sql<Date | null>`min(created_at) ${counted}`.as('oldest'),
        sql<string>`count(*)`.as('cnt_all'),
      ])
      .where('tenant_id', '=', tenant_id)
      .where('folder_id', '=', INBOX_FOLDER_ID)
      .where('status', '=', 'open')
      .where('detached_at', 'is', null)
      .$if(campaignPin !== null, (qb) => qb.where('campaign_id', '=', campaignPin))
      .groupBy('assigned_to')
      .execute();
  }

  /**
   * The number of people added since `from` on each day. A day is its position in `dayStarts` (1 is the
   * first), the moments at which the days begin, in order. Days with nobody are absent.
   */
  public countNewContactsByDay(
    tenant_id: string,
    from: Date,
    dayStarts: readonly Date[],
  ): Promise<{ day: number; count: number }[]> {
    const day = sql<number>`width_bucket(created_at, ${dayStarts.map((start) => start.toISOString())}::timestamptz[])`;
    return this.db
      .selectFrom('persons')
      .select([day.as('day'), sql<number>`count(id)`.as('count')])
      .where('tenant_id', '=', tenant_id)
      .where('created_at', '>=', from)
      .groupBy(sql`1`)
      .execute();
  }

  /** The most recently edited draft newsletter that can be sent: one of an archived campaign cannot. */
  public findLatestDraftNewsletter(
    tenant_id: string,
    campaignId: string | null,
  ): Promise<Pick<Selectable<Models['newsletters']>, 'id' | 'name' | 'total_recipients'> | undefined> {
    return this.db
      .selectFrom('newsletters')
      .select(['id', 'name', 'total_recipients'])
      .where('tenant_id', '=', tenant_id)
      .where('status', '=', 'draft')
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('campaigns')
              .select('campaigns.id')
              .where('campaigns.tenant_id', '=', tenant_id)
              .whereRef('campaigns.id', '=', 'newsletters.campaign_id')
              .where('campaigns.status', '=', 'archived'),
          ),
        ),
      )
      .$if(campaignId !== null, (qb) => qb.where('campaign_id', '=', campaignId))
      .orderBy('updated_at', 'desc')
      .limit(1)
      .executeTakeFirst();
  }

  /** The next three volunteer events that start at or after `from`. */
  public findUpcomingVolunteerEvents(
    tenant_id: string,
    from: Date,
  ): Promise<
    Pick<Selectable<Models['volunteer_events']>, 'id' | 'name' | 'start_time' | 'capacity' | 'location_address'>[]
  > {
    return this.db
      .selectFrom('volunteer_events')
      .select(['id', 'name', 'start_time', 'capacity', 'location_address'])
      .where('tenant_id', '=', tenant_id)
      .where('start_time', '>=', from)
      .orderBy('start_time', 'asc')
      .limit(3)
      .execute();
  }

  /**
   * Doors knocked and conversations in the last 7 days, undone results left out, and the number of
   * turfs with a knock in the last `inFieldHours` hours. That one counts undone results too: a turf
   * where somebody just undid a tap is being worked on, as the turf list says.
   */
  public countRecentKnocks(
    tenant_id: string,
    campaignPin: string | null,
    inFieldHours: number,
  ): Promise<{ doors: number; conversations: number; in_field: number } | undefined> {
    const stands = knockStands('turf_knocks');
    return this.db
      .selectFrom('turf_knocks')
      .innerJoin('turfs', (join) =>
        join.onRef('turfs.id', '=', 'turf_knocks.turf_id').on('turfs.tenant_id', '=', tenant_id),
      )
      .leftJoin(lastUndoPerDoor(tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .select([
        sql<number>`count(DISTINCT COALESCE(turf_knocks.household_id, turf_knocks.deleted_household_id)) FILTER (WHERE ${stands})`.as(
          'doors',
        ),
        sql<number>`count(DISTINCT COALESCE(turf_knocks.household_id, turf_knocks.deleted_household_id)) FILTER (WHERE turf_knocks.outcome = 'conversation' AND ${stands})`.as(
          'conversations',
        ),
        sql<number>`count(DISTINCT turf_knocks.turf_id) FILTER (WHERE turf_knocks.knocked_at >= now() - interval '1 hour' * ${inFieldHours})`.as(
          'in_field',
        ),
      ])
      .where('turf_knocks.tenant_id', '=', tenant_id)
      .where('turf_knocks.outcome', '<>', 'cleared')
      .where('turf_knocks.knocked_at', '>=', sql<Date>`now() - interval '7 days'`)
      .$if(campaignPin != null, (qb) => qb.where('turfs.campaign_id', '=', String(campaignPin)))
      .executeTakeFirst();
  }

  /** Doors on turfs that are not retired, and how many of them have a result nobody undid. */
  public countTurfDoorCoverage(
    tenant_id: string,
    campaignPin: string | null,
  ): Promise<{ total: number; knocked: number } | undefined> {
    return this.db
      .selectFrom('turf_households as th')
      .innerJoin('turfs as t', (join) => join.onRef('t.id', '=', 'th.turf_id').on('t.tenant_id', '=', tenant_id))
      .leftJoin(lastUndoPerDoor(tenant_id), (join) =>
        join.onRef('last_undo.turf_id', '=', 'th.turf_id').onRef('last_undo.household_id', '=', 'th.household_id'),
      )
      .select([
        sql<number>`count(*)`.as('total'),
        sql<number>`count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM turf_knocks k
          WHERE k.tenant_id = th.tenant_id
            AND k.turf_id = th.turf_id
            AND k.household_id = th.household_id
            AND ${knockStands('k')}
        ))`.as('knocked'),
      ])
      .where('th.tenant_id', '=', tenant_id)
      .where('t.status', '!=', 'retired')
      .$if(campaignPin != null, (qb) => qb.where('t.campaign_id', '=', String(campaignPin)))
      .executeTakeFirst();
  }

  /** Route stops marked delivered in the last 7 days. */
  public countSignsDeliveredByStop(tenant_id: string, campaignId: string | null): Promise<{ n: number } | undefined> {
    return this.db
      .selectFrom('delivery_route_stops as s')
      .innerJoin('delivery_requests as r', (join) =>
        join.onRef('r.id', '=', 's.request_id').on('r.tenant_id', '=', tenant_id),
      )
      .select([sql<number>`count(*)`.as('n')])
      .where('s.tenant_id', '=', tenant_id)
      .where('s.status', '=', 'delivered')
      .where('s.acted_at', '>=', sql<Date>`now() - interval '7 days'`)
      .$if(campaignId !== null, (qb) => qb.where('r.campaign_id', '=', campaignId))
      .executeTakeFirst();
  }

  /** Requests marked delivered in the last 7 days that have no delivered route stop. */
  public countSignsDeliveredDirectly(tenant_id: string, campaignId: string | null): Promise<{ n: number } | undefined> {
    return this.db
      .selectFrom('delivery_requests as r')
      .select([sql<number>`count(*)`.as('n')])
      .where('r.tenant_id', '=', tenant_id)
      .where('r.status', '=', 'delivered')
      .where('r.updated_at', '>=', sql<Date>`now() - interval '7 days'`)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('delivery_route_stops as s')
              .select('s.id')
              .where('s.tenant_id', '=', tenant_id)
              .whereRef('s.request_id', '=', 'r.id')
              .where('s.status', '=', 'delivered'),
          ),
        ),
      )
      .$if(campaignId !== null, (qb) => qb.where('r.campaign_id', '=', campaignId))
      .executeTakeFirst();
  }
}
