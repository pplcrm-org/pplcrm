import { Injector, signal } from '@angular/core';

import { SettingsService } from '../experiences/settings/services/settings-service';
import { DateFormatService } from '../shared/services/date-format.service';

/** The real date formats for a workspace with this date format and time zone. */
export function workspaceDates(pattern = 'MMMM d, yyyy', timeZone = 'America/Toronto'): DateFormatService {
  const snapshotSignal = signal({ 'appearance.date_format': pattern, 'organization.timezone': timeZone });
  return Injector.create({
    providers: [
      { provide: SettingsService, useValue: { snapshotSignal } },
      { provide: DateFormatService, deps: [] },
    ],
  }).get(DateFormatService);
}
