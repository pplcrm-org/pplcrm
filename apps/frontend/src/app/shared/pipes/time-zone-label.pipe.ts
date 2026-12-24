import { Pipe, PipeTransform } from '@angular/core';
import { timeZoneShortName } from '@common';

/**
 * The short name of a time zone on the day of `value`, such as "EDT", to stand beside a shown time.
 * Zones without a short name in English give their difference from GMT, such as "GMT+2".
 * Without `timeZone` it is the zone of this device, the one Angular's `date` pipe uses.
 * '' when there is no valid date.
 */
export function timeZoneLabel(value: string | number | Date | null | undefined, timeZone?: string): string {
  if (value == null || value === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return timeZoneShortName(date, timeZone);
}

/** `timeZoneLabel` for templates: `{{ start | date: 'shortTime' }} {{ start | timeZoneLabel }}`. */
@Pipe({ name: 'timeZoneLabel' })
export class TimeZoneLabelPipe implements PipeTransform {
  public transform(value: string | number | Date | null | undefined, timeZone?: string): string {
    return timeZoneLabel(value, timeZone);
  }
}
