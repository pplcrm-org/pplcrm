import { inject, Pipe, PipeTransform } from '@angular/core';

import { DateFormatService, type DateStyle, type DateValue } from '../services/date-format.service';

/**
 * `pcDate` for a moment in the day: the workspace's date format, the time on the workspace's clock and
 * the name of its zone, such as "January 5, 2027, 1:00 PM EST". Impure for the same reason as `pcDate`.
 */
@Pipe({
  name: 'pcDateTime',
  pure: false,
})
export class PcDateTimePipe implements PipeTransform {
  private readonly dates = inject(DateFormatService);

  public transform(value: DateValue, style?: DateStyle): string {
    return this.dates.formatDateTime(value, style);
  }
}
