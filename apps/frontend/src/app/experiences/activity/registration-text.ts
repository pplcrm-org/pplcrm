/**
 * The words before and after the guest's name in an activity row about an event registration, e.g.
 * "checked in" and "at Town hall". Rows from before the names were stored say "an event".
 */
export function registrationText(
  activity: string,
  metadata: Readonly<Record<string, unknown>>,
): { before: string; after: string } {
  const event = typeof metadata['event_name'] === 'string' ? metadata['event_name'] : 'an event';
  if (activity === 'assign') return { before: 'registered', after: `for ${event}` };
  if (activity === 'delete') return { before: 'removed', after: `from ${event}` };
  if (metadata['registered_again']) return { before: 'registered', after: `again for ${event}` };
  switch (metadata['status']) {
    case 'attended':
      return { before: 'checked in', after: `at ${event}` };
    case 'no_show':
      return { before: 'marked', after: `as a no-show at ${event}` };
    case 'cancelled':
      return { before: 'cancelled the registration of', after: `for ${event}` };
    case 'registered':
      return { before: 'changed', after: `back to registered for ${event}` };
    default:
      return { before: 'updated the registration of', after: `for ${event}` };
  }
}
