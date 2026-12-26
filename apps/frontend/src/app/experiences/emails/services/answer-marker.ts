import type { ServerEmail } from '../../../../../../../libs/common/src/lib/emails';
import type { EmailType } from '../../../../../../../libs/common/src/lib/models';
import type { EmailAnswerMark } from '../../../../../../../libs/common/src/lib/schemas/emails.schema';
import type { DateFormatService } from '../../../shared/services/date-format.service';

/**
 * The "replied / forwarded" marker: whether an email was answered, by whom and when.
 *
 * A reply is recorded either by the CRM (the sender's id and name) or by the mailbox sync when it
 * finds a reply written in Gmail/Outlook directly (no CRM user: "from the mailbox"). Forwards are
 * recorded only when sent from the CRM.
 */

/** The part of `DateFormatService` a marker needs. */
type MarkerDates = Pick<DateFormatService, 'format' | 'formatDateTime'>;

/** The six marker fields of an email row. */
export type AnswerFields = Pick<
  EmailType,
  'replied_at' | 'replied_by_id' | 'replied_by_name' | 'forwarded_at' | 'forwarded_by_id' | 'forwarded_by_name'
>;

/** What the list row and the header show for one marker. */
export interface AnswerMarker {
  kind: 'reply' | 'forward';
  icon: 'reply' | 'forward';
  /** The list row's tooltip, e.g. "Replied by Sam · Dec 21". */
  tooltip: string;
  /** The open email's header line, e.g. "Sam replied on Dec 21, 3:04 PM EST". */
  line: string;
}

function toDate(value: string | Date | null | undefined): Date | undefined {
  if (value == null) return undefined;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** The marker fields of a server row, normalized (dates as Date, absent as undefined). */
export function answerFieldsOf(row: Pick<ServerEmail, keyof AnswerFields>): AnswerFields {
  return {
    replied_at: toDate(row.replied_at),
    replied_by_id: row.replied_by_id == null ? undefined : String(row.replied_by_id),
    replied_by_name: row.replied_by_name ?? undefined,
    forwarded_at: toDate(row.forwarded_at),
    forwarded_by_id: row.forwarded_by_id == null ? undefined : String(row.forwarded_by_id),
    forwarded_by_name: row.forwarded_by_name ?? undefined,
  };
}

/** The fields to patch onto the original after the send route marked it. */
export function answerPatchOf(mark: EmailAnswerMark): Partial<EmailType> {
  const at = toDate(mark.at) ?? new Date();
  return mark.kind === 'reply'
    ? { replied_at: at, replied_by_id: mark.by_id, replied_by_name: mark.by_name ?? undefined }
    : { forwarded_at: at, forwarded_by_id: mark.by_id, forwarded_by_name: mark.by_name ?? undefined };
}

function markerFor(
  kind: 'reply' | 'forward',
  at: Date,
  byId: string | null | undefined,
  byName: string | null | undefined,
  currentUserId: string | null | undefined,
  dates: MarkerDates,
  now: Date,
): AnswerMarker {
  const verb = kind === 'reply' ? 'replied' : 'forwarded';
  const Verb = kind === 'reply' ? 'Replied' : 'Forwarded';
  // The year only when it is not this one.
  const style = at.getFullYear() === now.getFullYear() ? 'short' : 'compact';
  const short = dates.format(at, style);
  const long = dates.formatDateTime(at, style);
  let tooltip: string;
  let line: string;
  if (byId == null) {
    // Only replies can come from the mailbox; a forward always has its CRM sender.
    tooltip = `${Verb} from the mailbox · ${short}`;
    line = `${Verb} from the mailbox on ${long}`;
  } else if (currentUserId != null && byId === currentUserId) {
    tooltip = `${Verb} by you · ${short}`;
    line = `You ${verb} on ${long}`;
  } else {
    const who = byName?.trim() || 'A teammate';
    tooltip = `${Verb} by ${byName?.trim() || 'a teammate'} · ${short}`;
    line = `${who} ${verb} on ${long}`;
  }
  return { kind, icon: kind, tooltip, line };
}

/**
 * Every marker on the email, reply first. The header shows each as a line; the list row shows
 * the first (a reply wins over a forward).
 */
export function answerMarkers(
  email: AnswerFields,
  currentUserId: string | null | undefined,
  dates: MarkerDates,
  now: Date = new Date(),
): AnswerMarker[] {
  const out: AnswerMarker[] = [];
  const replied = toDate(email.replied_at);
  if (replied)
    out.push(markerFor('reply', replied, email.replied_by_id, email.replied_by_name, currentUserId, dates, now));
  const forwarded = toDate(email.forwarded_at);
  if (forwarded) {
    out.push(
      markerFor('forward', forwarded, email.forwarded_by_id, email.forwarded_by_name, currentUserId, dates, now),
    );
  }
  return out;
}

/**
 * The marker the send route wrote on the original, read from its answer (`answered_original`
 * beside the sent email). Undefined when the send answered nothing or the original was not marked.
 */
export function answeredOriginalOf(sent: unknown): EmailAnswerMark | undefined {
  if (typeof sent !== 'object' || sent === null || !('answered_original' in sent)) return undefined;
  const mark: unknown = sent.answered_original;
  if (typeof mark !== 'object' || mark === null) return undefined;
  if (!('email_id' in mark) || !('kind' in mark) || !('at' in mark) || !('by_id' in mark)) return undefined;
  if (mark.kind !== 'reply' && mark.kind !== 'forward') return undefined;
  const byName = 'by_name' in mark && typeof mark.by_name === 'string' ? mark.by_name : null;
  return {
    email_id: String(mark.email_id),
    kind: mark.kind,
    at: String(mark.at),
    by_id: String(mark.by_id),
    by_name: byName,
  };
}
