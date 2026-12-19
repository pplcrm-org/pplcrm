import { DEFAULT_TIMEZONE, isValidTimeZone } from '@common';
import type { Kysely } from 'kysely';

import type { Models } from '../../../../../libs/common/src/lib/kysely.models';

/**
 * Wall-clock arithmetic in a tenant's IANA zone (`organization.timezone` — the only
 * timezone the product stores). The server runs pinned to UTC, so "local midnight"
 * has to be computed, not read off the clock.
 *
 * Pure Intl math, no library. Offset is derived by formatting the instant in the target
 * zone and diffing against UTC; DST transitions are therefore handled by Intl itself.
 */

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClockReader(timeZone: string): (instant: Date) => WallClock {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return (instant) => {
    const parts = format.formatToParts(instant);
    const read = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
    return {
      year: read('year'),
      month: read('month'),
      day: read('day'),
      hour: read('hour'),
      minute: read('minute'),
      second: read('second'),
    };
  };
}

function wallClockIn(instant: Date, timeZone: string): WallClock {
  return wallClockReader(timeZone)(instant);
}

/**
 * A named zone, or the default one. A bare offset such as "+05:30" is refused although Intl accepts
 * it: it has no daylight saving time, and the settings page only offers named zones.
 */
function safeZone(timeZone: string | null | undefined): string {
  const named = isValidTimeZone(timeZone) && !/^[+-]/.test(String(timeZone));
  return named ? String(timeZone) : DEFAULT_TIMEZONE;
}

/**
 * The UTC instant at which the wall clock in `timeZone` reads `hour`:00 on the local calendar date of
 * `now`. Right on the days the clocks change too: the offset is looked up at the answer, not at `now`.
 */
export function localHourTodayUtc(now: Date, timeZone: string | null | undefined, hour: number): Date {
  const { year, month, day } = localDateIn(now, timeZone);
  return hour === 0
    ? localDateStartUtc(year, month, day, timeZone)
    : wallClockToUtc(Date.UTC(year, month - 1, day, hour), safeZone(timeZone));
}

/** The UTC instant at which today began in `timeZone`. */
export function localMidnightUtc(now: Date, timeZone: string | null | undefined): Date {
  return localHourTodayUtc(now, timeZone, 0);
}

/** A calendar date on some wall clock. `month` is 1-12. */
export interface LocalDate {
  year: number;
  month: number;
  day: number;
}

/** The calendar date it is in `timeZone` at `instant`. */
export function localDateIn(instant: Date, timeZone: string | null | undefined): LocalDate {
  const { year, month, day } = wallClockIn(instant, safeZone(timeZone));
  return { year, month, day };
}

/**
 * A function giving the local date ("2025-03-09") and hour (0-23) of an instant in `timeZone`. Make it
 * once and call it for many instants: setting up a time zone costs far more than reading one time.
 *
 * Use it instead of `AT TIME ZONE` in a query. Postgres servers do not all know the same zone names:
 * older ones such as "Asia/Calcutta" and "Europe/Kiev", which Intl still lists, can be missing.
 */
export function localDayAndHourReader(
  timeZone: string | null | undefined,
): (instant: Date) => { day: string; hour: number } {
  const read = wallClockReader(safeZone(timeZone));
  return (instant) => {
    const { year, month, day, hour } = read(instant);
    const pad = (n: number, width: number): string => String(n).padStart(width, '0');
    return { day: `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`, hour };
  };
}

