/**
 * Retry timing for stored Stripe events (`webhook_events`).
 *
 * Stripe has already been answered with a 200 by the time an event is processed, so it will not
 * send the event again: these attempts are the only automatic ones. They have to outlast an outage
 * of several hours of something the handler needs (the database, Stripe's API), not only a blip.
 *
 * Both routes that store events write STRIPE_EVENT_MAX_ATTEMPTS to the row's `max_attempts`
 * explicitly. The column's database default is still 3; the worker obeys whatever the row says.
 */

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * Wait after attempt 1, 2, 3, … The first waits are short because the common case is two related
 * events arriving in the wrong order seconds apart. The sum is 10 hours 42 minutes 30 seconds.
 */
const RETRY_DELAYS_MS = [
  30 * SECOND_MS,
  2 * MINUTE_MS,
  10 * MINUTE_MS,
  30 * MINUTE_MS,
  1 * HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
] as const;

/** One first attempt plus one per delay above. */
export const STRIPE_EVENT_MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

const LONGEST_DELAY_MS = 6 * HOUR_MS;

/** How long to wait after the given attempt (counted from 1) before the next one. */
export function webhookRetryDelayMs(attempt: number): number {
  return RETRY_DELAYS_MS[Math.max(attempt, 1) - 1] ?? LONGEST_DELAY_MS;
}
