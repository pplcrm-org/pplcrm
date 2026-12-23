import { localDateStartUtc } from '../../lib/local-time';
import { dateColumnString, torontoDateString } from '../../lib/pdf/pdf-common';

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
export const MONTHS_PER_YEAR = 12;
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

/** The first instant of the Toronto month that is `monthsLater` months after the one `date` is in. */
export function torontoMonthStart(date: Date, monthsLater: number): Date {
  const { year, month } = calendarParts(torontoDateString(date));
  return localDateStartUtc(year, month + monthsLater, FIRST_OF_MONTH, DONATION_TIME_ZONE);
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

/**
 * How many monthly payments fall from today to `lastDay` ("YYYY-MM-DD") inclusive in Toronto, when the
 * first is taken today and the others on the same day of each later month (on the month's last day
 * when it is shorter, as Stripe does). 0 when `lastDay` is over.
 */
export function monthlyPaymentsThrough(lastDay: string, now: Date): number {
  const today = calendarParts(torontoDateString(now));
  const last = calendarParts(lastDay);
  const daysInLastMonth = new Date(Date.UTC(last.year, last.month, 0)).getUTCDate();
  const monthsApart = (last.year - today.year) * MONTHS_PER_YEAR + (last.month - today.month);
  const paymentDayInLastMonth = Math.min(today.day, daysInLastMonth);
  return Math.max(0, last.day >= paymentDayInLastMonth ? monthsApart + 1 : monthsApart);
}

/** What a monthly gift stores about its payments. */
export interface MonthlyPaymentDays {
  /** The calendar day Stripe takes the next payment, a `date` column. Null when it was never reported. */
  nextBillingDate: Date | null;
  /** When the last recorded payment was taken. */
  lastPaidAt: Date | null;
}

/**
 * When the next payment of a monthly gift is taken; `now` when that is unknown or already past.
 *
 * A payment is recorded before the day of the next one is stored, and that day can be missing. So a
 * stored day that is not after the last payment is that payment's own, and the next is a month later.
 */
export function nextMonthlyPayment(gift: MonthlyPaymentDays, now: Date): Date {
  const paidDay = gift.lastPaidAt && torontoDateString(gift.lastPaidAt);
  const storedDay = gift.nextBillingDate && dateColumnString(gift.nextBillingDate);
  let next = storedDay ? torontoDayStart(storedDay, 0) : now;
  if (paidDay && (!storedDay || storedDay <= paidDay)) {
    const paid = calendarParts(paidDay);
    const daysInNextMonth = new Date(Date.UTC(paid.year, paid.month + 1, 0)).getUTCDate();
    next = localDateStartUtc(paid.year, paid.month + 1, Math.min(paid.day, daysInNextMonth), DONATION_TIME_ZONE);
  }
  return next > now ? next : now;
}

function calendarParts(calendarDate: string): { year: number; month: number; day: number } {
  const match = CALENDAR_DATE.exec(calendarDate);
  if (!match) {
    throw new RangeError(`Expected a calendar date as YYYY-MM-DD, got "${calendarDate}".`);
  }
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** 00:00 in Toronto on the calendar date "YYYY-MM-DD", moved forward by `daysLater` whole days. */
function torontoDayStart(calendarDate: string, daysLater: number): Date {
  const { year, month, day } = calendarParts(calendarDate);
  return localDateStartUtc(year, month, day + daysLater, DONATION_TIME_ZONE);
}
