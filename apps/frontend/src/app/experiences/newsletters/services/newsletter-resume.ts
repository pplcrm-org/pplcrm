import type { BaseDialogOptions } from '@uxcommon/components/confirm-dialog.service';

/** The two stored figures that say how far a paused send got. */
interface PausedSendProgress {
  total_recipients: number;
  send_offset?: number | null;
}

const numberFormatter = new Intl.NumberFormat();

/**
 * How many people a paused newsletter still has to mail.
 *
 * Counted from `send_offset`, the position a resume starts from. `delivered_count` is not usable:
 * the email provider's delivery reports overwrite it, and it leaves out people who were skipped
 * because their delivery could not be confirmed, whom a resume does not mail either.
 *
 * The audience is read again when the send resumes, so this is an estimate and is worded "about".
 */
export function peopleLeftToMail(newsletter: PausedSendProgress): number {
  return Math.max(0, newsletter.total_recipients - (newsletter.send_offset ?? 0));
}

/** "about 1,200 people" / "about 1 person". */
export function aboutPeople(count: number): string {
  return `about ${numberFormatter.format(count)} ${count === 1 ? 'person' : 'people'}`;
}

/** The confirmation shown before a paused newsletter is resumed, on the list and on its own page. */
export function resumeSendingDialog(name: string, peopleLeft: number): BaseDialogOptions {
  const whatHappens =
    peopleLeft > 0
      ? `Sending starts again right away. There ${peopleLeft === 1 ? 'is' : 'are'} ${aboutPeople(peopleLeft)} left to mail. ` +
        'People who were already mailed are not mailed again. ' +
        'Anyone whose delivery could not be confirmed is skipped too, so that nobody gets it twice. ' +
        'Sending cannot be undone.'
      : 'Nobody appears to be left to mail. Resuming finishes the send and marks the newsletter as sent. ' +
        'People who were already mailed are not mailed again.';
  return {
    title: `Resume sending "${name}"?`,
    message: whatHappens,
    variant: 'danger',
    confirmText: 'Resume sending',
    cancelText: 'Cancel',
  };
}
