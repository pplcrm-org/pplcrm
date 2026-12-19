import { describe, expect, it } from 'vitest';

import { fieldReportWindow, todayWindow } from './report-window';

const HOUR_MS = 60 * 60 * 1000;
const TORONTO = 'America/Toronto';

const iso = (w: { from: Date; to: Date }): [string, string] => [w.from.toISOString(), w.to.toISOString()];
const hours = (w: { from: Date; to: Date }): number => (w.to.getTime() - w.from.getTime()) / HOUR_MS;

describe('canvassing report windows', () => {
  // 9:30 PM on Tuesday 10 June 2025 in Toronto, already Wednesday in UTC.
  const tuesdayEvening = new Date('2025-06-11T01:30:00Z');
  const at = (range: 'today' | 'yesterday' | 'week' | 'month' | 'campaign', now = tuesdayEvening, zone = TORONTO) =>
    iso(fieldReportWindow({ range }, now, zone));

  it('counts an evening as the local day it is on', () => {
    expect(at('today')).toEqual(['2025-06-10T04:00:00.000Z', '2025-06-11T04:00:00.000Z']);
    expect(iso(todayWindow(tuesdayEvening, TORONTO))).toEqual(at('today'));
    expect(at('yesterday')).toEqual(['2025-06-09T04:00:00.000Z', '2025-06-10T04:00:00.000Z']);
    expect(at('week')).toEqual(['2025-06-04T04:00:00.000Z', '2025-06-11T04:00:00.000Z']);
    expect(at('month')).toEqual(['2025-06-01T04:00:00.000Z', '2025-06-11T04:00:00.000Z']);
    expect(at('campaign')).toEqual(['1970-01-01T00:00:00.000Z', '2025-06-11T04:00:00.000Z']);
  });

  it('keeps to the local month on the evening of its last day', () => {
    expect(at('month', new Date('2025-07-01T02:00:00Z'))).toEqual([
      '2025-06-01T04:00:00.000Z',
      '2025-07-01T04:00:00.000Z',
    ]);
  });

  it('is 23 hours long when the clocks go forward and 25 when they go back', () => {
    expect(hours(todayWindow(new Date('2025-03-09T18:00:00Z'), TORONTO))).toBe(23);
    expect(hours(todayWindow(new Date('2025-11-02T18:00:00Z'), TORONTO))).toBe(25);
  });

  it('counts seven calendar days across a clock change', () => {
    expect(at('week', new Date('2025-03-12T16:00:00Z'))).toEqual([
      '2025-03-06T05:00:00.000Z',
      '2025-03-13T04:00:00.000Z',
    ]);
    expect(at('yesterday', new Date('2025-03-10T16:00:00Z'))).toEqual([
      '2025-03-09T05:00:00.000Z',
      '2025-03-10T04:00:00.000Z',
    ]);
  });

  it('works where the offset is not a whole hour', () => {
    expect(at('today', new Date('2025-06-10T18:30:00Z'), 'Asia/Kathmandu')).toEqual([
      '2025-06-10T18:15:00.000Z',
      '2025-06-11T18:15:00.000Z',
    ]);
  });

  it('takes custom instants as given, and ends an open one with the local day', () => {
    const from = '2025-05-01T12:00:00.000Z';
    expect(iso(fieldReportWindow({ range: 'custom', from }, tuesdayEvening, TORONTO))).toEqual([
      from,
      '2025-06-11T04:00:00.000Z',
    ]);
  });
});
