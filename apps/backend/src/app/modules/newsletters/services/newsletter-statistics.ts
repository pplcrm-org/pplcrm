import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { OneAtATime } from '../../../lib/one-at-a-time';
import { logger } from '../../../logger';
import { EmailOptOutsRepo } from '../../../lib/email-opt-outs.repo';

/**
 * The shortest time any plan keeps newsletter events. A newsletter sent less than this long ago still
 * has all of its events; for an older one, some may have been folded into
 * `person_newsletter_engagements` and deleted by the daily `prune_newsletter_events` job.
 */
export const SHORTEST_EVENT_RETENTION_DAYS = 15;
const DAY_MS = 86_400_000;

interface UniqueCounts {
  opens: string;
  clicks: string;
  unsubscribes: string;
}

interface LinkClicks {
  url: string;
  clicks: number;
}

const optOuts = new EmailOptOutsRepo();
/** After a large newsletter many people unsubscribe at the same time; they share one recount. */
const recounts = new OneAtATime<void>();

/**
 * Count an unsubscribe with pplCRM's own link in the report of the newsletter that carried it, once for
 * each person. Somebody who had unsubscribed earlier, from another email, is not counted again here.
 *
 * Called after the unsubscribe is stored. A failure is only logged: it must never reach the person who
 * unsubscribes. The totals are then corrected by the next recount.
 */
