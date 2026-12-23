import { formatDate } from '@angular/common';
import { timeZoneOffsetString, timeZoneShortName } from '@common';

const LONG_DAY = 'EEEE, MMMM d, y';
const TIME = 'h:mm a';

/** `value` on the clock of `timeZone`, in an Angular date pattern. Throws on a pattern Angular refuses. */
export function formatInZone(value: string | number | Date, pattern: string, timeZone: string): string {
  // formatDate takes a UTC offset, not an IANA name, and the offset depends on the instant
  // (DST) — so it is resolved per value rather than cached.
  return formatDate(value, pattern, 'en-US', timeZoneOffsetString(new Date(value).getTime(), timeZone));
}

/** "Tuesday, January 5, 2027 · 1:00 PM EST" */
export function formatStart(start: string | Date, timeZone: string): string {
  const day = formatInZone(start, LONG_DAY, timeZone);
  return `${day} · ${formatInZone(start, TIME, timeZone)} ${timeZoneShortName(new Date(start), timeZone)}`;
}

/**
 * "Tuesday, January 5, 2027 · 1:00 PM – 3:00 PM EST". Both ends are written in full when they are on
 * different days, or when the clocks change between them, as in the emails about an event.
 */
export function formatStartAndEnd(start: string | Date, end: string | Date, timeZone: string): string {
  const [startDay, endDay] = [start, end].map((at) => formatInZone(at, LONG_DAY, timeZone));
  const [startZone, endZone] = [start, end].map((at) => timeZoneShortName(new Date(at), timeZone));
  if (startDay !== endDay || startZone !== endZone) {
    return `${formatStart(start, timeZone)} – ${formatStart(end, timeZone)}`;
  }
  const [startTime, endTime] = [start, end].map((at) => formatInZone(at, TIME, timeZone));
  return `${startDay} · ${startTime} – ${endTime} ${endZone}`;
}
