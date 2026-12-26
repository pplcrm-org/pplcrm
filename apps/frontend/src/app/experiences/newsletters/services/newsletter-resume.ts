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

export function remainingAudienceSentence(count: number): string {
  return count > 0
    ? `About ${numberFormatter.format(count)} ${count === 1 ? 'person is' : 'people are'} left.`
    : 'No recipients appear to be left.';
}

/** The confirmation shown before a paused newsletter is resumed, on the list and on its own page. */
export function resumeSendingDialog(name: string, peopleLeft: number): BaseDialogOptions {
  const estimate = remainingAudienceSentence(peopleLeft);
  const finish = peopleLeft === 0 ? ' We’ll check the audience again and finish the send.' : '';
  const whatHappens = `${estimate}${finish} We’ll skip anyone we’ve already emailed and anyone whose delivery we couldn’t confirm. You can’t undo this send.`;
  return {
    title: `Resume sending "${name}"?`,
    message: whatHappens,
    variant: 'danger',
    confirmText: 'Resume sending',
    cancelText: 'Cancel',
  };
}

/** How often a page reads a newsletter again while it is being sent. */
export const SENDING_RELOAD_MS = 7000;

/** True from the moment the send is queued until it is finished or paused. */
export function isBeingSent(status: string | undefined): boolean {
  return status === 'queuing' || status === 'sending';
}
