/** The recorded changes that are the start or end of an event or shift, shown on the workspace's clock. */
const EVENT_TIME_FIELDS: readonly string[] = ['start_time', 'end_time'];

export function isEventTimeField(field: string): boolean {
  return EVENT_TIME_FIELDS.includes(field);
}
