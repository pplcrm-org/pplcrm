import { localDateStartUtc } from '../../lib/local-time';
import { torontoDateString } from '../../lib/pdf/pdf-common';

/**
 * The time zone every donation date is read in: the gift date and year printed on a receipt, the
 * tax year a gift is queried under, and the day a contribution-limit period starts and ends.
 *
 * It has to be the zone `torontoDateString` (lib/pdf/pdf-common.ts) formats in, because that is
 * what prints the date on the receipt. If the queries used any other zone — the server runs in UTC
 * — a gift made on the evening of 31 December would print a 31 December date and be queried as next
 * year's. donation-time.spec.ts fails if the two ever stop agreeing.
 */
export const DONATION_TIME_ZONE = 'America/Toronto';

const JANUARY = 1;
const FIRST_OF_MONTH = 1;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A span of time that includes `start` and stops just before `endExclusive`. */
export interface InstantRange {
  start: Date;
  endExclusive: Date;
}

/** The calendar year an instant falls in, in Toronto. Also "the current year" when given now. */
export function torontoYear(date: Date): number {
  return Number(torontoDateString(date).slice(0, 4));
}

/**
 * Calendar year `year` in Toronto: from 00:00 on 1 January up to, but not including, 00:00 on
 * 1 January of the next year. Query with `>= start` and `< endExclusive`.
 */
export function torontoYearRange(year: number): InstantRange {
  return {
    start: localDateStartUtc(year, JANUARY, FIRST_OF_MONTH, DONATION_TIME_ZONE),
    endExclusive: localDateStartUtc(year + 1, JANUARY, FIRST_OF_MONTH, DONATION_TIME_ZONE),
  };
}

/**
 * The Toronto days `firstDay` to `lastDay` inclusive, both "YYYY-MM-DD": from 00:00 on `firstDay`
 * up to, but not including, 00:00 on the day after `lastDay`. A null `lastDay` means the range
 * never ends. Query with `>= start` and, when there is one, `< endExclusive`.
 */
export function torontoDateRange(firstDay: string, lastDay: string | null): { start: Date; endExclusive: Date | null } {
  return {
    start: torontoDayStart(firstDay, 0),
    endExclusive: lastDay === null ? null : torontoDayStart(lastDay, 1),
  };
}

/** 00:00 in Toronto on the calendar date "YYYY-MM-DD", moved forward by `daysLater` whole days. */
function torontoDayStart(calendarDate: string, daysLater: number): Date {
  const match = CALENDAR_DATE.exec(calendarDate);
  if (!match) {
    throw new RangeError(`Expected a calendar date as YYYY-MM-DD, got "${calendarDate}".`);
  }
  const [, year, month, day] = match;
  return localDateStartUtc(Number(year), Number(month), Number(day) + daysLater, DONATION_TIME_ZONE);
}
