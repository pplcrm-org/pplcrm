import { inject, Pipe, PipeTransform } from '@angular/core';

import { DateFormatService, type DateStyle, type DateValue } from '../services/date-format.service';

/**
 * Formats a moment with the workspace's date format, on the workspace's clock:
 * `{{ row.created_at | pcDate: 'compact' }}`. The styles are described at `DateStyle`.
 * Impure so it reflects setting changes (via the settings snapshot signal) without a reload.
 */
@Pipe({
  name: 'pcDate',
  standalone: true,
  pure: false,
})
export class PcDatePipe implements PipeTransform {
  private readonly dates = inject(DateFormatService);

  public transform(value: DateValue, style?: DateStyle): string {
    return this.dates.format(value, style);
  }
}
