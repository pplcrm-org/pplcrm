import { computed, inject, Service } from '@angular/core';
import { timeZoneShortName, workspaceTimeZone } from '@common';

import { SettingsService } from '../../experiences/settings/services/settings-service';
import { formatInZone } from '../format-in-zone';

const DEFAULT_DATE_FORMAT = 'MMMM d, yyyy';
const TIME_SUFFIX = ', h:mm a';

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

  /** The workspace's IANA zone, falling back to the project default. */
  public readonly timeZone = computed<string>(() =>
    workspaceTimeZone(this.settings.snapshotSignal()['organization.timezone']),
  );

  /**
   * Formats a date value with the tenant's configured pattern. Returns an empty string for nullish or
   * unparseable input so callers can render their own placeholder.
   */
  public format(value: string | number | Date | null | undefined, pattern?: string): string {
    if (value === null || value === undefined || value === '') return '';
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return String(value);
    try {
      return formatInZone(date, pattern ?? this.pattern(), this.timeZone());
    } catch {
      return String(value);
    }
  }

  /**
   * Formats the moment something starts or ends, with the zone named: "January 5, 2027, 1:00 PM EST".
   * The person may be in another zone than the workspace, so a time never stands without its zone.
   */
  public formatDateTime(value: string | number | Date | null | undefined, pattern = this.pattern()): string {
    const text = this.format(value, pattern + TIME_SUFFIX);
    const date = value == null ? null : new Date(value);
    if (!text || !date || isNaN(date.getTime())) return text;
    return `${text} ${timeZoneShortName(date, this.timeZone())}`;
  }
}
