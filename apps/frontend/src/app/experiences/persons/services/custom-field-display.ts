import { type CustomField, customFieldText } from '@common';

import type { DateFormatService } from '../../../shared/services/date-format.service';

/** A stored value as people read it: a date in the workspace's format, "Yes" or "No", otherwise as stored. */
export function customFieldDisplay(
  field: CustomField,
  value: unknown,
  dates: Pick<DateFormatService, 'formatDay'>,
): string {
  const text = customFieldText(value);
  return field.field_type === 'date' ? dates.formatDay(text) : text;
}
