import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_TIMEZONE, calculateWorkingTimeMs, isValidTimeZone, zoneOffsetMs } from './sla';

const HOUR = 60 * 60 * 1000;

describe('calculateWorkingTimeMs', () => {
  const workingDays = [1, 2, 3, 4, 5]; // Mon - Fri
  const startHours = '09:00';
  const endHours = '17:00';
  const zone = 'America/Toronto';

  /**
   * Instants are written in UTC and the zone is passed explicitly, so these assertions do not
   * depend on the test runner's TZ. Toronto is UTC-4 (EDT) on every date used below except the
   * November one, which is UTC-5 (EST) — the local wall clock is given in each comment.
   */
  const hoursBetween = (startUtc: string, endUtc: string, tz: string = zone): number =>
    calculateWorkingTimeMs(new Date(startUtc), new Date(endUtc), workingDays, startHours, endHours, tz) / HOUR;

  it('should return 0 if start date is after end date', () => {
    // Mon 2026-06-01, 12:00 → 11:00 local.
    expect(hoursBetween('2026-06-01T16:00:00Z', '2026-06-01T15:00:00Z')).toBe(0);
  });

  it('should calculate time within a single working day', () => {
    // Mon 2026-06-01, 10:00 → 14:00 local.
    expect(hoursBetween('2026-06-01T14:00:00Z', '2026-06-01T18:00:00Z')).toBe(4);
  });

  it('should cap calculations to working hours', () => {
    // Mon 2026-06-01, 08:00 → 18:00 local: clamped to the 8-hour window.
    expect(hoursBetween('2026-06-01T12:00:00Z', '2026-06-01T22:00:00Z')).toBe(8);
  });

  it('should exclude weekends', () => {
    // Fri 2026-05-29 16:00 → Mon 2026-06-01 10:00 local: 1h Friday + 1h Monday.
    expect(hoursBetween('2026-05-29T20:00:00Z', '2026-06-01T14:00:00Z')).toBe(2);
  });

  it('should return 0 if checking completely over a weekend', () => {
    // Sat 2026-05-30 08:00 → Sun 2026-05-31 18:00 local.
    expect(hoursBetween('2026-05-30T12:00:00Z', '2026-05-31T22:00:00Z')).toBe(0);
  });

  it('should fallback to standard elapsed time if settings are malformed', () => {
    // A Saturday span, so a working-window result would be 0 — proving the fallback fired.
    const start = new Date('2026-05-30T12:00:00Z');
    const end = new Date('2026-05-30T14:00:00Z');
    expect(calculateWorkingTimeMs(start, end, [], startHours, endHours, zone)).toBe(2 * HOUR);
    expect(calculateWorkingTimeMs(start, end, workingDays, 'invalid', endHours, zone)).toBe(2 * HOUR);
  });

  describe('working hours that end before they start', () => {
    /** Monday 7 December 2026 00:00 to Friday 11 December 2026 00:00 in Toronto: four days. */
    const workedFrom = (start: string, end: string, days = [0, 1, 2, 3, 4, 5, 6]): number =>
      calculateWorkingTimeMs(
        new Date('2026-12-07T05:00:00Z'),
        new Date('2026-12-11T05:00:00Z'),
        days,
        start,
        end,
        zone,
      ) / HOUR;

    it('end on the next day, so an evening shift counts its eight hours a day', () => {
      expect(workedFrom('18:00', '02:00')).toBe(32);
    });

    it('do not make every record look new', () => {
      expect(workedFrom('9:00', '5:00')).toBe(80);
    });

    it('count the hours after midnight for the day on which the shift began', () => {
      // Only Mondays: 18:00 on Monday to 02:00 on Tuesday.
      expect(workedFrom('18:00', '02:00', [1])).toBe(8);
      // Only Sundays: of the shift of 6 December, the two hours after midnight are in the period.
      expect(workedFrom('18:00', '02:00', [0])).toBe(2);
    });

    it('count the whole day when the two times are the same', () => {
      expect(workedFrom('00:00', '00:00')).toBe(96);
    });
  });

  it('reads the working window in the workspace zone, not the runtime zone', () => {
    // The same instants: Wed 08:00–15:00 in Toronto, but 21:00–04:00 in Tokyo.
    expect(hoursBetween('2026-03-11T12:00:00Z', '2026-03-11T19:00:00Z', 'America/Toronto')).toBe(6);
    expect(hoursBetween('2026-03-11T12:00:00Z', '2026-03-11T19:00:00Z', 'Asia/Tokyo')).toBe(0);
  });

  it('holds a full 8-hour day across the spring-forward DST boundary', () => {
    // DST starts Sun 2026-03-08 in Toronto; the Monday after is still a normal 8h day.
    expect(hoursBetween('2026-03-09T00:00:00Z', '2026-03-10T00:00:00Z')).toBe(8);
  });

  it('holds a full 8-hour day across the fall-back DST boundary', () => {
    // DST ends Sun 2026-11-01 in Toronto; the Monday after is still a normal 8h day.
    expect(hoursBetween('2026-11-02T00:00:00Z', '2026-11-03T00:00:00Z')).toBe(8);
  });

  it('falls back to the default zone, not the runtime zone, when the zone is missing or bad', () => {
    const start = new Date('2026-06-01T14:00:00Z');
    const end = new Date('2026-06-01T18:00:00Z');
    const expected = calculateWorkingTimeMs(start, end, workingDays, startHours, endHours, DEFAULT_TIMEZONE);

    expect(calculateWorkingTimeMs(start, end, workingDays, startHours, endHours, 'Not/AZone')).toBe(expected);
    expect(calculateWorkingTimeMs(start, end, workingDays, startHours, endHours)).toBe(expected);
  });

  it.each([
    // The clock skips 02:00 to 03:00 on Sun 2026-03-08, and shows 01:00 to 02:00 twice on Sun 2026-11-01.
    ['an hour less on the day the clock goes forward', '2026-03-07T17:00:00Z', '2026-03-08T17:00:00Z', 5],
    ['an hour more on the day the clock goes back', '2026-10-31T17:00:00Z', '2026-11-01T17:00:00Z', 7],
  ])('counts %s when the change falls within working hours', (_name, from, to, hours) => {
    const everyDay = [0, 1, 2, 3, 4, 5, 6];
    const work = () => calculateWorkingTimeMs(new Date(from), new Date(to), everyDay, '00:00', '06:00', zone) / HOUR;
    expect(work()).toBe(hours);
    // The second call reads the times that the first one kept.
    expect(work()).toBe(hours);
  });

  it('keeps the working times of different zones and hours apart', () => {
    const wednesday = (from: string, to: string, tz: string) =>
      calculateWorkingTimeMs(
        new Date('2026-06-03T00:00:00Z'),
        new Date('2026-06-04T00:00:00Z'),
        workingDays,
        from,
        to,
        tz,
      ) / HOUR;
    expect(wednesday('09:00', '17:00', 'UTC')).toBe(8);
    expect(wednesday('09:00', '12:00', 'UTC')).toBe(3);
    expect(wednesday('10:00', '17:00', 'UTC')).toBe(7);
    expect(wednesday('08:00', '16:00', 'America/Los_Angeles')).toBe(8);
    expect(wednesday('08:00', '16:00', 'UTC')).toBe(8);
    expect(wednesday('16:00', '20:00', 'America/Los_Angeles')).toBe(4);
  });

  // REVIEW12, P6:GRID-1: counting 500 year-old records made over 500,000 formatter calls, one record
  // after another, and nothing else on the server ran meanwhile.
  it('does not format the same days again for every record of a long list', () => {
    const formatted = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    const now = new Date('2026-06-05T20:00:00Z');
    const records = 500;
    for (let i = 0; i < records; i++) {
      const created = new Date(Date.UTC(2025, 5, 5, 20, 0, i));
      calculateWorkingTimeMs(created, now, workingDays, startHours, endHours, 'America/Halifax');
    }
    const calls = formatted.mock.calls.length;
    formatted.mockRestore();
    expect(calls / records).toBeLessThan(10);
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA zones and rejects everything else', () => {
    expect(isValidTimeZone('America/Toronto')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });
});

describe('zoneOffsetMs', () => {
  it('gives whole hours for a moment that has milliseconds', () => {
    expect(zoneOffsetMs(Date.parse('2026-12-26T18:00:00.437Z'), 'America/Toronto')).toBe(-5 * HOUR);
    expect(zoneOffsetMs(Date.parse('2026-07-01T18:00:00.437Z'), 'America/Toronto')).toBe(-4 * HOUR);
  });
});
