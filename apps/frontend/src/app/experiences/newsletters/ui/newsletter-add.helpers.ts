import { type PreflightBand, type PreflightSeverity, zonedInputText } from '@common';
import type { PcIconNameType } from '@icons/icons.index';

import type { RegularNewsletterPayload, VerifiedDomainEntry } from './newsletter-add.model';

/**
 * Functions the newsletter wizard and its step components share. None of them reads component
 * state: each returns a value worked out from its arguments alone.
 */

/** The status a `communications.verified_domains` entry carries once its DKIM records check out. */
const VERIFIED_DOMAIN_STATUS = 'verified';

/** The stored name of a newsletter saved without a subject. The list and the messages show the same words. */
export const UNTITLED_NEWSLETTER = 'Untitled newsletter';

/** Such a name, also as earlier versions of the composer stored it. */
const PLACEHOLDER_NAMES: readonly string[] = [UNTITLED_NEWSLETTER, 'Unnamed Newsletter', 'Untitled draft'];

/** Said when saving a draft took a scheduled newsletter off the calendar. */
export function scheduleCancelledText(name: string): string {
  return (
    'Its schedule was cancelled, so this newsletter will not be sent. ' +
    `It is saved as the draft "${name}". Schedule or send it when it is ready.`
  );
}

const numberFormatter = new Intl.NumberFormat();

export function formatCount(value: number): string {
  return numberFormatter.format(value);
}

/** "1 person" / "1,312 people" — honest scale for buttons and copy. */
export function peopleLabel(value: number): string {
  return `${formatCount(value)} ${value === 1 ? 'person' : 'people'}`;
}

/**
 * The same label, said as the estimate it is. The wizard's audience count adds list sizes and tag
 * usage without removing people who appear in more than one of them, and subtracts excluded lists in
 * full. It also holds people who are not subscribed. So it is the number of people chosen, and never
 * presented as the number of recipients — the server works that out when the send runs.
 */
export function estimatedPeopleLabel(value: number): string {
  return `about ${peopleLabel(value)}`;
}

/** Said wherever the number of people chosen is shown, because the email may go to far fewer. */
export const ONLY_SUBSCRIBED_TEXT = 'Only people who are subscribed in this newsletter’s campaign receive it';

/** The sentence under the deliverability gauge for each score band. */
export function preflightBandCopy(band: PreflightBand): string {
  switch (band) {
    case 'good':
      return 'Looking good — ready to send';
    case 'fix':
      return 'Fix these before sending';
    default:
      return 'Sending is disabled until you fix the items below';
  }
}

/** The colour class of the deliverability gauge for each score band. */
export function preflightGaugeClass(band: PreflightBand): string {
  switch (band) {
    case 'good':
      return 'text-success';
    case 'fix':
      return 'text-warning';
    default:
      return 'text-error';
  }
}

/** The icon shown beside one deliverability finding. */
export function preflightSeverityIcon(severity: PreflightSeverity): PcIconNameType {
  switch (severity) {
    case 'block':
      return 'x-circle';
    case 'warn':
      return 'exclamation-triangle';
    default:
      return 'information-circle';
  }
}

/** The colour class of the icon shown beside one deliverability finding. */
export function preflightSeverityClass(severity: PreflightSeverity): string {
  switch (severity) {
    case 'block':
      return 'text-error';
    case 'warn':
      return 'text-warning';
    default:
      return 'text-info';
  }
}

/**
 * The addresses the From picker may offer, which is exactly the set the server will accept:
 * an address whose domain is DKIM-verified for this workspace, or the workspace's own pplCRM
 * sending address. A click-verified address on an unverified domain is deliberately left out —
 * the server refuses it at send time (bulk mail has to align with a domain we can sign), so
 * offering it here would only set up a failure later.
 *
 * This list can legitimately be empty (for example a workspace that has verified a domain but
 * no individual address, or one that has verified nothing yet). When it is empty the wizard
 * shows no picker and stores no From address, and the send uses the workspace default.
 */
