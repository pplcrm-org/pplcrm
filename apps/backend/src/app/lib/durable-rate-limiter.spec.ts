import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TooManyRequestsError } from '../errors/app-errors';
import { BaseRepository } from './base.repo';
import {
  checkDurableRateLimit,
  consumeRateLimit,
  peekRateLimit,
  resetRateLimit,
  takeSharedAttempt,
} from './durable-rate-limiter';

/**
 * The Postgres-backed limiter against the real database. Only `Date` is faked: the bucket start is
 * computed in the app from Date.now(), so pinning the clock to the middle of an hour keeps a test
 * from straddling a bucket boundary and lets a "later window" be reached without sleeping. The
 * clock stays within an hour of real time so the limiter's housekeeping sweep (rows older than 25h)
 * cannot touch rows another file wrote.
 */

const WINDOW_MS = 60 * 60 * 1000;
const KEY_PREFIX = `budget-spec-${Math.random().toString(36).slice(2)}`;
let keySeq = 0;
const newKey = (): string => `${KEY_PREFIX}:${keySeq++}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test-only access to the shared Kysely handle
const db = (BaseRepository as any)._db;

function midHour(offsetWindows = 0): Date {
  const start = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
  return new Date(start + WINDOW_MS / 2 + offsetWindows * WINDOW_MS);
}

describe('durable rate limiter', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(midHour());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db.deleteFrom('rate_limits').where('key', 'like', `${KEY_PREFIX}%`).execute();
  });

  it('allows calls up to the limit and refuses the next one', async () => {
    const key = newKey();
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await consumeRateLimit(key, 3, WINDOW_MS));
    expect(results.map((r) => r.count)).toEqual([1, 2, 3, 4]);
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results[3].retryAfterSec).toBeGreaterThan(0);
    expect(await peekRateLimit(key, WINDOW_MS)).toBe(4);
  });

  it('checkDurableRateLimit throws TooManyRequestsError once the limit is passed', async () => {
    const key = newKey();
    await checkDurableRateLimit(key, 1, WINDOW_MS);
    await expect(checkDurableRateLimit(key, 1, WINDOW_MS)).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it('takeSharedAttempt counts an attempt until it succeeds, and leaves other attempts counted', async () => {
    const key = newKey();
    await takeSharedAttempt(key, 2, WINDOW_MS); // fails: never taken off
    for (let i = 0; i < 5; i++) {
      const succeeded = await takeSharedAttempt(key, 2, WINDOW_MS);
      expect(await peekRateLimit(key, WINDOW_MS)).toBe(2);
      await succeeded();
    }
    expect(await peekRateLimit(key, WINDOW_MS)).toBe(1);
    await takeSharedAttempt(key, 2, WINDOW_MS);
    await expect(takeSharedAttempt(key, 2, WINDOW_MS)).rejects.toBeInstanceOf(TooManyRequestsError);
  });

  it('a success that ends after its window does not change the count of the next one', async () => {
    const key = newKey();
    const succeeded = await takeSharedAttempt(key, 3, WINDOW_MS);
    vi.setSystemTime(midHour(1));
    await consumeRateLimit(key, 3, WINDOW_MS);
    await succeeded();
    expect(await peekRateLimit(key, WINDOW_MS)).toBe(1);
  });

  it('counts 10 concurrent calls exactly, so a limit of 5 admits exactly 5', async () => {
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 10 }, () => consumeRateLimit(key, 5, WINDOW_MS)));
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(await peekRateLimit(key, WINDOW_MS)).toBe(10);
  });

  it('starts a fresh count in the next window and keeps keys independent', async () => {
    const key = newKey();
    const other = newKey();
    await consumeRateLimit(key, 1, WINDOW_MS);
    expect((await consumeRateLimit(key, 1, WINDOW_MS)).allowed).toBe(false);
    expect((await consumeRateLimit(other, 1, WINDOW_MS)).allowed).toBe(true);

    vi.setSystemTime(midHour(1));
    const next = await consumeRateLimit(key, 1, WINDOW_MS);
    expect(next).toMatchObject({ allowed: true, count: 1 });
  });

  it('resetRateLimit clears the current bucket', async () => {
    const key = newKey();
    await consumeRateLimit(key, 5, WINDOW_MS);
    await consumeRateLimit(key, 5, WINDOW_MS);
    await resetRateLimit(key, WINDOW_MS);
    expect(await peekRateLimit(key, WINDOW_MS)).toBe(0);
  });

  it('fails OPEN when the database call throws: the request is allowed and nothing is thrown', async () => {
    vi.spyOn(BaseRepository, 'dbInstance', 'get').mockImplementation((): never => {
      throw new Error('database unavailable');
    });
    const key = newKey();
    const result = await consumeRateLimit(key, 1, WINDOW_MS);
    expect(result).toMatchObject({ allowed: true, count: 0 });
    await expect(checkDurableRateLimit(key, 1, WINDOW_MS)).resolves.toBeUndefined();
    expect(await peekRateLimit(key, WINDOW_MS)).toBe(0);
  });
});
