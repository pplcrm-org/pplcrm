const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** When to try again, for a message: "in about 3 hours". Relative, so it needs no time zone. Rounded up. */
export function describeWait(waitMs: number): string {
  if (waitMs <= MINUTE_MS) return 'in about a minute';
  if (waitMs <= HOUR_MS) return `in about ${Math.ceil(waitMs / MINUTE_MS)} minutes`;
  if (waitMs <= DAY_MS) return `in about ${Math.ceil(waitMs / HOUR_MS)} hours`;
  return `in about ${Math.ceil(waitMs / DAY_MS)} days`;
}
