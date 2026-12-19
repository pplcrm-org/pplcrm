import { describe, expect, it } from 'vitest';

import {
  formatZonedDate,
  formatZonedDateTime,
  formatZonedDateTimeRange,
  localDateIn,
  localDateStartUtc,
  localDayAndHourReader,
  localHourTodayUtc,
  localMidnightUtc,
} from './local-time';

// Pure Intl arithmetic with the zone passed in: the results do not depend on the process time zone.

const startIso = (year: number, month: number, day: number, zone: string | null): string =>
  localDateStartUtc(year, month, day, zone).toISOString();

describe('localDateStartUtc', () => {
  it('returns midnight in a zone behind UTC, in winter and in summer', () => {
    expect(startIso(2026, 1, 1, 'America/Toronto')).toBe('2026-01-01T05:00:00.000Z');
    expect(startIso(2026, 7, 1, 'America/Toronto')).toBe('2026-07-01T04:00:00.000Z');
  });

  it('returns midnight in a zone ahead of UTC, in winter and in summer', () => {
    expect(startIso(2026, 1, 1, 'Europe/Paris')).toBe('2025-12-31T23:00:00.000Z');
    expect(startIso(2026, 7, 1, 'Europe/Paris')).toBe('2026-06-30T22:00:00.000Z');
    expect(startIso(2026, 1, 1, 'Australia/Sydney')).toBe('2025-12-31T13:00:00.000Z');
  });

  it('is right on the day the clocks change and on the day after', () => {
    // Toronto: forward on 8 March 2026, back on 1 November 2026, both at 02:00.
    expect(startIso(2026, 3, 8, 'America/Toronto')).toBe('2026-03-08T05:00:00.000Z');
    expect(startIso(2026, 3, 9, 'America/Toronto')).toBe('2026-03-09T04:00:00.000Z');
    expect(startIso(2026, 11, 1, 'America/Toronto')).toBe('2026-11-01T04:00:00.000Z');
    expect(startIso(2026, 11, 2, 'America/Toronto')).toBe('2026-11-02T05:00:00.000Z');
    // Paris: forward on 29 March 2026 at 02:00. Its offset is ahead of UTC, so the first offset
    // lookup lands after the change; the second lookup corrects it.
    expect(startIso(2026, 3, 29, 'Europe/Paris')).toBe('2026-03-28T23:00:00.000Z');
    expect(startIso(2026, 3, 30, 'Europe/Paris')).toBe('2026-03-29T22:00:00.000Z');
    // Sydney: back on 5 April 2026 at 03:00, forward on 4 October 2026 at 02:00.
    expect(startIso(2026, 4, 5, 'Australia/Sydney')).toBe('2026-04-04T13:00:00.000Z');
    expect(startIso(2026, 4, 6, 'Australia/Sydney')).toBe('2026-04-05T14:00:00.000Z');
    expect(startIso(2026, 10, 4, 'Australia/Sydney')).toBe('2026-10-03T14:00:00.000Z');
    expect(startIso(2026, 10, 5, 'Australia/Sydney')).toBe('2026-10-04T13:00:00.000Z');
  });

  it('starts a date with no 00:00 at its first instant', () => {
    // These zones move forward exactly at midnight, so the date begins at 01:00 on the clock.
    expect(startIso(2024, 9, 8, 'America/Santiago')).toBe('2024-09-08T04:00:00.000Z');
    expect(startIso(2018, 11, 4, 'America/Sao_Paulo')).toBe('2018-11-04T03:00:00.000Z');
    expect(startIso(2022, 3, 27, 'Asia/Beirut')).toBe('2022-03-26T22:00:00.000Z');
  });

  it('is right for offsets that are not whole hours', () => {
    expect(startIso(2025, 1, 10, 'America/St_Johns')).toBe('2025-01-10T03:30:00.000Z');
    expect(startIso(2025, 1, 10, 'Asia/Kolkata')).toBe('2025-01-09T18:30:00.000Z');
    expect(startIso(2025, 1, 10, 'Asia/Kathmandu')).toBe('2025-01-09T18:15:00.000Z');
    // Lord Howe Island moves its clocks by half an hour.
    expect(startIso(2025, 4, 6, 'Australia/Lord_Howe')).toBe('2025-04-05T13:00:00.000Z');
    expect(startIso(2025, 4, 7, 'Australia/Lord_Howe')).toBe('2025-04-06T13:30:00.000Z');
  });

  it('does not take a bare offset as a zone', () => {
    expect(startIso(2025, 1, 10, '+05:30')).toBe(startIso(2025, 1, 10, 'America/Toronto'));
  });

  it('rolls a day past the end of the month into the next month or year', () => {
    expect(startIso(2026, 12, 32, 'America/Toronto')).toBe(startIso(2027, 1, 1, 'America/Toronto'));
    expect(startIso(2028, 2, 30, 'America/Toronto')).toBe(startIso(2028, 3, 1, 'America/Toronto'));
  });

  it('falls back to the default zone, America/Toronto, when the zone is missing or not a real zone', () => {
    expect(startIso(2026, 1, 1, null)).toBe('2026-01-01T05:00:00.000Z');
    expect(startIso(2026, 1, 1, 'Not/AZone')).toBe('2026-01-01T05:00:00.000Z');
  });
});