/** How far `timeZone`'s wall clock is ahead of UTC at `instant`, in milliseconds (negative when behind). */
function offsetMsAt(instant: Date, zone: string): number {
  const wall = wallClockIn(instant, zone);
  const asIfUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asIfUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * The UTC instant at which the calendar date `year`-`month`-`day` begins (00:00 on the wall clock)
 * in `timeZone`. `month` is 1-12. `day` may run past the end of the month and rolls over the way
 * `Date.UTC` does, so "the day after 31 December" is `(year, 12, 32)`.
 *
 * Does not read the process time zone. The offset is looked up twice: once at the wall-clock
 * reading taken as if it were UTC, then again at the instant that first lookup produces. The second
 * lookup is what makes the answer right on a day the clocks change, where the first reading can
 * land on the other side of the change. (A zone that moves its clocks forward exactly at midnight,
 * such as America/Santiago, has no 00:00 on that date; the result is then the first instant of the
 * date.)
 */
export function localDateStartUtc(year: number, month: number, day: number, timeZone: string | null | undefined): Date {
  return wallClockToUtc(Date.UTC(year, month - 1, day), safeZone(timeZone));
}

/**
 * The instant at which `zone`'s wall clock shows `wallAsUtc` (a wall-clock reading written as if it
 * were UTC). Where the clocks skip that reading, the first instant after the skip.
 */
function wallClockToUtc(wallAsUtc: number, zone: string): Date {
  const firstGuess = wallAsUtc - offsetMsAt(new Date(wallAsUtc), zone);
  const secondGuess = wallAsUtc - offsetMsAt(new Date(firstGuess), zone);
  // A skipped reading: the second guess shows an earlier time than the one asked for.
  const showsEarlier = secondGuess + offsetMsAt(new Date(secondGuess), zone) < wallAsUtc;
  return new Date(showsEarlier ? Math.max(firstGuess, secondGuess) : secondGuess);
}

/** The settings key that holds a workspace's IANA zone. */
const TENANT_TIME_ZONE_SETTING = 'organization.timezone';

/**
 * A workspace's IANA zone: its `organization.timezone` setting, or DEFAULT_TIMEZONE when the
 * setting is absent or is not a zone this runtime recognises. Events, campaigns and tenants have
 * no zone column of their own, so this is the most specific zone there is for anything a
 * workspace schedules.
 */
export async function loadTenantTimeZone(db: Kysely<Models>, tenantId: string): Promise<string> {
  const row = await db
    .selectFrom('settings')
    .select(['value'])
    .where('tenant_id', '=', tenantId)
    .where('key', '=', TENANT_TIME_ZONE_SETTING)
    .executeTakeFirst();
  // The value is a JSON string; tolerate one that still carries its quotes.
  const raw = typeof row?.value === 'string' ? row.value.replace(/^"+|"+$/g, '') : null;
  return safeZone(raw);
}

/** The pieces of one instant as a person in `zone` reads them, in English. */
interface ZonedText {
  /** "Tue, Mar 9, 2027" */
  date: string;
  /** "7:00 PM" */
  time: string;
  /** "EST", "EDT", "NST" — or an offset such as "GMT+1" where English has no abbreviation. */
  zoneName: string;
}

function zonedText(instant: Date, zone: string): ZonedText {
  // Assembled from parts rather than taken from format(): the separators format() puts between
  // the parts (a comma, or a narrow no-break space before "PM") differ between ICU versions.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';

  // The zone name is read in Canadian English, which has abbreviations for every Canadian zone
  // ("NST" for Newfoundland, where US English prints "GMT-3:30").
  const zoneName =
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, timeZoneName: 'short' })
      .formatToParts(instant)
      .find((p) => p.type === 'timeZoneName')?.value ?? zone;

  return {
    date: `${read('weekday')}, ${read('month')} ${read('day')}, ${read('year')}`,
    time: `${read('hour')}:${read('minute')} ${read('dayPeriod')}`,
    zoneName,
  };
}

/**
 * The calendar date of `instant` in `timeZone`, for a reader: "Tue, Mar 9, 2027".
 *
 * Does not read the process time zone or locale. An unrecognised zone falls back to
 * DEFAULT_TIMEZONE.
 */
export function formatZonedDate(instant: Date, timeZone: string | null | undefined): string {
  return zonedText(instant, safeZone(timeZone)).date;
}

/**
 * `instant` on `timeZone`'s wall clock with the zone named: "Tue, Mar 9, 2027, 7:00 PM EST".
 *
 * This is how a time is printed for someone outside the app (an email, a text message), where
 * there is no browser to convert it. The zone name follows daylight saving ("EST" in winter,
 * "EDT" in summer) because Intl derives it from the instant, not from a fixed offset.
 */
export function formatZonedDateTime(instant: Date, timeZone: string | null | undefined): string {
  const text = zonedText(instant, safeZone(timeZone));
  return `${text.date}, ${text.time} ${text.zoneName}`;
}

/**
 * A start and an end on `timeZone`'s wall clock with the zone named.
 *
 * Same local day: "Tue, Mar 9, 2027, 7:00 PM to 9:00 PM EST". Otherwise both ends are written in
 * full: "Tue, Mar 9, 2027, 10:00 PM EST to Wed, Mar 10, 2027, 1:00 AM EST". Both ends are also
 * written in full when the clocks change between them, so each time keeps its own zone name.
 */
export function formatZonedDateTimeRange(start: Date, end: Date, timeZone: string | null | undefined): string {
  const zone = safeZone(timeZone);
  const from = zonedText(start, zone);
  const to = zonedText(end, zone);
  if (from.date === to.date && from.zoneName === to.zoneName) {
    return `${from.date}, ${from.time} to ${to.time} ${to.zoneName}`;
  }
  return `${from.date}, ${from.time} ${from.zoneName} to ${to.date}, ${to.time} ${to.zoneName}`;
}
