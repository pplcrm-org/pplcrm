import { computed, inject, Service } from '@angular/core';
import { timeZoneShortName, workspaceTimeZone, zoneOffsetMs } from '@common';

import { SettingsService } from '../../experiences/settings/services/settings-service';
import { formatInZone } from '../format-in-zone';

const DEFAULT_DATE_FORMAT = 'MMMM d, yyyy';
const TIME_PATTERN = 'h:mm a';
/** A calendar day is stored as midnight UTC, so it is read in UTC. */
const CALENDAR_DAY_ZONE = 'UTC';
const MS_PER_MINUTE = 60_000;

/** A date as it reaches the browser. */
export type DateValue = string | number | Date | null | undefined;

/**
 * The ways a date is written. The order of day and month follows the workspace's date format. With the
 * default format and with dd/MM/yyyy:
 *
 * - `full`: "January 5, 2027", "05/01/2027". The format as it is chosen.
 * - `compact`: "Jan 5" in this year and "Jan 5, 2027" in every other, "05/01/2027". For lists, tables and
 *   small text. A format in figures always keeps its year, so that a column of dates has one shape.
 * - `short`: "Jan 5", "5 Jan". Without the year, for tight places and charts. The month is a word,
 *   because "05/01" without a year can be read as two different days.
 * - `month`: "Jan 2027".
 * - `weekday`: "Tuesday", and `shortWeekday`: "Tue".
 * - `time`: "1:00 PM".
 */
export type DateStyle = 'full' | 'compact' | 'short' | 'month' | 'weekday' | 'shortWeekday' | 'time';

/**
 * Resolves the tenant-wide date presentation (Workspace → Organization) and formats date values
 * with it. Backed by the settings snapshot signal so changes propagate without a reload.
 *
 * Dates render in the *workspace* time zone, not the viewer's: a campaign in Toronto reading the
 * dashboard from an airport in Berlin should still see the day their work actually happened on.
 *
 * A time that differs from the viewer's own clock therefore needs the name of its zone, or the person in
 * Berlin reads it as Berlin time. For everybody on the same clock as the workspace the name says nothing,
 * so `formatDateTime` and `formatTime` leave it out. Text that leaves the screen (an email, an export, a
 * page to print) is read by people elsewhere and uses `formatDateTimeForRecord`.
 */
@Service()
export class DateFormatService {
  private readonly settings = inject(SettingsService);

  /** The configured date format pattern, falling back to the project default. */
  public readonly pattern = computed<string>(() => {
    const raw = this.settings.snapshotSignal()['appearance.date_format'];
    return typeof raw === 'string' && raw.trim() ? raw : DEFAULT_DATE_FORMAT;
  });

  private readonly patterns = computed<Record<DateStyle, string>>(() => {
    const full = this.pattern();
    const dayFirst = full.indexOf('d') < full.indexOf('M');
    return {
      full,
      compact: full.replace('MMMM', 'MMM'),
      short: dayFirst ? 'd MMM' : 'MMM d',
      month: 'MMM y',
      weekday: 'EEEE',
      shortWeekday: 'EEE',
      time: TIME_PATTERN,
    };
  });

  /** The workspace's IANA zone, falling back to the project default. */
  public readonly timeZone = computed<string>(() =>
    workspaceTimeZone(this.settings.snapshotSignal()['organization.timezone']),
  );

  /**
   * Formats a moment (created, sent, started) on the workspace's clock. Returns an empty string for
   * nullish input so callers can render their own placeholder, and unparseable input as it is.
   */
  public format(value: DateValue, style: DateStyle = 'full'): string {
    return this.write(value, this.patternFor(value, style, this.timeZone()), this.timeZone());
  }

  /**
   * Formats a calendar day, such as a due date or the start of a campaign: "YYYY-MM-DD", or midnight
   * UTC on that day. It is not a moment, so it is the same day in every time zone.
   */
  public formatDay(value: DateValue, style: DateStyle = 'full'): string {
    return this.write(value, this.patternFor(value, style, CALENDAR_DAY_ZONE), CALENDAR_DAY_ZONE);
  }

  /**
   * Formats a moment with its time, for the screen: "January 5, 2027, 1:00 PM". The zone follows only when
   * the viewer's clock shows another time than the workspace's: "January 5, 2027, 1:00 PM EST".
   */
  public formatDateTime(value: DateValue, style: DateStyle = 'full'): string {
    const pattern = this.patternFor(value, style, this.timeZone());
    return this.withZone(value, `${pattern}, ${TIME_PATTERN}`, !this.isOnViewersClock(value));
  }

  /**
   * Formats a moment for text that leaves the screen: an email, an export, a page to print. It always has
   * the year and the zone, because the reader can be anywhere and can read it at any time.
   */
  public formatDateTimeForRecord(value: DateValue, style: 'full' | 'compact' = 'full'): string {
    return this.withZone(value, `${this.patterns()[style]}, ${TIME_PATTERN}`, true);
  }

  /** Formats only the time of a moment: "1:00 PM", with the zone in the same case as `formatDateTime`. */
  public formatTime(value: DateValue): string {
    return this.withZone(value, TIME_PATTERN, !this.isOnViewersClock(value));
  }

  /** Whether the workspace's clock and the one of this device show the same time at that moment. */
  private isOnViewersClock(value: DateValue): boolean {
    const date = toDate(value);
    if (!date) return true;
    return zoneOffsetMs(date.getTime(), this.timeZone()) === -date.getTimezoneOffset() * MS_PER_MINUTE;
  }

  /** `compact` leaves out the year in this year, when the month is a word. */
  private patternFor(value: DateValue, style: DateStyle, timeZone: string): string {
    const patterns = this.patterns();
    const date = style === 'compact' && patterns.compact.includes('MMM') ? toDate(value) : null;
    if (!date) return patterns[style];
    // Today is a day on the workspace's clock, also where `value` is a calendar day.
    const isThisYear = formatInZone(date, 'y', timeZone) === formatInZone(new Date(), 'y', this.timeZone());
    return isThisYear ? patterns.short : patterns.compact;
  }

  private withZone(value: DateValue, pattern: string, nameZone: boolean): string {
    const text = this.write(value, pattern, this.timeZone());
    const date = nameZone ? toDate(value) : null;
    return text && date ? `${text} ${timeZoneShortName(date, this.timeZone())}` : text;
  }

  private write(value: DateValue, pattern: string, timeZone: string): string {
    if (value === null || value === undefined || value === '') return '';
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return String(value);
    try {
      return formatInZone(date, pattern, timeZone);
    } catch {
      return String(value);
    }
  }
}

/** Null when there is no valid date. */
function toDate(value: DateValue): Date | null {
  if (value == null || value === '') return null;
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}
