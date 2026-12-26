/** The recorded changes that are the start or end of an event or shift, shown on the workspace's clock. */
const EVENT_TIME_FIELDS: readonly string[] = ['start_time', 'end_time'];

export function isEventTimeField(field: string): boolean {
  return EVENT_TIME_FIELDS.includes(field);
}

/** The recorded changes that are a calendar day and not a moment: the same day in every time zone. */
const CALENDAR_DAY_FIELDS: readonly string[] = ['due_at'];

export function isCalendarDayField(field: string): boolean {
  return CALENDAR_DAY_FIELDS.includes(field);
}