export async function countNewsletterUnsubscribe(input: {
  tenantId: string;
  newsletterId: string;
  personId: string;
  email: string;
}): Promise<void> {
  const { tenantId, newsletterId, personId } = input;
  const email = input.email.trim().toLowerCase();
  const db = optOuts.db;
  try {
    if (!(await optOuts.cameFromNewsletter({ tenant_id: tenantId, email, newsletter_id: newsletterId }))) return;
    const now = new Date();
    const added = await db
      .insertInto('newsletter_events')
      .values({
        tenant_id: tenantId,
        newsletter_id: newsletterId,
        email,
        event_type: 'unsubscribe',
        // The same for every use of the link, so that a second one adds nothing.
        sg_event_id: `pplcrm-unsubscribe-${newsletterId}-${personId}`,
        sg_message_id: null,
        url: null,
        ip: null,
        user_agent: null,
        timestamp: now,
        created_at: now,
      })
      .onConflict((oc) => oc.column('sg_event_id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!added) return;
    await recounts.run(`${tenantId}:${newsletterId}`, () =>
      db.transaction().execute((trx) => recomputeNewsletterStatistics(trx, tenantId, newsletterId)),
    );
  } catch (err) {
    logger.error({ err, tenantId, newsletterId }, 'Could not count an unsubscribe in the newsletter report');
  }
}

/**
 * Recalculates a newsletter's totals after new webhook events were stored.
 *
 * People open old mail, so events also arrive after earlier ones were deleted. Unique opens, clicks and
 * unsubscribes are therefore counted over the remaining events and the folded rows together. The folded rows do not
 * hold deliveries, dropped mail or link addresses, so for a newsletter old enough to have lost events
 * a stored total is never lowered. For a newer one it must be: the send job first stores the number of
 * messages SendGrid accepted as `delivered_count`, and the events then correct it.
 *
 * The newsletter row is locked before anything is counted. Otherwise, of two deliveries processed at
 * the same time, the one that counted first can write last and store totals without the other's events.
 * The lock is the one its UPDATE takes anyway; a stronger one would also block the storing of events,
 * which refer to the row.
 */
export async function recomputeNewsletterStatistics(
  trx: Transaction<Models>,
  tenantId: string,
  newsletterId: string,
): Promise<void> {
  const newsletter = await trx
    .selectFrom('newsletters')
    .select([
      'total_recipients',
      'delivered_count',
      'bounce_count',
      'unique_opens',
      'unique_clicks',
      'unsubscribe_count',
      'spam_complaint_count',
      'last_engagement_at',
      'top_links',
      'send_date',
      'created_at',
    ])
    .where('id', '=', newsletterId)
    .where('tenant_id', '=', tenantId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!newsletter) return;

  const stats = await trx
    .selectFrom('newsletter_events')
    .select([
      sql<string>`COUNT(id) FILTER (WHERE event_type = 'delivered')`.as('delivered'),
      sql<string>`COUNT(id) FILTER (WHERE event_type IN ('bounce', 'dropped'))`.as('bounced'),
      sql<string>`COUNT(id) FILTER (WHERE event_type = 'spamreport')`.as('spamreports'),
      sql<Date | null>`MAX(timestamp) FILTER (WHERE event_type IN ('open', 'click'))`.as('last_engagement'),
    ])
    .where('newsletter_id', '=', newsletterId)
    .where('tenant_id', '=', tenantId)
    .executeTakeFirstOrThrow();
  const unique = await countUniqueEngagement(trx, tenantId, newsletterId);
  const clickedLinks = await trx
    .selectFrom('newsletter_events')
    .select(['url'])
    .select(({ fn }) => fn.count<string>('id').as('clicks'))
    .where('newsletter_id', '=', newsletterId)
    .where('tenant_id', '=', tenantId)
    .where('event_type', '=', 'click')
    .where('url', 'is not', null)
    .groupBy('url')
    .execute();

  const sentAt = new Date(newsletter.send_date ?? newsletter.created_at).getTime();
  const mayHaveLostEvents = sentAt < Date.now() - SHORTEST_EVENT_RETENTION_DAYS * DAY_MS;
  const total = (counted: string | number, stored: number): number =>
    mayHaveLostEvents ? Math.max(Number(counted), Number(stored)) : Number(counted);

  const recipients = Number(newsletter.total_recipients);
  const rate = (count: number): number => (recipients > 0 ? (count / recipients) * 100 : 0);
  const uniqueOpens = total(unique.opens, newsletter.unique_opens);
  const uniqueClicks = total(unique.clicks, newsletter.unique_clicks);

  const links = new Map<string, number>();
  for (const { url, clicks } of mayHaveLostEvents ? storedLinks(newsletter.top_links) : []) links.set(url, clicks);
  for (const { url, clicks } of clickedLinks) {
    if (url !== null) links.set(url, Math.max(Number(clicks), links.get(url) ?? 0));
  }
  const topLinks: LinkClicks[] = [...links]
    .map(([url, clicks]) => ({ url, clicks }))
    .sort((a, b) => b.clicks - a.clicks || a.url.localeCompare(b.url));

  await trx
    .updateTable('newsletters')
    .set({
      delivered_count: total(stats.delivered, newsletter.delivered_count),
      bounce_count: total(stats.bounced, newsletter.bounce_count),
      unique_opens: uniqueOpens,
      unique_clicks: uniqueClicks,
      unsubscribe_count: total(unique.unsubscribes, newsletter.unsubscribe_count),
      spam_complaint_count: total(stats.spamreports, newsletter.spam_complaint_count),
      last_engagement_at: stats.last_engagement ?? (mayHaveLostEvents ? newsletter.last_engagement_at : null),
      open_rate: rate(uniqueOpens),
      click_rate: rate(uniqueClicks),
      top_links: JSON.stringify(topLinks),
      updated_at: new Date(),
    })
    .where('id', '=', newsletterId)
    .where('tenant_id', '=', tenantId)
    .execute();
}

/**
 * How many different addresses opened, clicked and unsubscribed, over the remaining events and the folded rows. One
 * statement, so the daily job cannot move an address from one to the other between two reads.
 */
async function countUniqueEngagement(
  trx: Transaction<Models>,
  tenantId: string,
  newsletterId: string,
): Promise<UniqueCounts> {
  const res = await sql<UniqueCounts>`
    SELECT
      count(*) FILTER (WHERE opened) AS opens,
      count(*) FILTER (WHERE clicked) AS clicks,
      count(*) FILTER (WHERE unsubscribed) AS unsubscribes
    FROM (
      SELECT address, bool_or(opened) AS opened, bool_or(clicked) AS clicked, bool_or(unsubscribed) AS unsubscribed
      FROM (
        SELECT email AS address, event_type = 'open' AS opened, event_type = 'click' AS clicked,
          event_type IN ('unsubscribe', 'group_unsubscribe') AS unsubscribed
        FROM newsletter_events
        WHERE tenant_id = ${tenantId} AND newsletter_id = ${newsletterId}
          AND event_type IN ('open', 'click', 'unsubscribe', 'group_unsubscribe')
        UNION ALL
        SELECT email, open_count > 0, click_count > 0, has_unsubscribed
        FROM person_newsletter_engagements
        WHERE tenant_id = ${tenantId} AND newsletter_id = ${newsletterId}
      ) seen
      GROUP BY address
    ) people
  `.execute(trx);
  return res.rows[0] ?? { opens: '0', clicks: '0', unsubscribes: '0' };
}

function storedLinks(value: unknown): LinkClicks[] {
  return Array.isArray(value) ? value.filter(isLinkClicks) : [];
}

function isLinkClicks(value: unknown): value is LinkClicks {
  return (
    typeof value === 'object' &&
    value !== null &&
    'url' in value &&
    typeof value.url === 'string' &&
    'clicks' in value &&
    typeof value.clicks === 'number'
  );
}
