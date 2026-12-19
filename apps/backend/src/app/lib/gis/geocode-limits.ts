import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { BaseRepository } from '../base.repo';
import type { GeocodeLimitScope } from './geocode-errors';
import { GeocodeLimitReachedError } from './geocode-errors';

/**
 * The daily limits on paid geocoding requests to Google: one per workspace and one for all
 * workspaces together.
 *
 * The counts are rows in `rate_limits`, one per key and day. They count requests about to be made,
 * so cached answers and queued jobs are not in them, and every retry is. A day runs from midnight to
 * midnight UTC for both counts.
 *
 * `consumeRateLimit` is not used because it counts refused hits too and allows the request when the
 * database fails. Here a failed count means no request.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const ALL_WORKSPACES_KEY = 'geocode:day:all';

function workspaceKey(tenantId: string): string {
  return `geocode:day:tenant:${tenantId}`;
}

export interface GeocodeDailyLimits {
  workspace: number;
  allWorkspaces: number;
}

export function geocodeDailyLimits(): GeocodeDailyLimits {
  return { workspace: env.geocodeDailyBudget, allWorkspaces: env.geocodeDailyBudgetAllWorkspaces };
}

/** Midnight UTC at the start of the day `now` is in. */
export function geocodeDayStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
}

/** Midnight UTC at the end of the day `now` is in, when both counts start again from zero. */
export function nextGeocodeDayStart(now: Date): Date {
  return new Date(geocodeDayStart(now).getTime() + DAY_MS);
}

/** Adds one to a day's count unless it is already at `limit`. One statement, so it cannot overshoot. */
async function addOne(trx: Transaction<Models>, key: string, day: Date, limit: number): Promise<boolean> {
  const row = await trx
    .insertInto('rate_limits')
    .values({ key, window_start: day, count: 1 })
    .onConflict((oc) =>
      oc
        .columns(['key', 'window_start'])
        .doUpdateSet({ count: sql<number>`rate_limits.count + 1` })
        .where('rate_limits.count', '<', limit),
    )
    .returning('count')
    .executeTakeFirst();
  return row != null;
}

/**
 * Take one request out of both daily limits, or throw {@link GeocodeLimitReachedError} and take
 * nothing. Call it immediately before each request to Google.
 *
 * Both counts change in one transaction of their own, committed before the request is made. Every
 * caller takes the workspace row first and the shared row second, so two callers cannot deadlock.
 */
export async function takeGeocodeRequest(
  tenantId: string,
  limits: GeocodeDailyLimits = geocodeDailyLimits(),
  now: Date = new Date(),
): Promise<void> {
  const day = geocodeDayStart(now);
  const refuse = (scope: GeocodeLimitScope): never => {
    throw new GeocodeLimitReachedError(scope, nextGeocodeDayStart(now));
  };
  await BaseRepository.dbInstance.transaction().execute(async (trx) => {
    if (!(await addOne(trx, workspaceKey(tenantId), day, limits.workspace))) refuse('workspace');
    // Throwing here also undoes the workspace's count.
    if (!(await addOne(trx, ALL_WORKSPACES_KEY, day, limits.allWorkspaces))) refuse('all_workspaces');
  });
}

/** Whether this workspace can make no more requests today. Takes nothing. */
export async function isGeocodeLimitReached(
  db: Kysely<Models> | Transaction<Models>,
  tenantId: string,
  limits: GeocodeDailyLimits = geocodeDailyLimits(),
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .selectFrom('rate_limits')
    .select(['key', 'count'])
    .where('key', 'in', [workspaceKey(tenantId), ALL_WORKSPACES_KEY])
    .where('window_start', '=', geocodeDayStart(now))
    .execute();
  return rows.some((row) =>
    row.key === ALL_WORKSPACES_KEY ? row.count >= limits.allWorkspaces : row.count >= limits.workspace,
  );
}
