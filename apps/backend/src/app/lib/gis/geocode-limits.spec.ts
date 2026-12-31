import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../base.repo';
import { GeocodeLimitReachedError } from './geocode-errors';
import {
  geocodeDayStart,
  geocodeLimitEnds,
  nextGeocodeDayStart,
  nextGeocodeMonthStart,
  takeGeocodeRequest,
} from './geocode-limits';

/**
 * The daily limits on paid Google requests, against the real database. Each test uses its own day far
 * in the future, so the count shared by all workspaces is not shared with anything else that runs.
 */
const db = BaseRepository.dbInstance;
const DAY_MS = 24 * 60 * 60 * 1000;
const rand = (): string => String(Math.floor(Math.random() * 100000000) + 10000000);

describe('daily limits on address lookups', () => {
  let now: Date;
  let tenantA: string;
  let tenantB: string;

  beforeEach(async () => {
    now = new Date(Date.UTC(2090, 0, 1, 12) + Math.floor(Math.random() * 1_000_000) * DAY_MS);
    tenantA = rand();
    tenantB = rand();
    await db
      .insertInto('tenants')
      .values([tenantA, tenantB].map((id) => ({ id, name: 'Lookup limits', subscription_plan: 'grassroots' })))
      .execute();
  });

  afterEach(async () => {
    await db.deleteFrom('tenants').where('id', 'in', [tenantA, tenantB]).execute();
    await db
      .deleteFrom('rate_limits')
      .where('key', 'like', 'geocode:day:%')
      .where('window_start', '>=', geocodeDayStart(now))
      .where('window_start', '<=', nextGeocodeDayStart(now))
      .execute();
  });

  const counts = async (): Promise<Record<string, number>> => {
    const rows = await db
      .selectFrom('rate_limits')
      .select(['key', 'count'])
      .where('key', 'like', 'geocode:day:%')
      .where('window_start', '=', geocodeDayStart(now))
      .execute();
    return Object.fromEntries(rows.map((row) => [row.key, row.count]));
  };

  /** Runs every claim at once and returns how many were granted, and why the others were refused. */
  async function takeAtOnce(
    tenantIds: string[],
    limits: { workspace: number; allWorkspaces: number; workspaceMonth: number },
  ): Promise<{ granted: string[]; refused: unknown[] }> {
    const results = await Promise.allSettled(tenantIds.map((id) => takeGeocodeRequest(id, limits, now)));
    return {
      granted: tenantIds.filter((_, i) => results[i]?.status === 'fulfilled'),
      refused: results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : [])),
    };
  }

  it('grants exactly the workspace limit when many workers ask at once', async () => {
    const limits = { workspace: 30, allWorkspaces: 1000, workspaceMonth: 1000 };
    for (let i = 0; i < 20; i++) await takeGeocodeRequest(tenantA, limits, now);

    const { granted, refused } = await takeAtOnce(Array<string>(60).fill(tenantA), limits);

    expect(granted).toHaveLength(10);
    expect(refused).toHaveLength(50);
    expect(refused.every((e) => e instanceof GeocodeLimitReachedError && e.scope === 'workspace')).toBe(true);
    expect(await counts()).toEqual({ [`geocode:day:tenant:${tenantA}`]: 30, 'geocode:day:all': 30 });
  });

  it('grants exactly the limit for all workspaces, and counts nothing for a refused request', async () => {
    const limits = { workspace: 25, allWorkspaces: 40, workspaceMonth: 1000 };
    const askers = Array.from({ length: 80 }, (_, i) => (i % 2 === 0 ? tenantA : tenantB));

    const { granted, refused } = await takeAtOnce(askers, limits);

    expect(granted).toHaveLength(40);
    expect(refused.every((e) => e instanceof GeocodeLimitReachedError)).toBe(true);
    const grantedTo = (id: string): number => granted.filter((g) => g === id).length;
    expect(grantedTo(tenantA)).toBeLessThanOrEqual(25);
    expect(grantedTo(tenantB)).toBeLessThanOrEqual(25);
    expect(await counts()).toEqual({
      [`geocode:day:tenant:${tenantA}`]: grantedTo(tenantA),
      [`geocode:day:tenant:${tenantB}`]: grantedTo(tenantB),
      'geocode:day:all': 40,
    });
  });

  it('starts again from zero at midnight UTC', async () => {
    const limits = { workspace: 1, allWorkspaces: 10, workspaceMonth: 1000 };
    await takeGeocodeRequest(tenantA, limits, now);
    await expect(takeGeocodeRequest(tenantA, limits, now)).rejects.toMatchObject({
      scope: 'workspace',
      nextDay: nextGeocodeDayStart(now),
    });
    expect(await geocodeLimitEnds(db, tenantA, limits, now)).toEqual(nextGeocodeDayStart(now));
    expect(await geocodeLimitEnds(db, tenantB, limits, now)).toBeNull();

    const nextDay = nextGeocodeDayStart(now);
    expect(nextDay.toISOString()).toMatch(/T00:00:00\.000Z$/);
    expect(await geocodeLimitEnds(db, tenantA, limits, nextDay)).toBeNull();
    await takeGeocodeRequest(tenantA, limits, nextDay);
  });

  it('stops at the lookups included for the month, and starts again in the next one', async () => {
    const limits = { workspace: 1000, allWorkspaces: 1000, workspaceMonth: 12 };

    const { granted, refused } = await takeAtOnce(Array<string>(30).fill(tenantA), limits);

    expect(granted).toHaveLength(12);
    expect(refused.every((e) => e instanceof GeocodeLimitReachedError && e.scope === 'workspace_month')).toBe(true);
    const nextMonth = nextGeocodeMonthStart(now);
    expect(nextMonth.toISOString()).toMatch(/-01T00:00:00\.000Z$/);
    expect(await geocodeLimitEnds(db, tenantA, limits, now)).toEqual(nextMonth);
    expect(await geocodeLimitEnds(db, tenantB, limits, now)).toBeNull();
    // A refused request takes nothing from the day.
    expect((await counts())['geocode:day:all']).toBe(12);

    expect(await geocodeLimitEnds(db, tenantA, limits, nextMonth)).toBeNull();
    await takeGeocodeRequest(tenantA, limits, nextMonth);
    await db.deleteFrom('rate_limits').where('window_start', '=', nextMonth).execute();
  });

  it('counts nothing for the month when a daily limit refuses', async () => {
    const limits = { workspace: 2, allWorkspaces: 1000, workspaceMonth: 100 };
    await takeAtOnce(Array<string>(10).fill(tenantA), limits);
    const row = await db
      .selectFrom('tenants')
      .select('address_lookup_count')
      .where('id', '=', tenantA)
      .executeTakeFirstOrThrow();
    expect(row.address_lookup_count).toBe(2);
  });
});