describe('localDayAndHourReader', () => {
  it('gives the local date and hour, across a clock change and at midnight', () => {
    const toronto = localDayAndHourReader('America/Toronto');
    expect(toronto(new Date('2025-03-09T04:45:00Z'))).toEqual({ day: '2025-03-08', hour: 23 });
    expect(toronto(new Date('2025-03-09T05:00:00Z'))).toEqual({ day: '2025-03-09', hour: 0 });
    // The clocks go from 02:00 to 03:00.
    expect(toronto(new Date('2025-03-09T07:00:00Z'))).toEqual({ day: '2025-03-09', hour: 3 });
  });

  it('reads an older zone name', () => {
    expect(localDayAndHourReader('Asia/Calcutta')(new Date('2025-01-09T18:30:00Z'))).toEqual({
      day: '2025-01-10',
      hour: 0,
    });
  });
});

describe('localMidnightUtc and localHourTodayUtc', () => {
  const midnight = (iso: string, zone: string): string => localMidnightUtc(new Date(iso), zone).toISOString();
  const threePm = (iso: string, zone: string): string => localHourTodayUtc(new Date(iso), zone, 15).toISOString();

  it('finds the midnight that began the day, before and after the clocks change on it', () => {
    // Toronto moved forward at 02:00 on 9 March 2025 (07:00 UTC) and back at 02:00 on 2 November (06:00 UTC).
    for (const now of ['2025-03-09T06:30:00Z', '2025-03-09T07:30:00Z', '2025-03-10T03:59:00Z']) {
      expect(midnight(now, 'America/Toronto')).toBe('2025-03-09T05:00:00.000Z');
    }
    for (const now of ['2025-11-02T05:30:00Z', '2025-11-02T06:30:00Z', '2025-11-03T04:59:00Z']) {
      expect(midnight(now, 'America/Toronto')).toBe('2025-11-02T04:00:00.000Z');
    }
  });

  it('finds 3 PM on the clock even when asked before the clocks change that day', () => {
    expect(threePm('2025-03-09T05:30:00Z', 'America/Toronto')).toBe('2025-03-09T19:00:00.000Z');
    expect(threePm('2025-03-09T20:00:00Z', 'America/Toronto')).toBe('2025-03-09T19:00:00.000Z');
    expect(threePm('2025-11-02T04:30:00Z', 'America/Toronto')).toBe('2025-11-02T20:00:00.000Z');
  });

  it('reads the calendar date in the zone, not in UTC', () => {
    const lateEvening = new Date('2025-06-11T01:30:00Z');
    expect(localDateIn(lateEvening, 'America/Toronto')).toEqual({ year: 2025, month: 6, day: 10 });
    expect(localDateIn(lateEvening, 'Pacific/Auckland')).toEqual({ year: 2025, month: 6, day: 11 });
  });
});

