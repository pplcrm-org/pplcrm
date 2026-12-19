import type { FieldReportRangeType } from '../../../../../../../libs/common/src';
import { localDateIn, localDateStartUtc } from '../../../lib/local-time';

/** A stretch of time: `from` is included, `to` is not. */
export interface TimeWindow {
  from: Date;
  to: Date;
}

/** "Last 7 days" is today and the six calendar days before it. */
const WEEK_DAYS_BEFORE_TODAY = 6;

/**
 * Today in the workspace's zone, from its first instant to the first instant of tomorrow. Not always
 * 24 hours long: on the two days a year the clocks change it is 23 or 25.
 */
export function todayWindow(now: Date, timeZone: string): TimeWindow {
  const { year, month, day } = localDateIn(now, timeZone);
  return {
    from: localDateStartUtc(year, month, day, timeZone),
    to: localDateStartUtc(year, month, day + 1, timeZone),
  };
}

/**
 * The window a field-report range covers. Every edge is the first instant of a calendar day in the
 * workspace's zone, so a knock on Tuesday evening counts as Tuesday wherever the server runs. Edges
 * are found by counting calendar days, never by adding 24 hours, because some days are longer.
 */
export function fieldReportWindow(input: FieldReportRangeType, now: Date, timeZone: string): TimeWindow {
  const { year, month, day } = localDateIn(now, timeZone);
  const dayStart = (dayOfMonth: number): Date => localDateStartUtc(year, month, dayOfMonth, timeZone);
  const tomorrow = dayStart(day + 1);
  switch (input.range) {
    case 'today':
      return { from: dayStart(day), to: tomorrow };
    case 'yesterday':
      return { from: dayStart(day - 1), to: dayStart(day) };
    case 'week':
      return { from: dayStart(day - WEEK_DAYS_BEFORE_TODAY), to: tomorrow };
    case 'month':
      return { from: dayStart(1), to: tomorrow };
    case 'campaign':
      return { from: new Date(0), to: tomorrow };
    case 'custom':
      // The caller's own instants, taken as given.
      return { from: input.from ? new Date(input.from) : new Date(0), to: input.to ? new Date(input.to) : tomorrow };
    default: {
      const _exhaustive: never = input.range;
      return _exhaustive;
    }
  }
}
