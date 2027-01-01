/** Bell `type` of "a volunteer verified and waits for approval". The toast shows the live number waiting. */
export const VOLUNTEER_APPROVAL_NOTICE = 'volunteer_approval';
/** Bell `type` of a volunteer link that turns new people away. */
export const VOLUNTEER_LINK_FULL_NOTICE = 'volunteer_link_full';

/**
 * Bell types that are also shown as a toast. A type belongs here when somebody is blocked, or something
 * has stopped, until the reader acts. News about finished or assigned work stays in the bell only: a toast
 * for everything teaches people to ignore toasts.
 */
export const URGENT_NOTIFICATION_TYPES: readonly string[] = [
  VOLUNTEER_APPROVAL_NOTICE,
  VOLUNTEER_LINK_FULL_NOTICE,
  // A mailbox to reconnect, a scheduled newsletter that did not go out, a webhook that was switched off.
  'warning',
  // lib/mail/pause-notifications.ts
  'sending_paused',
  'newsletter_paused',
  'newsletter_not_sent',
  // Sign-up sheet entries that are not responses until someone accepts them.
  'stall_entries_held',
];

export function isUrgentNotification(type: string): boolean {
  return URGENT_NOTIFICATION_TYPES.includes(type);
}
