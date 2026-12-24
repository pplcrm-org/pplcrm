import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { torontoDateString } from '../../lib/pdf/pdf-common';
import {
  DONATION_TIME_ZONE,
  monthlyPaymentsThrough,
  nextMonthlyPayment,
  torontoDateRange,
  torontoMonthStart,
  torontoYear,
  torontoYearRange,
} from './donation-time';

// Pure date arithmetic: no database. None of it may read the process time zone — production runs in
// UTC and developers' machines in Toronto time — so the whole file runs once per zone listed here
// and has to give the same answers in each. Bounds built with `new Date(year, 0, 1)` would pass in
// the Toronto pass and fail in the other two.
const PROCESS_ZONES = ['UTC', 'America/Toronto', 'Asia/Tokyo'] as const;
const originalTz = process.env['TZ'];

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());
const oneMsBefore = (date: Date): Date => new Date(date.getTime() - 1);

describe.each(PROCESS_ZONES)('donation-time — process TZ=%s', (processZone) => {
  beforeAll(() => {
    process.env['TZ'] = processZone;
  });

  // S2:MONEY-5. `stored` is the day of the next payment, `paid` the last payment received.
  it.each([
    ['the stored day', '2026-11-05', '2026-10-05', '2026-11-05'],
    ['the stored day, without a payment yet', '2026-11-05', null, '2026-11-05'],
    ['a month after a payment on the stored day', '2026-10-05', '2026-10-05', '2026-11-05'],
    ['a month after the last payment, without a stored day', null, '2026-10-15', '2026-11-15'],
    ['the last day of a shorter month', null, '2026-10-31', '2026-11-30'],
    ['now, when the stored day is past and unpaid', '2026-10-20', '2026-09-20', '2026-10-31'],
    ['now, when nothing is known', null, null, '2026-10-31'],
  ])('takes the next monthly payment on %s', (_rule, stored, paid, expected) => {
    // A `date` column is read as midnight in the zone of the process.
    const [year = 0, month = 0, day = 0] = (stored ?? '').split('-').map(Number);
    const next = nextMonthlyPayment(
      {
        nextBillingDate: stored === null ? null : new Date(year, month - 1, day),
        lastPaidAt: paid === null ? null : new Date(`${paid}T16:00:00Z`),
      },
      new Date('2026-10-31T17:00:00Z'),
    );
    expect(torontoDateString(next)).toBe(expected);
  });

  it('crosses the end of the year after a December payment', () => {
    const lastPaidAt = new Date('2026-12-31T17:00:00Z');
    expect(torontoDateString(nextMonthlyPayment({ nextBillingDate: null, lastPaidAt }, lastPaidAt))).toBe('2027-01-31');
  });

  it.each([
    ['2026-01-01', '2026-12-31', 12],
    ['2026-10-22', '2026-12-31', 3],
    ['2026-12-31', '2026-12-31', 1],
    ['2026-03-20', '2026-06-19', 3],
    ['2026-03-20', '2026-06-20', 4],
    ['2026-01-31', '2026-02-28', 2],
    ['2026-11-15', '2027-02-10', 3],
    ['2026-06-02', '2026-06-01', 0],
  ])('counts the monthly payments from %s to %s as %i', (today, lastDay, payments) => {
    expect(monthlyPaymentsThrough(lastDay, new Date(`${today}T17:00:00Z`))).toBe(payments);
  });

  it('starts a month at midnight in Toronto, across a year boundary', () => {
    // 02:00 UTC on 1 January is still 31 December in Toronto.
    const now = new Date('2027-01-01T02:00:00Z');
    expect(iso(torontoMonthStart(now, 0))).toBe('2026-12-01T05:00:00.000Z');
    expect(iso(torontoMonthStart(new Date('2027-01-15T12:00:00Z'), -1))).toBe('2026-12-01T05:00:00.000Z');
  });

  afterAll(() => {
    if (originalTz === undefined) delete process.env['TZ'];
    else process.env['TZ'] = originalTz;
  });

  it('control: the process is in the zone this pass names', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(processZone);
  });

  describe('donation-time — the zone', () => {
    it('is America/Toronto, the zone receipts print dates in', () => {
      expect(DONATION_TIME_ZONE).toBe('America/Toronto');
    });
  });

  describe('torontoYear', () => {
    it('returns 2026 for 2027-01-01T03:00:00Z, which is 22:00 on 31 December 2026 in Toronto', () => {
      expect(torontoYear(new Date('2027-01-01T03:00:00Z'))).toBe(2026);
    });

    it('changes year at 05:00 UTC on 1 January, which is midnight in Toronto', () => {
      expect(torontoYear(new Date('2027-01-01T04:59:59.999Z'))).toBe(2026);
      expect(torontoYear(new Date('2027-01-01T05:00:00.000Z'))).toBe(2027);
    });

    it('returns 2025 for 2026-01-01T02:00:00Z, which is 21:00 on 31 December 2025 in Toronto', () => {
      expect(torontoYear(new Date('2026-01-01T02:00:00Z'))).toBe(2025);
    });
  });

  describe('torontoYearRange', () => {
    it('runs from midnight Toronto time on 1 January to midnight Toronto time on the next 1 January', () => {
      const range = torontoYearRange(2026);
      expect(iso(range.start)).toBe('2026-01-01T05:00:00.000Z');
      expect(iso(range.endExclusive)).toBe('2027-01-01T05:00:00.000Z');
    });

    it('puts a gift at 20:00 Toronto time on 31 December 2026 inside 2026 and outside 2027', () => {
      const gift = new Date('2027-01-01T01:00:00Z').getTime();
      const y2026 = torontoYearRange(2026);
      const y2027 = torontoYearRange(2027);
      expect(gift >= y2026.start.getTime() && gift < y2026.endExclusive.getTime()).toBe(true);
      expect(gift >= y2027.start.getTime()).toBe(false);
    });

    it('puts a gift at 21:00 Toronto time on 31 December 2025 outside 2026', () => {
      const gift = new Date('2026-01-01T02:00:00Z').getTime();
      expect(gift >= torontoYearRange(2026).start.getTime()).toBe(false);
      expect(gift < torontoYearRange(2025).endExclusive.getTime()).toBe(true);
    });

    it('leaves no gap and no overlap between one year and the next', () => {
      for (let year = 2024; year <= 2030; year++) {
        expect(iso(torontoYearRange(year).endExclusive)).toBe(iso(torontoYearRange(year + 1).start));
      }
    });

    it('agrees with the year printed on a receipt at both edges of every year', () => {
      for (let year = 2024; year <= 2030; year++) {
        const { start, endExclusive } = torontoYearRange(year);
        // torontoDateString is what prints the gift date; its first four characters are the year.
        expect(torontoDateString(start)).toBe(`${year}-01-01`);
        expect(torontoDateString(oneMsBefore(start))).toBe(`${year - 1}-12-31`);
        expect(torontoDateString(oneMsBefore(endExclusive))).toBe(`${year}-12-31`);
        expect(torontoYear(start)).toBe(year);
        expect(torontoYear(oneMsBefore(endExclusive))).toBe(year);
      }
    });
  });

  describe('torontoDateRange', () => {
    it('covers whole Toronto days, using the offset in force on each edge', () => {
      // 1 March is on standard time (UTC-5); 1 July, the day after the last day, is on daylight time (UTC-4).
      const range = torontoDateRange('2026-03-01', '2026-06-30');
      expect(iso(range.start)).toBe('2026-03-01T05:00:00.000Z');
      expect(iso(range.endExclusive)).toBe('2026-07-01T04:00:00.000Z');
    });

    it('includes 23:30 Toronto time on the last day and excludes 00:30 the next day', () => {
      const range = torontoDateRange('2026-03-01', '2026-06-30');
      const end = range.endExclusive?.getTime() ?? Number.NaN;
      expect(new Date('2026-07-01T03:30:00Z').getTime() < end).toBe(true); // 23:30 on 30 June
      expect(new Date('2026-07-01T04:30:00Z').getTime() < end).toBe(false); // 00:30 on 1 July
    });

    it('has no end when the last day is null', () => {
      const range = torontoDateRange('2026-03-01', null);
      expect(iso(range.start)).toBe('2026-03-01T05:00:00.000Z');
      expect(range.endExclusive).toBeNull();
    });

    it('rolls the day after the last day over a month end, a year end and a leap day', () => {
      expect(iso(torontoDateRange('2026-01-01', '2026-12-31').endExclusive)).toBe('2027-01-01T05:00:00.000Z');
      expect(iso(torontoDateRange('2026-01-01', '2026-04-30').endExclusive)).toBe('2026-05-01T04:00:00.000Z');
      expect(iso(torontoDateRange('2028-01-01', '2028-02-28').endExclusive)).toBe('2028-02-29T05:00:00.000Z');
      expect(iso(torontoDateRange('2028-01-01', '2028-02-29').endExclusive)).toBe('2028-03-01T05:00:00.000Z');
    });

    it('is right on the days the clocks change', () => {
      // Clocks go forward at 02:00 on 8 March 2026: that day is 23 hours long.
      const spring = torontoDateRange('2026-03-08', '2026-03-08');
      expect(iso(spring.start)).toBe('2026-03-08T05:00:00.000Z');
      expect(iso(spring.endExclusive)).toBe('2026-03-09T04:00:00.000Z');
      // A period whose last day is the day before the change ends at midnight standard time.
      expect(iso(torontoDateRange('2026-03-01', '2026-03-07').endExclusive)).toBe('2026-03-08T05:00:00.000Z');

      // Clocks go back at 02:00 on 1 November 2026: that day is 25 hours long.
      const autumn = torontoDateRange('2026-11-01', '2026-11-01');
      expect(iso(autumn.start)).toBe('2026-11-01T04:00:00.000Z');
      expect(iso(autumn.endExclusive)).toBe('2026-11-02T05:00:00.000Z');
      expect(iso(torontoDateRange('2026-10-01', '2026-10-31').endExclusive)).toBe('2026-11-01T04:00:00.000Z');
    });

    it('agrees with the printed date at both edges of a range', () => {
      const cases: [string, string][] = [
        ['2026-03-01', '2026-06-30'],
        ['2026-03-08', '2026-03-08'],
        ['2026-11-01', '2026-11-01'],
        ['2026-01-01', '2026-12-31'],
      ];
      for (const [firstDay, lastDay] of cases) {
        const { start, endExclusive } = torontoDateRange(firstDay, lastDay);
        expect(torontoDateString(start)).toBe(firstDay);
        expect(torontoDateString(oneMsBefore(start))).not.toBe(firstDay);
        expect(endExclusive).not.toBeNull();
        if (endExclusive) {
          expect(torontoDateString(oneMsBefore(endExclusive))).toBe(lastDay);
          expect(torontoDateString(endExclusive)).not.toBe(lastDay);
        }
      }
    });

    it('refuses anything that is not YYYY-MM-DD', () => {
      expect(() => torontoDateRange('2026-3-1', null)).toThrow(RangeError);
      expect(() => torontoDateRange('2026-03-01', '2026-06-30T00:00:00Z')).toThrow(RangeError);
      expect(() => torontoDateRange('', null)).toThrow(RangeError);
    });
  });
});