// The three formatters below print a time for a reader outside the app (an email). Every instant
// is given in UTC and every expected string is written out in full, so a result that came from the
// machine's own zone or locale instead of the zone passed in cannot pass.
describe('formatZonedDateTime', () => {
  const at = (iso: string, zone: string | null): string => formatZonedDateTime(new Date(iso), zone);

  it('prints winter time in Toronto as EST', () => {
    expect(at('2027-01-15T17:30:00.000Z', 'America/Toronto')).toBe('Fri, Jan 15, 2027, 12:30 PM EST');
  });

  it('prints summer time in Toronto as EDT', () => {
    expect(at('2027-07-15T17:30:00.000Z', 'America/Toronto')).toBe('Thu, Jul 15, 2027, 1:30 PM EDT');
  });

  it('prints the local calendar date when it differs from the UTC date', () => {
    // Midnight UTC on 10 March is the evening of 9 March in Toronto.
    expect(at('2027-03-10T00:00:00.000Z', 'America/Toronto')).toBe('Tue, Mar 9, 2027, 7:00 PM EST');
    // And the other way round in a zone ahead of UTC.
    expect(at('2027-03-09T23:30:00.000Z', 'Europe/Paris')).toBe('Wed, Mar 10, 2027, 12:30 AM GMT+1');
  });

  it('changes the zone name on the day the clocks change', () => {
    // Toronto moves forward at 02:00 on 14 March 2027: 06:59 UTC is 1:59 AM EST, 07:00 UTC is 3:00 AM EDT.
    expect(at('2027-03-14T06:59:00.000Z', 'America/Toronto')).toBe('Sun, Mar 14, 2027, 1:59 AM EST');
    expect(at('2027-03-14T07:00:00.000Z', 'America/Toronto')).toBe('Sun, Mar 14, 2027, 3:00 AM EDT');
  });

  it('writes midnight and noon the way a 12-hour clock does', () => {
    expect(at('2027-01-15T05:00:00.000Z', 'America/Toronto')).toBe('Fri, Jan 15, 2027, 12:00 AM EST');
    expect(at('2027-01-15T17:00:00.000Z', 'America/Toronto')).toBe('Fri, Jan 15, 2027, 12:00 PM EST');
  });

  it('names other Canadian zones by their abbreviation', () => {
    // A past date on purpose. The rules for a future date come from the runtime's time zone data,
    // and a newer data release can change them: with the 2027 date this test used first, the CI
    // runner's newer data had Alberta on daylight time all year and printed "11:30 AM MDT".
    expect(at('2025-01-15T17:30:00.000Z', 'America/Halifax')).toBe('Wed, Jan 15, 2025, 1:30 PM AST');
    expect(at('2025-01-15T17:30:00.000Z', 'America/St_Johns')).toBe('Wed, Jan 15, 2025, 2:00 PM NST');
    expect(at('2025-01-15T17:30:00.000Z', 'America/Edmonton')).toBe('Wed, Jan 15, 2025, 10:30 AM MST');
  });

  it('falls back to the default zone, America/Toronto, when the zone is missing or not a real zone', () => {
    expect(at('2027-01-15T17:30:00.000Z', null)).toBe('Fri, Jan 15, 2027, 12:30 PM EST');
    expect(at('2027-01-15T17:30:00.000Z', 'Not/AZone')).toBe('Fri, Jan 15, 2027, 12:30 PM EST');
  });
});

describe('formatZonedDateTimeRange', () => {
  const range = (startIso: string, endIso: string, zone: string): string =>
    formatZonedDateTimeRange(new Date(startIso), new Date(endIso), zone);

  it('writes the date and the zone once when both ends are on the same local day', () => {
    expect(range('2027-03-10T00:00:00.000Z', '2027-03-10T02:00:00.000Z', 'America/Toronto')).toBe(
      'Tue, Mar 9, 2027, 7:00 PM to 9:00 PM EST',
    );
  });

  it('counts "the same day" on the local calendar, not the UTC one', () => {
    // 23:00 UTC on the 15th to 01:30 UTC on the 16th: two UTC dates, one Toronto evening.
    expect(range('2027-07-15T23:00:00.000Z', '2027-07-16T01:30:00.000Z', 'America/Toronto')).toBe(
      'Thu, Jul 15, 2027, 7:00 PM to 9:30 PM EDT',
    );
  });

  it('writes both dates when the end is on a later local day', () => {
    expect(range('2027-01-16T03:00:00.000Z', '2027-01-16T06:00:00.000Z', 'America/Toronto')).toBe(
      'Fri, Jan 15, 2027, 10:00 PM EST to Sat, Jan 16, 2027, 1:00 AM EST',
    );
  });

  it('writes both zone names when the clocks change between the two ends', () => {
    expect(range('2027-03-14T06:00:00.000Z', '2027-03-14T08:00:00.000Z', 'America/Toronto')).toBe(
      'Sun, Mar 14, 2027, 1:00 AM EST to Sun, Mar 14, 2027, 4:00 AM EDT',
    );
  });
});

describe('formatZonedDate', () => {
  it('prints the calendar date in the zone given, with no time and no zone name', () => {
    const midnightUtc = new Date('2027-01-15T00:00:00.000Z');
    expect(formatZonedDate(midnightUtc, 'UTC')).toBe('Fri, Jan 15, 2027');
    expect(formatZonedDate(midnightUtc, 'America/Toronto')).toBe('Thu, Jan 14, 2027');
  });
});
