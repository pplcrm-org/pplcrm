import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TooManyRequestsError } from '../errors/app-errors';
import { assertWithinRateLimit, checkRateLimit, isRateLimited } from './rate-limiter';

const WINDOW_MS = 15 * 60 * 1000;

describe('rate-limiter', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2025-03-01T12:00:00Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('checkRateLimit counts refused attempts, so a caller that keeps trying stays refused', () => {
    const key = 'spec:check-counts-refused';
    checkRateLimit(key, 1, WINDOW_MS);
    vi.advanceTimersByTime(WINDOW_MS - 1000);
    expect(() => checkRateLimit(key, 1, WINDOW_MS)).toThrow(TooManyRequestsError);
    vi.advanceTimersByTime(2000);
    expect(() => checkRateLimit(key, 1, WINDOW_MS)).toThrow(TooManyRequestsError);
  });

  it('stays refused under a long burst, and allows again one window after it ends', () => {
    const key = 'spec:burst';
    for (let i = 0; i < 1000; i++) isRateLimited(key, 5, WINDOW_MS);
    vi.advanceTimersByTime(WINDOW_MS - 1);
    expect(isRateLimited(key, 5, WINDOW_MS)).toBe(true);
    vi.advanceTimersByTime(WINDOW_MS + 1);
    expect(isRateLimited(key, 5, WINDOW_MS)).toBe(false);
  });

  it('assertWithinRateLimit records nothing and says when the next attempt is allowed', () => {
    const key = 'spec:assert-records-nothing';
    expect(() => assertWithinRateLimit(key, 2, WINDOW_MS)).not.toThrow();
    checkRateLimit(key, 2, WINDOW_MS);
    vi.advanceTimersByTime(60_000);
    checkRateLimit(key, 2, WINDOW_MS);
    vi.advanceTimersByTime(60_000);

    for (let i = 0; i < 10; i++) {
      expect(() => assertWithinRateLimit(key, 2, WINDOW_MS)).toThrow('Retry in 780 seconds.');
    }
    vi.advanceTimersByTime(780_000);
    expect(() => assertWithinRateLimit(key, 2, WINDOW_MS)).not.toThrow();
  });
});