export function sendableFromAddresses(
  verifiedSenders: string[],
  verifiedDomains: VerifiedDomainEntry[],
  platform: string,
  workspaceDefault: string,
): string[] {
  const verified = new Set(
    verifiedDomains
      .filter((d) => d.status === VERIFIED_DOMAIN_STATUS && d.domain)
      .map((d) => String(d.domain).toLowerCase().trim()),
  );
  const onVerifiedDomain = (email: string): boolean => verified.has(email.toLowerCase().split('@')[1] ?? '');

  const options: string[] = [];
  const add = (email: string): void => {
    if (email && !options.some((o) => o.toLowerCase() === email.toLowerCase())) options.push(email);
  };

  for (const sender of verifiedSenders) {
    if (onVerifiedDomain(sender)) add(sender);
  }
  if (workspaceDefault && (onVerifiedDomain(workspaceDefault) || workspaceDefault === platform)) {
    add(workspaceDefault);
  }
  if (platform) add(platform);
  return options;
}

/** The `YYYY-MM-DD` that a date object of the calendar stands for: such an object is in the browser's time zone. */
export function localDateValue(moment: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

/** Tolerates the shapes drafts have stored: {include, exclude} JSON, a bare array, or null. */
export function parseIdSets(value: unknown): { include: string[]; exclude: string[] } {
  let parsed: unknown = value;
  if (typeof parsed === 'string') {
    if (!parsed.trim()) return { include: [], exclude: [] };
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return { include: [], exclude: [] };
    }
  }
  if (Array.isArray(parsed)) return { include: parsed.map((v) => String(v)), exclude: [] };
  if (parsed && typeof parsed === 'object') {
    const toIds = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)) : []);
    const obj = parsed as Record<string, unknown>;
    return { include: toIds(obj['include']), exclude: toIds(obj['exclude']) };
  }
  return { include: [], exclude: [] };
}

/**
 * The wizard payload after a stored draft row is laid over it. `name` is the row's `name` column
 * as a string, which the caller has already read (it also shows it as the page title). Fields the
 * draft does not carry keep the value already in `p`. `timeZone` is the workspace's: the send time is
 * typed and shown on its clock.
 */
export function payloadFromDraft(
  p: RegularNewsletterPayload,
  row: Record<string, unknown>,
  name: string,
  timeZone: string,
): RegularNewsletterPayload {
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const lists = parseIdSets(row['target_lists']);
  const tags = parseIdSets(row['segments']);
  const rawDate = row['send_date'];
  const sendDate = rawDate instanceof Date && !Number.isNaN(rawDate.getTime()) ? rawDate : null;
  const [sendDay = '', sendTime = ''] = zonedInputText(sendDate, timeZone).split('T');
  return {
    ...p,
    // Drafts saved without a subject fall back to a placeholder name; don't hydrate that back in.
    subject: str(row['subject']) || (PLACEHOLDER_NAMES.includes(name) ? '' : name),
    previewText: str(row['preview_text']),
    // Stored sender identity wins over the workspace default the prefill may already have put here.
    fromName: str(row['from_name']) || p.fromName,
    fromAddress: str(row['from_email']) || p.fromAddress,
    htmlContent: str(row['html_content']),
    plainTextContent: str(row['plain_text_content']),
    includeLists: lists.include,
    excludeLists: lists.exclude,
    includeTags: tags.include,
    excludeTags: tags.exclude,
    timingMode: sendDate ? 'schedule' : p.timingMode,
    scheduledDate: sendDate ? sendDay : p.scheduledDate,
    scheduledTime: sendDate ? sendTime : p.scheduledTime,
  };
}

/** The id of a newsletter the server has just created, or null when the response carries none. */
export function extractId(created: unknown): string | null {
  if (created && typeof created === 'object' && 'id' in created) {
    const id = (created as Record<string, unknown>)['id'];
    return id != null ? String(id) : null;
  }
  return null;
}

/** When a newsletter that the server returned was last changed; undefined when the answer does not say. */
export function lastChangedAt(newsletter: unknown): Date | undefined {
  if (!newsletter || typeof newsletter !== 'object' || !('updated_at' in newsletter)) return undefined;
  return newsletter.updated_at instanceof Date ? newsletter.updated_at : undefined;
}

/** True when the answer to a save says that it took a scheduled newsletter off the calendar. */
export function cancelledSchedule(saved: unknown): boolean {
  return !!saved && typeof saved === 'object' && 'schedule_cancelled' in saved && saved.schedule_cancelled === true;
}

/** The error's own message when it has one, otherwise the fallback sentence. */
export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}
