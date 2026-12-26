import { computed, inject, Service } from '@angular/core';
import { timeZoneShortName, workspaceTimeZone } from '@common';

import { SettingsService } from '../../experiences/settings/services/settings-service';
import { formatInZone } from '../format-in-zone';

const DEFAULT_DATE_FORMAT = 'MMMM d, yyyy';
const TIME_PATTERN = 'h:mm a';
/** A calendar day is stored as midnight UTC, so it is read in UTC. */
const CALENDAR_DAY_ZONE = 'UTC';

/** A date as it reaches the browser. */
export type DateValue = string | number | Date | null | undefined;

/**
 * The ways a date is written. The order of day and month follows the workspace's date format. With the
 * default format and with dd/MM/yyyy:
 *
 * - `full`: "January 5, 2027", "05/01/2027". The format as it is chosen.
 * - `compact`: "Jan 5, 2027", "05/01/2027". For tables and small text.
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
    return this.write(value, this.patterns()[style], this.timeZone());
  }

  /**
   * Formats a calendar day, such as a due date or the start of a campaign: "YYYY-MM-DD", or midnight
   * UTC on that day. It is not a moment, so it is the same day in every time zone.
   */
  public formatDay(value: DateValue, style: DateStyle = 'full'): string {
    return this.write(value, this.patterns()[style], CALENDAR_DAY_ZONE);
  }

  /**
   * Formats a moment with its time and the zone named: "January 5, 2027, 1:00 PM EST".
   * The person may be in another zone than the workspace, so a time never stands without its zone.
   */
  public formatDateTime(value: DateValue, style: DateStyle = 'full'): string {
    return this.withZone(value, `${this.patterns()[style]}, ${TIME_PATTERN}`);
  }

  /** Formats only the time of a moment, with the zone named: "1:00 PM EST". */
  public formatTime(value: DateValue): string {
    return this.withZone(value, TIME_PATTERN);
  }

  private withZone(value: DateValue, pattern: string): string {
    const text = this.write(value, pattern, this.timeZone());
    const date = value == null ? null : new Date(value);
    if (!text || !date || isNaN(date.getTime())) return text;
    return `${text} ${timeZoneShortName(date, this.timeZone())}`;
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
