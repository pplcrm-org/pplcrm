import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/**
 * The shortest time any plan keeps newsletter events. A newsletter sent less than this long ago still
 * has all of its events; for an older one, some may have been folded into
 * `person_newsletter_engagements` and deleted by the daily `prune_newsletter_events` job.
 */
export const SHORTEST_EVENT_RETENTION_DAYS = 15;
const DAY_MS = 86_400_000;

interface LinkClicks {
  url: string;
  clicks: number;
}

/**
 * Recalculates a newsletter's totals after new webhook events were stored.
 *
 * People open old mail, so events also arrive after earlier ones were deleted. Unique opens and clicks
 * are therefore counted over the remaining events and the folded rows together. The folded rows do not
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
      sql<string>`COUNT(id) FILTER (WHERE event_type = 'unsubscribe')`.as('unsubscribes'),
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
      unsubscribe_count: total(stats.unsubscribes, newsletter.unsubscribe_count),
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
 * How many different addresses opened and clicked, over the remaining events and the folded rows. One
 * statement, so the daily job cannot move an address from one to the other between two reads.
 */
async function countUniqueEngagement(
  trx: Transaction<Models>,
  tenantId: string,
  newsletterId: string,
): Promise<{ opens: string; clicks: string }> {
  const res = await sql<{ opens: string; clicks: string }>`
    SELECT count(*) FILTER (WHERE opened) AS opens, count(*) FILTER (WHERE clicked) AS clicks
    FROM (
      SELECT address, bool_or(opened) AS opened, bool_or(clicked) AS clicked
      FROM (
        SELECT email AS address, event_type = 'open' AS opened, event_type = 'click' AS clicked
        FROM newsletter_events
        WHERE tenant_id = ${tenantId} AND newsletter_id = ${newsletterId} AND event_type IN ('open', 'click')
        UNION ALL
        SELECT email, open_count > 0, click_count > 0
        FROM person_newsletter_engagements
        WHERE tenant_id = ${tenantId} AND newsletter_id = ${newsletterId}
      ) seen
      GROUP BY address
    ) people
  `.execute(trx);
  return res.rows[0] ?? { opens: '0', clicks: '0' };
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
