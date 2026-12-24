import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseImportedDueDate } from './controller';

/** A due day as the task form stores it: midnight UTC on that day. */
const midnightUtc = (day: string): string => `${day}T00:00:00.000Z`;

describe('parseImportedDueDate', () => {
  let processZone: string | undefined;

  beforeEach(() => {
    processZone = process.env['TZ'];
    process.env['TZ'] = 'UTC'; // as in production (apps/backend/Dockerfile)
  });

  afterEach(() => {
    if (processZone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = processZone;
  });

  it.each([
    ['2026-06-05', '2026-06-05'],
    ['2026/6/5', '2026-06-05'],
    ['2026-06-05 14:30', '2026-06-05'],
    ['2026-06-05T23:30:00-04:00', '2026-06-05'],
    ['2026-06-05T04:00:00.000Z', '2026-06-05'],
    ['05/06/2026', '2026-06-05'],
    ['5-6-2026', '2026-06-05'],
    ['05/06/2026 00:00', '2026-06-05'],
    ['05/06/2026 2:30 PM', '2026-06-05'],
    ['05/06/26', '2026-06-05'],
    ['5.6.26 14:30', '2026-06-05'],
    ['05/13/2026', '2026-05-13'],
    ['13 May 2026', '2026-05-13'],
    ['13-May-26', '2026-05-13'],
    ['May 13, 2026', '2026-05-13'],
    ['13 May 2026 14:30', '2026-05-13'],
    ['13 May 2026 23:30 -0400', '2026-05-13'],
    ['Wed May 13 2026 23:30:00 GMT-0400 (Eastern Daylight Time)', '2026-05-13'],
    ['Wed, 13 May 2026 23:30:00 GMT', '2026-05-13'],
    ['Wed May 13 14:30:00 2026', '2026-05-13'],
  ])('reads "%s" as the day %s', (raw, day) => {
    expect(parseImportedDueDate(raw)?.toISOString()).toBe(midnightUtc(day));
  });

  it.each(['46150', '12', 'May 13', 'May 13, 1:00', 'Task 12', '31/02/2026', '2026', 'soon', '05/06/2026 later'])(
    'does not read "%s" as a date',
    (raw) => {
      expect(parseImportedDueDate(raw)).toBeNull();
    },
  );
});
