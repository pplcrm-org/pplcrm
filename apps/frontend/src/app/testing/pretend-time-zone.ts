import { vi } from 'vitest';

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

/**
 * Makes the local-time methods of `Date` answer as if the browser were in `timeZone`.
 *
 * Specs run in worker threads, where assigning `process.env.TZ` changes nothing (see
 * vite.config.ts), so the whole suite is in one real zone. This replaces what calendar-date code
 * uses: the local getters, `setDate`, `setMinutes` and `getTimezoneOffset` (Angular's date pipe uses both) and the
 * `toLocale…String` methods. It does NOT change `new Date(y, m, d)`, parsing of text without a zone,
 * `toString()`, or a bare `new Intl.DateTimeFormat()`.
 *
 * Call before `vi.useFakeTimers()`; undo with `vi.restoreAllMocks()`.
 */
export function pretendTimeZone(timeZone: string): void {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });

  /** The wall clock in `timeZone`, expressed as a Date whose UTC fields hold the local values. */
  const wallClock = (date: Date): Date => {
    const parts = formatter.formatToParts(date.getTime());
    const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
    return new Date(
      Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) +
        date.getUTCMilliseconds(),
    );
  };

  vi.spyOn(Date.prototype, 'getFullYear').mockImplementation(function (this: Date) {
    return wallClock(this).getUTCFullYear();
  });
  vi.spyOn(Date.prototype, 'getMonth').mockImplementation(function (this: Date) {
    return wallClock(this).getUTCMonth();
  });
  vi.spyOn(Date.prototype, 'getDate').mockImplementation(function (this: Date) {
    return wallClock(this).getUTCDate();
  });
  vi.spyOn(Date.prototype, 'getDay').mockImplementation(function (this: Date) {
    return wallClock(this).getUTCDay();
  });
  vi.spyOn(Date.prototype, 'getHours').mockImplementation(function (this: Date) {
    return wallClock(this).getUTCHours();
  });
  vi.spyOn(Date.prototype, 'getMinutes').mockImplementation(function (this: Date) {
    return wallClock(this).getUTCMinutes();
  });
  vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function (this: Date) {
    return Math.round((this.getTime() - wallClock(this).getTime()) / MS_PER_MINUTE);
  });

  /** Moves `date` by an amount of wall-clock time, as the local setters do across a clock change. */
  const shiftWallClock = (date: Date, ms: number): number => {
    const target = wallClock(date).getTime() + ms;
    const guess = new Date(target + (date.getTime() - wallClock(date).getTime()));
    return date.setTime(target + (guess.getTime() - wallClock(guess).getTime()));
  };
  vi.spyOn(Date.prototype, 'setDate').mockImplementation(function (this: Date, day: number) {
    return shiftWallClock(this, (day - wallClock(this).getUTCDate()) * MS_PER_DAY);
  });
  vi.spyOn(Date.prototype, 'setMinutes').mockImplementation(function (this: Date, minutes: number) {
    return shiftWallClock(this, (minutes - wallClock(this).getUTCMinutes()) * MS_PER_MINUTE);
  });

  for (const method of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'] as const) {
    const original = Date.prototype[method];
    vi.spyOn(Date.prototype, method).mockImplementation(function (
      this: Date,
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      return original.call(this, locales, { timeZone, ...options });
    });
  }
}
