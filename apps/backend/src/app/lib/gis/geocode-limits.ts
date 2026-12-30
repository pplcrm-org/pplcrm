import type { Kysely, Transaction } from 'kysely';
import { sql } from 'kysely';

import { addressLookupsPerMonth, campaignAddonIsOn } from '@common';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { env } from '../../../env';
import { BaseRepository } from '../base.repo';
import type { GeocodeLimitScope } from './geocode-errors';
import { GeocodeLimitReachedError } from './geocode-errors';

/**
 * The limits on paid geocoding requests to Google: per day, one per workspace and one for all
 * workspaces together; and per calendar month (UTC), what its plan and the Campaign add-on include.
 *
 * The daily counts are rows in `rate_limits`, one per key and day; the monthly one is on the `tenants`
 * row, because the rows of `rate_limits` are deleted after two days. They count requests about to be made,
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

export interface GeocodeLimits extends GeocodeDailyLimits {
  /** One workspace's lookups in a calendar month. */
  workspaceMonth: number;
}

export function geocodeDailyLimits(): GeocodeDailyLimits {
  return {
    workspace: env.geocodeDailyBudget,
    allWorkspaces: env.geocodeDailyBudgetAllWorkspaces,
  };
}

/** All three limits for one workspace, with what it pays for now. */
export async function geocodeLimitsFor(
  db: Kysely<Models> | Transaction<Models>,
  tenantId: string,
): Promise<GeocodeLimits> {
  const tenant = await db
    .selectFrom('tenants')
    .select(['subscription_plan', 'demo_mode_at', 'campaign_addon_status'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  const workspaceMonth = addressLookupsPerMonth({
    plan: tenant?.subscription_plan,
    demoModeAt: tenant?.demo_mode_at,
    campaignAddon: campaignAddonIsOn(tenant?.campaign_addon_status),
  });
  return { ...geocodeDailyLimits(), workspaceMonth };
}

/** Midnight UTC at the start of the day `now` is in. */
export function geocodeDayStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
}

/** Midnight UTC at the end of the day `now` is in, when both counts start again from zero. */
export function nextGeocodeDayStart(now: Date): Date {
  return new Date(geocodeDayStart(now).getTime() + DAY_MS);
}

/** Midnight UTC at the start of the month `now` is in. */
function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Midnight UTC at the end of the month `now` is in, when the monthly count starts again from zero. */
export function nextGeocodeMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** The month as the `date` column stores it, which has no time zone. */
function monthKey(now: Date): string {
  return monthStart(now).toISOString().slice(0, 10);
}

/** Adds one to the workspace's count for the month unless it is already at `limit`. */
async function addOneThisMonth(trx: Transaction<Models>, tenantId: string, now: Date, limit: number): Promise<boolean> {
  const month = sql<Date>`${monthKey(now)}::date`;
  const result = await trx
    .updateTable('tenants')
    .set({
      address_lookup_count: sql<number>`CASE WHEN address_lookup_month = ${month} THEN address_lookup_count + 1 ELSE 1 END`,
      address_lookup_month: month,
    })
    .where('id', '=', tenantId)
    .where(sql<boolean>`(address_lookup_month IS DISTINCT FROM ${month} OR address_lookup_count < ${limit})`)
    .executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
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
 * Take one request out of all three limits, or throw {@link GeocodeLimitReachedError} and take
 * nothing. Call it immediately before each request to Google.
 *
 * The counts change in one transaction of their own, committed before the request is made. Every
 * caller takes the rows in the same order, so two callers cannot deadlock.
 */
export async function takeGeocodeRequest(
  tenantId: string,
  givenLimits?: GeocodeLimits,
  now: Date = new Date(),
): Promise<void> {
  const limits = givenLimits ?? (await geocodeLimitsFor(BaseRepository.dbInstance, tenantId));
  const day = geocodeDayStart(now);
  const refuse = (scope: GeocodeLimitScope): never => {
    throw new GeocodeLimitReachedError(
      scope,
      scope === 'workspace_month' ? nextGeocodeMonthStart(now) : nextGeocodeDayStart(now),
    );
  };
  await BaseRepository.dbInstance.transaction().execute(async (trx) => {
    if (!(await addOneThisMonth(trx, tenantId, now, limits.workspaceMonth))) refuse('workspace_month');
    if (!(await addOne(trx, workspaceKey(tenantId), day, limits.workspace))) refuse('workspace');
    // Throwing here also undoes the workspace's counts.
    if (!(await addOne(trx, ALL_WORKSPACES_KEY, day, limits.allWorkspaces))) refuse('all_workspaces');
  });
}

/** When this workspace's lookups go on, or null when it can make one now. Takes nothing. */
export async function geocodeLimitEnds(
  db: Kysely<Models> | Transaction<Models>,
  tenantId: string,
  givenLimits?: GeocodeLimits,
  now: Date = new Date(),
): Promise<Date | null> {
  const limits = givenLimits ?? (await geocodeLimitsFor(db, tenantId));
  const month = await db
    .selectFrom('tenants')
    .select('address_lookup_count')
    .where('id', '=', tenantId)
    .where(sql<boolean>`address_lookup_month = ${monthKey(now)}::date`)
    .executeTakeFirst();
  if (month && month.address_lookup_count >= limits.workspaceMonth) return nextGeocodeMonthStart(now);

  const rows = await db
    .selectFrom('rate_limits')
    .select(['key', 'count'])
    .where('key', 'in', [workspaceKey(tenantId), ALL_WORKSPACES_KEY])
    .where('window_start', '=', geocodeDayStart(now))
    .execute();
  const dayIsFull = rows.some((row) =>
    row.key === ALL_WORKSPACES_KEY ? row.count >= limits.allWorkspaces : row.count >= limits.workspace,
  );
  return dayIsFull ? nextGeocodeDayStart(now) : null;
}
