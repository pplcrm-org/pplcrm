import type { Selectable } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

type NewsletterEventRow = Selectable<Models['newsletter_events']>;
type EngagementRollupRow = Selectable<Models['person_newsletter_engagements']>;

/** One address's engagement with one newsletter, aggregated from the raw `newsletter_events` rows. */
export interface NewsletterEventsByEmail {
  email: NewsletterEventRow['email'];
  opens: string;
  clicks: string;
  links: string;
  hard_bounced: boolean;
  soft_bounced: boolean;
  dropped: boolean;
  bounce_reason: string | null;
  bounced_at: Date | null;
  unsubscribed: boolean;
  spam_reported: boolean;
  spam_reported_at: Date | null;
}

/**
 * Engagement with a sent newsletter: the raw `newsletter_events` rows and the
 * `person_newsletter_engagements` rollup the prune job aggregates them into.
 */
export class NewsletterEventsRepo extends BaseRepository<'newsletter_events'> {
  constructor() {
    super('newsletter_events');
  }

  /** Per-address totals for one newsletter, from the raw events. */
  public aggregateEventsByEmail(input: {
    tenant_id: string;
    newsletter_id: string;
  }): Promise<NewsletterEventsByEmail[]> {
    return this.db
      .selectFrom('newsletter_events')
      .select([
        'email',
        sql<string>`COUNT(*) FILTER (WHERE event_type = 'open')`.as('opens'),
        sql<string>`COUNT(*) FILTER (WHERE event_type = 'click')`.as('clicks'),
        sql<string>`COUNT(DISTINCT url) FILTER (WHERE event_type = 'click' AND url IS NOT NULL)`.as('links'),
        sql<boolean>`BOOL_OR(event_type = 'bounce' AND COALESCE(bounce_type, '') <> 'blocked')`.as('hard_bounced'),
        sql<boolean>`BOOL_OR(event_type = 'bounce' AND bounce_type = 'blocked')`.as('soft_bounced'),
        sql<boolean>`BOOL_OR(event_type = 'dropped')`.as('dropped'),
        sql<string | null>`MAX(reason) FILTER (WHERE event_type IN ('bounce', 'dropped'))`.as('bounce_reason'),
        sql<Date | null>`MAX(timestamp) FILTER (WHERE event_type IN ('bounce', 'dropped'))`.as('bounced_at'),
        sql<boolean>`BOOL_OR(event_type IN ('unsubscribe', 'group_unsubscribe'))`.as('unsubscribed'),
        sql<boolean>`BOOL_OR(event_type = 'spamreport')`.as('spam_reported'),
        sql<Date | null>`MAX(timestamp) FILTER (WHERE event_type = 'spamreport')`.as('spam_reported_at'),
      ])
      .where('newsletter_id', '=', input.newsletter_id)
      .where('tenant_id', '=', input.tenant_id)
      .groupBy('email')
      .execute();
  }

  /** The rolled-up engagement rows for one newsletter. */
  public findEngagementRollup(input: {
    tenant_id: string;
    newsletter_id: string;
  }): Promise<
    Pick<
      EngagementRollupRow,
      'email' | 'open_count' | 'click_count' | 'hard_bounced' | 'soft_bounced' | 'has_unsubscribed' | 'bounced_at'
    >[]
  > {
    return this.db
      .selectFrom('person_newsletter_engagements')
      .select(['email', 'open_count', 'click_count', 'hard_bounced', 'soft_bounced', 'has_unsubscribed', 'bounced_at'])
      .where('newsletter_id', '=', input.newsletter_id)
      .where('tenant_id', '=', input.tenant_id)
      .execute();
  }

  /**
   * Opens and clicks of one newsletter per hour, oldest hour first, from the raw events. `time_bucket`
   * is the start of the hour in UTC as ISO text, so it does not depend on the session's time zone.
   */
  public findHourlyOpenClickTimeline(input: {
    tenant_id: string;
    newsletter_id: string;
  }): Promise<{ time_bucket: string; opens: string; clicks: string }[]> {
    return this.db
      .selectFrom('newsletter_events')
      .select([
        sql<string>`to_char(timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"')`.as('time_bucket'),
        sql<string>`COUNT(id) FILTER (WHERE event_type = 'open')`.as('opens'),
        sql<string>`COUNT(id) FILTER (WHERE event_type = 'click')`.as('clicks'),
      ])
      .where('newsletter_id', '=', input.newsletter_id)
      .where('tenant_id', '=', input.tenant_id)
      .where('event_type', 'in', ['open', 'click'])
      .groupBy('time_bucket')
      .orderBy('time_bucket', 'asc')
      .execute();
  }

  /** Clicks and distinct clicking addresses per link of one newsletter, from the raw events. */
  public countClicksPerLink(input: {
    tenant_id: string;
    newsletter_id: string;
  }): Promise<(Pick<NewsletterEventRow, 'url'> & { clicks: string; people: string })[]> {
    return this.db
      .selectFrom('newsletter_events')
      .select(['url', sql<string>`COUNT(*)`.as('clicks'), sql<string>`COUNT(DISTINCT email)`.as('people')])
      .where('newsletter_id', '=', input.newsletter_id)
      .where('tenant_id', '=', input.tenant_id)
      .where('event_type', '=', 'click')
      .where('url', 'is not', null)
      .groupBy('url')
      .execute();
  }

  /** The distinct addresses that clicked one newsletter, from the raw events. */
  public findClickerEmails(input: {
    tenant_id: string;
    newsletter_id: string;
    /** Only those who clicked this link. */
    url?: string;
  }): Promise<Pick<NewsletterEventRow, 'email'>[]> {
    return this.db
      .selectFrom('newsletter_events')
      .select('email')
      .distinct()
      .where('newsletter_id', '=', input.newsletter_id)
      .where('tenant_id', '=', input.tenant_id)
      .where('event_type', '=', 'click')
      .$if(input.url != null, (qb) => qb.where('url', '=', String(input.url)))
      .execute();
  }

  /** The addresses the rollup records at least one click for on one newsletter. */
  public findRolledUpClickerEmails(input: {
    tenant_id: string;
    newsletter_id: string;
  }): Promise<Pick<EngagementRollupRow, 'email'>[]> {
    return this.db
      .selectFrom('person_newsletter_engagements')
      .select('email')
      .where('newsletter_id', '=', input.newsletter_id)
      .where('tenant_id', '=', input.tenant_id)
      .where('click_count', '>', 0)
      .execute();
  }
}
