import { describe, expect, it } from 'vitest';

import { TimeZoneLabelPipe } from './time-zone-label.pipe';

const WINTER = '2027-01-05T18:00:00Z';
const SUMMER = '2027-07-05T18:00:00Z';

describe('TimeZoneLabelPipe', () => {
  const pipe = new TimeZoneLabelPipe();

  it('names the zone as it is called on that day', () => {
    expect(pipe.transform(WINTER, 'America/Toronto')).toBe('EST');
    expect(pipe.transform(SUMMER, 'America/Toronto')).toBe('EDT');
    expect(pipe.transform(new Date(SUMMER), 'America/Vancouver')).toBe('PDT');
  });

  it('gives the difference from GMT for a zone without a short name', () => {
    expect(pipe.transform(WINTER, 'Asia/Kolkata')).toBe('GMT+5:30');
  });

  it('uses the zone of the device when none is given, as the date pipe does', () => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(pipe.transform(WINTER)).toBe(pipe.transform(WINTER, device));
    expect(pipe.transform(WINTER)).not.toBe('');
  });

  it.each([null, undefined, '', 'not a date'])('is empty for %s', (value) => {
    expect(pipe.transform(value)).toBe('');
  });
});
