import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BaseRepository } from '../base.repo';
import { GeocodeLimitReachedError } from './geocode-errors';
import { geocodeDayStart, isGeocodeLimitReached, nextGeocodeDayStart, takeGeocodeRequest } from './geocode-limits';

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

  beforeEach(() => {
    now = new Date(Date.UTC(2090, 0, 1, 12) + Math.floor(Math.random() * 1_000_000) * DAY_MS);
    tenantA = rand();
    tenantB = rand();
  });

  afterEach(async () => {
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
    limits: { workspace: number; allWorkspaces: number },
  ): Promise<{ granted: string[]; refused: unknown[] }> {
    const results = await Promise.allSettled(tenantIds.map((id) => takeGeocodeRequest(id, limits, now)));
    return {
      granted: tenantIds.filter((_, i) => results[i]?.status === 'fulfilled'),
      refused: results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : [])),
    };
  }

  it('grants exactly the workspace limit when many workers ask at once', async () => {
    const limits = { workspace: 30, allWorkspaces: 1000 };
    for (let i = 0; i < 20; i++) await takeGeocodeRequest(tenantA, limits, now);

    const { granted, refused } = await takeAtOnce(Array<string>(60).fill(tenantA), limits);

    expect(granted).toHaveLength(10);
    expect(refused).toHaveLength(50);
    expect(refused.every((e) => e instanceof GeocodeLimitReachedError && e.scope === 'workspace')).toBe(true);
    expect(await counts()).toEqual({ [`geocode:day:tenant:${tenantA}`]: 30, 'geocode:day:all': 30 });
  });

  it('grants exactly the limit for all workspaces, and counts nothing for a refused request', async () => {
    const limits = { workspace: 25, allWorkspaces: 40 };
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
    const limits = { workspace: 1, allWorkspaces: 10 };
    await takeGeocodeRequest(tenantA, limits, now);
    await expect(takeGeocodeRequest(tenantA, limits, now)).rejects.toMatchObject({
      scope: 'workspace',
      nextDay: nextGeocodeDayStart(now),
    });
    expect(await isGeocodeLimitReached(db, tenantA, limits, now)).toBe(true);
    expect(await isGeocodeLimitReached(db, tenantB, limits, now)).toBe(false);

    const nextDay = nextGeocodeDayStart(now);
    expect(nextDay.toISOString()).toMatch(/T00:00:00\.000Z$/);
    expect(await isGeocodeLimitReached(db, tenantA, limits, nextDay)).toBe(false);
    await takeGeocodeRequest(tenantA, limits, nextDay);
  });
});
