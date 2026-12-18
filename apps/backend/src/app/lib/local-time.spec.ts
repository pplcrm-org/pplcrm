import { describe, expect, it } from 'vitest';

import { localDateStartUtc } from './local-time';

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

  it('rolls a day past the end of the month into the next month or year', () => {
    expect(startIso(2026, 12, 32, 'America/Toronto')).toBe(startIso(2027, 1, 1, 'America/Toronto'));
    expect(startIso(2028, 2, 30, 'America/Toronto')).toBe(startIso(2028, 3, 1, 'America/Toronto'));
  });

  it('falls back to the default zone, America/Toronto, when the zone is missing or not a real zone', () => {
    expect(startIso(2026, 1, 1, null)).toBe('2026-01-01T05:00:00.000Z');
    expect(startIso(2026, 1, 1, 'Not/AZone')).toBe('2026-01-01T05:00:00.000Z');
  });
});
