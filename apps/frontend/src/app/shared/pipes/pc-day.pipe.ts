import { inject, Pipe, PipeTransform } from '@angular/core';

import { DateFormatService, type DateStyle, type DateValue } from '../services/date-format.service';

/**
 * `pcDate` for a calendar day, such as a due date or the start of a campaign: it shows the same day in
 * every time zone. Impure for the same reason as `pcDate`.
 */
@Pipe({
  name: 'pcDay',
  pure: false,
})
export class PcDayPipe implements PipeTransform {
  private readonly dates = inject(DateFormatService);

  public transform(value: DateValue, style?: DateStyle): string {
    return this.dates.formatDay(value, style);
  }
}
