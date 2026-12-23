import { describe, expect, it } from 'vitest';

import { DEFAULT_TIMEZONE } from './sla';
import { instantFromZonedInput, timeZoneShortName, workspaceTimeZone, zonedInputText } from './zoned-time';

const TORONTO = 'America/Toronto';
const iso = (text: string, zone: string): string | undefined => instantFromZonedInput(text, zone)?.toISOString();

describe('a typed time in a named zone (S7:UI-6, F2:OPS-7)', () => {
  it.each([
    ['America/Vancouver', '2027-08-01T15:00', '2027-08-01T22:00:00.000Z'],
    ['Europe/Berlin', '2027-08-01T15:00', '2027-08-01T13:00:00.000Z'],
    ['America/St_Johns', '2027-01-10T19:00', '2027-01-10T22:30:00.000Z'],
    ['UTC', '2027-01-10T19:00', '2027-01-10T19:00:00.000Z'],
    // The other calendar day in UTC, in both directions, and over the end of a year.
    // (Not Vancouver: British Columbia stopped changing its clocks in 2026, and older runtimes do not know.)
    ['America/Los_Angeles', '2026-12-31T23:30', '2027-01-01T07:30:00.000Z'],
    ['Asia/Tokyo', '2027-01-01T00:00', '2026-12-31T15:00:00.000Z'],
    // Just before and just after the clocks change.
    [TORONTO, '2027-03-14T01:59', '2027-03-14T06:59:00.000Z'],
    [TORONTO, '2027-03-14T03:00', '2027-03-14T07:00:00.000Z'],
    [TORONTO, '2027-11-07T00:59', '2027-11-07T04:59:00.000Z'],
    [TORONTO, '2027-11-07T02:00', '2027-11-07T07:00:00.000Z'],
    ['Europe/Berlin', '2027-03-28T03:00', '2027-03-28T01:00:00.000Z'],
    ['Pacific/Auckland', '2027-04-04T12:00', '2027-04-04T00:00:00.000Z'],
  ])('%s %s is %s, and is shown as it was typed', (zone, text, instant) => {
    expect(iso(text, zone)).toBe(instant);
    expect(zonedInputText(instant, zone)).toBe(text);
  });

  it.each([
    [TORONTO, '2027-11-07T01:30', '2027-11-07T05:30:00.000Z', '2027-11-07T06:30:00.000Z'],
    ['Europe/Berlin', '2027-10-31T02:30', '2027-10-31T00:30:00.000Z', '2027-10-31T01:30:00.000Z'],
  ])('%s: a time shown twice (%s) is the first of the two', (zone, text, first, second) => {
    expect(iso(text, zone)).toBe(first);
    expect([first, second].map((instant) => zonedInputText(instant, zone))).toEqual([text, text]);
  });

  it.each([
    [TORONTO, '2027-03-14T02:30', '2027-03-14T03:30'],
    ['Europe/Berlin', '2027-03-28T02:30', '2027-03-28T03:30'],
  ])('%s: a time that is skipped (%s) moves forward with the clock', (zone, typed, shown) => {
    expect(zonedInputText(instantFromZonedInput(typed, zone), zone)).toBe(shown);
  });

  it.each(['', '2027-08-01', '0002-08-01T15:00', 'soon'])('has no instant for "%s"', (text) => {
    expect(instantFromZonedInput(text, TORONTO)).toBeNull();
  });

  it.each([null, undefined, '', 'soon'])('shows nothing for %s', (value) => {
    expect(zonedInputText(value, TORONTO)).toBe('');
  });
});

it('names a zone as the emails do, including the ones US English has no name for', () => {
  const winter = new Date('2027-01-05T18:00:00Z');
  expect(timeZoneShortName(winter, TORONTO)).toBe('EST');
  expect(timeZoneShortName(new Date('2027-07-05T18:00:00Z'), TORONTO)).toBe('EDT');
  expect(timeZoneShortName(winter, 'America/St_Johns')).toBe('NST');
  expect(timeZoneShortName(winter, 'Asia/Kolkata')).toBe('GMT+5:30');
});

it('uses the default zone when a workspace has none, or one without clock changes', () => {
  expect(workspaceTimeZone('America/Vancouver')).toBe('America/Vancouver');
  for (const setting of [undefined, null, '', 'Mars/Base', '+05:30', 5]) {
    expect(workspaceTimeZone(setting)).toBe(DEFAULT_TIMEZONE);
  }
});
