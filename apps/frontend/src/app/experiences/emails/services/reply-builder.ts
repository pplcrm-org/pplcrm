import DOMPurify from 'dompurify';
import { escapeHtml } from '@common';
import type { DateFormatService } from '../../../shared/services/date-format.service';

/** The part of `DateFormatService` a quoted message needs. */
type QuoteDates = Pick<DateFormatService, 'formatDateTimeForRecord'>;

/** Finds the email addresses in a header value such as `"Ada" <ada@example.org>, bob@example.org`. */
const ADDRESS_PATTERN = /[^\s<>,;"']+@[^\s<>,;"']+/g;

/** What the compose window needs from the message being answered or forwarded. */
export interface OriginalMessage {
  ccList: string[];
  date: Date | null;
  fromEmail: string | null;
  fromName: string | null;
  /** The message body as stored. It is sanitized before it goes into the editor. */
  html: string;
  /** The Reply-To header value, if the message had one. */
  replyTo: string | null;
  subject: string | null;
  toList: string[];
}

/** The address part of every entry in a header value; empty when there is none. */
export function extractAddresses(value: string | null | undefined): string[] {
  return (value ?? '').match(ADDRESS_PATTERN) ?? [];
}

/**
 * Reads one header from the stored `headers_json`. Header names are compared without case, and a
 * header stored as a list of values gives its first value.
 */
export function readHeader(headers: unknown, name: string): string | null {
  if (typeof headers !== 'object' || headers === null) return null;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  }
  return null;
}

/** "Re: subject" or "Fwd: subject", without stacking the prefix and without "undefined". */
export function prefixedSubject(prefix: 'Re:' | 'Fwd:', subject: string | null | undefined): string {
  const base = (subject ?? '').trim();
  if (!base) return prefix;
  return base.toLowerCase().startsWith(prefix.toLowerCase()) ? base : `${prefix} ${base}`;
}

/** Who a reply goes to: the Reply-To addresses when the message has them, otherwise the sender. */
export function replyTargets(original: Pick<OriginalMessage, 'fromEmail' | 'replyTo'>): string[] {
  const replyTo = extractAddresses(original.replyTo);
  if (replyTo.length) return replyTo;
  return original.fromEmail ? [original.fromEmail] : [];
}

/**
 * The recipients of a reply to everyone: To holds the reply target and the original To list, Cc
 * the original Cc list. Each address appears once, and `ownAddresses` (the signed-in user and the
 * connected mailboxes) are left out, so the campaign does not email itself.
 */
export function replyAllRecipients(
  original: OriginalMessage,
  ownAddresses: readonly string[],
): { cc: string[]; to: string[] } {
  const own = new Set(ownAddresses.map((a) => a.toLowerCase()));
  const seen = new Set<string>();
  const keep = (address: string): boolean => {
    const key = address.toLowerCase();
    if (!key || own.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const to = [...replyTargets(original), ...original.toList.flatMap((a) => extractAddresses(a))].filter(keep);
  const cc = original.ccList.flatMap((a) => extractAddresses(a)).filter(keep);
  return { to, cc };
}

/**
 * The original body made safe to put in the editor. Scripts, styles, forms and frames go, and so
 * do images: a remote image in a quote would load in the writer's browser (a sender's tracking
 * pixel sees it) and would be sent on to every recipient. The text and its formatting stay.
 */
export function sanitizeQuotedHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: [
      'img',
      'style',
      'script',
      'iframe',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'svg',
      'math',
      'link',
      'meta',
    ],
    FORBID_ATTR: ['style', 'srcset'],
  });
}

/** "Jan 5, 2027, 1:00 PM EST": the zone is named because the reader can be anywhere. */
function formatDate(date: Date | null, dates: QuoteDates): string {
  if (!date || Number.isNaN(date.getTime())) return 'an unknown date';
  return dates.formatDateTimeForRecord(date, 'compact');
}

function senderLabel(original: Pick<OriginalMessage, 'fromEmail' | 'fromName'>): string {
  if (original.fromName && original.fromEmail) return `${original.fromName} <${original.fromEmail}>`;
  return original.fromName || original.fromEmail || 'the sender';
}

/** The editor content for a reply: an empty line to write on, then the original, quoted. */
export function buildReplyBody(original: OriginalMessage, dates: QuoteDates): string {
  const intro = `On ${formatDate(original.date, dates)}, ${senderLabel(original)} wrote:`;
  return `<p></p><p>${escapeHtml(intro)}</p><blockquote>${sanitizeQuotedHtml(original.html)}</blockquote>`;
}

/** The editor content for a forward: an empty line to write on, then the original with its headers. */
export function buildForwardBody(original: OriginalMessage, dates: QuoteDates): string {
  const lines = [
    '---------- Forwarded message ----------',
    `From: ${senderLabel(original)}`,
    `Date: ${formatDate(original.date, dates)}`,
    `Subject: ${original.subject ?? ''}`,
    `To: ${original.toList.join(', ')}`,
    ...(original.ccList.length ? [`Cc: ${original.ccList.join(', ')}`] : []),
  ];
  return (
    `<p></p><p>${lines.map(escapeHtml).join('<br>')}</p>` +
    `<blockquote>${sanitizeQuotedHtml(original.html)}</blockquote>`
  );
}
