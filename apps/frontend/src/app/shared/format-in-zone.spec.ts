import { describe, expect, it } from 'vitest';

import { formatStart, formatStartAndEnd } from './format-in-zone';

const TORONTO = 'America/Toronto';

// X1:FE-05. The emails about an event follow the same rules (backend lib/local-time.spec.ts).
describe('the start and end of an event for a visitor', () => {
  it.each([
    ['one day', '2027-08-01T18:00:00Z', '2027-08-01T20:00:00Z', 'Sunday, August 1, 2027 · 2:00 PM – 4:00 PM EDT'],
    [
      'over midnight in the workspace, not in UTC',
      '2027-08-02T02:00:00Z',
      '2027-08-02T05:00:00Z',
      'Sunday, August 1, 2027 · 10:00 PM EDT – Monday, August 2, 2027 · 1:00 AM EDT',
    ],
    [
      'over midnight in UTC, not in the workspace',
      '2027-08-01T23:00:00Z',
      '2027-08-02T01:00:00Z',
      'Sunday, August 1, 2027 · 7:00 PM – 9:00 PM EDT',
    ],
    [
      'over the hour that is skipped',
      '2027-03-14T06:00:00Z',
      '2027-03-14T08:00:00Z',
      'Sunday, March 14, 2027 · 1:00 AM EST – Sunday, March 14, 2027 · 4:00 AM EDT',
    ],
    [
      'over the hour that is repeated',
      '2027-11-07T05:30:00Z',
      '2027-11-07T06:30:00Z',
      'Sunday, November 7, 2027 · 1:30 AM EDT – Sunday, November 7, 2027 · 1:30 AM EST',
    ],
  ])('%s', (_name, start, end, shown) => {
    expect(formatStartAndEnd(start, end, TORONTO)).toBe(shown);
  });

  it('can be the start alone', () => {
    expect(formatStart('2027-08-02T02:00:00Z', TORONTO)).toBe('Sunday, August 1, 2027 · 10:00 PM EDT');
  });
});
