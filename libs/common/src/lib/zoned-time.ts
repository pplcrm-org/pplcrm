import { DEFAULT_TIMEZONE, isValidTimeZone, zoneOffsetMs } from './sla';

/**
 * A wall-clock time in a named zone, and the instant it stands for.
 *
 * Event and shift times are typed and shown on the workspace's clock, wherever the person's own
 * device is. `instantFromZonedInput` and `zonedInputText` are the two directions of that one
 * conversion; nothing here reads the device's zone.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** What `<input type="datetime-local">` holds, without the seconds: "2027-03-14T18:30". */
const INPUT_TEXT = /^([1-9]\d{3})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

/**
 * The zone of a workspace from its `organization.timezone` setting, or DEFAULT_TIMEZONE when that is
 * absent or unknown. A bare offset such as "+05:30" is refused although Intl accepts it: it has no
 * daylight saving time, and the settings page only offers named zones.
 */
export function workspaceTimeZone(setting: unknown): string {
  return isValidTimeZone(setting) && !/^[+-]/.test(setting) ? setting : DEFAULT_TIMEZONE;
}

/**
 * The short name of `timeZone` at an instant: "EST" in winter and "EDT" in summer. Read in Canadian
 * English, which names every Canadian zone ("NST", where US English has "GMT-3:30"). A zone without
 * a short name gives its difference from GMT, such as "GMT+2".
 */
export function timeZoneShortName(instant: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, timeZoneName: 'short' }).formatToParts(instant);
  return parts.find((part) => part.type === 'timeZoneName')?.value ?? timeZone ?? '';
}

/** What `timeZone`'s clock shows at `value`, as text for a datetime-local input. '' without a valid date. */
export function zonedInputText(value: string | number | Date | null | undefined, timeZone: string): string {
  if (value == null || value === '') return '';
  const instantMs = new Date(value).getTime();
  if (Number.isNaN(instantMs)) return '';
  const wholeSeconds = Math.floor(instantMs / 1000) * 1000;
  return new Date(wholeSeconds + zoneOffsetMs(wholeSeconds, timeZone)).toISOString().slice(0, 16);
}

/**
 * The instant at which `timeZone`'s clock shows the text of a datetime-local input. Null when the
 * text is not a complete date and time.
 *
 * On the day the clocks go back, an hour is shown twice: this is the first time. On the day they go
 * forward, an hour is never shown: this is that much later on the new clock (2:30 becomes 3:30), as
 * browsers do for their own zone.
 */
export function instantFromZonedInput(text: string, timeZone: string): Date | null {
  const match = INPUT_TEXT.exec(text);
  if (!match) return null;
  const [year = NaN, month = NaN, day = NaN, hour = NaN, minute = NaN] = match.slice(1).map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // A zone changes its clock at most once in these two days, so these are the only possible offsets.
  const before = wall - zoneOffsetMs(wall - DAY_MS, timeZone);
  const after = wall - zoneOffsetMs(wall + DAY_MS, timeZone);
  const shown = [before, after].filter((instant) => instant + zoneOffsetMs(instant, timeZone) === wall);
  return new Date(shown.length > 0 ? Math.min(...shown) : before);
}
