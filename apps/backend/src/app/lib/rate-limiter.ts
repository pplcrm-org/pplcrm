import { TooManyRequestsError } from '../errors/app-errors';

// SECURITY-REVIEW 4.1 — counters live in this process only. They reset on a restart, and with more than
// one API process each has its own, so every limit here is multiplied by their number. Use it to smooth
// out bursts. Sign-in, code checks and similar use checkSharedRateLimit (durable-rate-limiter.ts), and
// limits on paid work use checkDurableRateLimit.
const store = new Map<string, number[]>();

// Periodically evict keys whose newest hit is older than any window we use, so
// the map doesn't grow unbounded with distinct IP/action keys over time.
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_RETENTION_MS = 60 * 60 * 1000; // longest rate-limit window in use
let lastSweep = Date.now();

function sweep(now: number): void {
  if (now - lastSweep < SWEEP_INTERVAL_MS) return;
  lastSweep = now;
  for (const [key, hits] of store) {
    const newest = hits[hits.length - 1] ?? 0;
    if (now - newest > MAX_RETENTION_MS) {
      store.delete(key);
    }
  }
}

/**
 * Add a hit and return the hits still in the window. Only the newest `limit + 1` are kept: that is
 * enough to know the caller is over the limit, and a caller that keeps sending cannot grow the list.
 */
function recordHit(key: string, limit: number, windowMs: number, now: number): number[] {
  const hits = (store.get(key) ?? []).filter((t) => now - t < windowMs);
  hits.push(now);
  const kept = hits.slice(-(limit + 1));
  store.set(key, kept);
  return kept;
}

/**
 * Record a hit and report whether the caller is now over the limit, without throwing.
 *
 * This is the same counter `checkRateLimit` uses — including the sweep above — and exists for the
 * public companion/canvass/deliveries routes, which reply with their own uniform 429 body rather
 * than letting an error propagate. Those routes previously each kept their own `Map` with no
 * eviction at all, so distinct client IPs accumulated for the life of the process.
 */
export function isRateLimited(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  sweep(now);
  const hits = recordHit(key, limit, windowMs, now);
  return hits.length > limit;
}

export function checkRateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  sweep(now);
  const hits = recordHit(key, limit, windowMs, now);
  if (hits.length > limit) throw tooManyRequests(hits[0] ?? now, windowMs, now);
}

/**
 * Throw when `key` has no attempts left in the window, without recording anything.
 *
 * `checkRateLimit` also counts the attempts it refuses, so a caller that keeps retrying stays
 * refused. That is wanted for sign-in and codes. Where a refused caller retries by itself (token
 * renewal), call this first and record only what it lets through, so the limit always ends.
 */
export function assertWithinRateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const hits = (store.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) throw tooManyRequests(hits[hits.length - limit] ?? now, windowMs, now);
}

/**
 * Like {@link isRateLimited}, but a refused request is not recorded. For a limit that many people share:
 * phones that keep asking by themselves would otherwise keep every one of them refused.
 */
export function isRateLimitedCountingAccepted(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const hits = (store.get(key) ?? []).filter((t) => now - t < windowMs);
  return hits.length >= limit || isRateLimited(key, limit, windowMs);
}

/** Take the newest hit off the count again. For {@link takeSharedAttempt} in durable-rate-limiter.ts. */
export function forgetNewestHit(key: string): void {
  store.get(key)?.pop();
}

function tooManyRequests(oldestHit: number, windowMs: number, now: number): TooManyRequestsError {
  const retryAfterSec = Math.ceil((oldestHit + windowMs - now) / 1000);
  return new TooManyRequestsError(`Too many requests. Retry in ${retryAfterSec} seconds.`, { retryAfterSec });
}
