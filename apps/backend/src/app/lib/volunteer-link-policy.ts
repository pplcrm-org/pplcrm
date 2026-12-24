import type { Kysely, Transaction } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';
import { localDateStartUtc, loadTenantTimeZone, type LocalDate } from './local-time';

/** Hard ceiling on a turf link's life, whatever the campaign says. */
export const MAX_ASSIGNMENT_TTL_DAYS = 30;

/**
 * The calendar date in a Postgres `date` column. The driver returns midnight on the server's own
 * clock as a Date, although the generated type says string, so both are read.
 */
function calendarDate(value: unknown): LocalDate | null {
  if (value instanceof Date) {
    return { year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate() };
  }
  const [year, month, day] = String(value).slice(0, 10).split('-').map(Number);
  return year && month && day ? { year, month, day } : null;
}

/** The first moment after the campaign's last day in the workspace's time zone, or null without a readable date. */
function endOfLastDay(enddate: unknown, timeZone: string): Date | null {
  const last = enddate ? calendarDate(enddate) : null;
  return last ? localDateStartUtc(last.year, last.month, last.day + 1, timeZone) : null;
}

/**
 * The campaigns of this workspace whose last day is over. A volunteer cannot put themselves on a
 * turf in one, by claiming it or through a join code. Staff still can: `turfAssignmentExpiry` gives
 * the link they make its own 30 days.
 */
export async function endedCampaignIds(
  db: Kysely<Models> | Transaction<Models>,
  tenantId: string,
): Promise<Set<string>> {
  const campaigns = await db
    .selectFrom('campaigns')
    .select(['id', 'enddate'])
    .where('tenant_id', '=', tenantId)
    .where('enddate', 'is not', null)
    .execute();
  if (campaigns.length === 0) return new Set();
  const timeZone = await loadTenantTimeZone(db, tenantId);
  const now = new Date();
  return new Set(
    campaigns
      .filter((c) => {
        const end = endOfLastDay(c.enddate, timeZone);
        return end !== null && end <= now;
      })
      .map((c) => String(c.id)),
  );
}

/**
 * When a canvassing turf link stops working.
 *
 * The end of the campaign's last day in the workspace's time zone wins when it is sooner (spec §2:
 * "end of the canvass window"), otherwise the ceiling applies. A link staff make after the campaign
 * ended gets the ceiling too; volunteers cannot make one then (`endedCampaignIds`).
 *
 * SECURITY (M5): this used to return null — "never expires" — whenever the campaign had
 * no end date, which is the common case for an ongoing office context. A bearer token
 * that never expires is a permanent credential sitting in someone's SMS history.
 *
 * Lives here rather than on CanvassingController because three callers need it now:
 * assigning a turf, a volunteer self-claiming one, and the companion-access layer
 * placing a QR joiner on the turf their code named. The last of those cannot import
 * the canvassing controller — it already imports this module's controller back.
 */
export async function turfAssignmentExpiry(
  db: Kysely<Models> | Transaction<Models>,
  tenantId: string,
  campaignId: string,
): Promise<Date> {
  const ceiling = new Date(Date.now() + MAX_ASSIGNMENT_TTL_DAYS * 24 * 60 * 60 * 1000);
  if (!campaignId) return ceiling;
  const campaign = await db
    .selectFrom('campaigns')
    .select(['enddate'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', campaignId)
    .executeTakeFirst();
  if (!campaign?.enddate) return ceiling;
  const end = endOfLastDay(campaign.enddate, await loadTenantTimeZone(db, tenantId));
  if (!end || end <= new Date()) return ceiling;
  return end < ceiling ? end : ceiling;
}
