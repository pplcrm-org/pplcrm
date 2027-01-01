import { GIVING_PAGE_URL_FIELD } from '../../../../../../libs/common/src';
import { escapeHtml } from '../html-escape';
import {
  NO_CLICK_TRACKING,
  type RenderOptions,
  finishNewsletterHtml,
  htmlToPlainText,
  isUnsubscribeUrlField,
  mergeFieldValue,
  singleLine,
} from './newsletter-render';

/**
 * Builds the content of one automation email. The recipient's name may have been typed by anyone who
 * submitted a public form, together with any recipient address, so it is never trusted as markup.
 */

interface MergePerson {
  email: string;
  first_name: string | null;
  last_name: string | null;
  mobile?: string | null;
  home_phone?: string | null;
  /** The recipient's own unsubscribe link, for `{UnsubscribeUrl}`. */
  unsubscribeUrl?: string;
  /** The recipient's own giving page, for `{GivingPageUrl}`. */
  givingPageUrl?: string;
}

/** Whether an email needs the recipient's own giving page link, which has to be made for it. */
export function asksForGivingPage(step: { html_content: string | null; plain_text_content: string | null }): boolean {
  return [step.html_content, step.plain_text_content].some((part) => part != null && GIVING_PAGE_RE.test(part));
}

/**
 * Two spellings: `{{first_name}}`, used by the ready-made automations, and the editor's
 * `{FirstName|fallback}`, which means the same here as in a newsletter.
 */
const MERGE_TOKEN_RE = /\{\{(first_name|last_name)\}\}|(?<!\{)\{([a-zA-Z0-9_]+)(?:\|([^{}]*))?\}(?!\})/g;

const GIVING_PAGE_RE = new RegExp(`\\{${GIVING_PAGE_URL_FIELD}(?:\\||\\})`, 'i');

// Both run on the sanitizer's output only. It writes every attribute in double quotes and every
// literal `<` in text as `&lt;`, which is what makes these two patterns sufficient.
const TAG_OR_TEXT_RE = /<[^"<>]*(?:"[^"]*"[^"<>]*)*>|[^<]+/g;
const ATTRIBUTE_RE = /([^\s"=<>/]+)="([^"]*)"/g;

/**
 * Attributes where HTML escaping is not enough: a name could add a scheme, a path, a query
 * parameter or a style rule. Percent-encoding leaves none of the characters those need.
 */
const ENCODED_ATTRIBUTES = new Set(['action', 'background', 'cite', 'href', 'poster', 'src', 'srcset', 'style']);

function fillTokens(content: string, person: MergePerson, encode: (value: string) => string): string {
  // One pass, so a name that itself contains a token is not filled in again.
  return content.replace(
    MERGE_TOKEN_RE,
    (_token, older: string | undefined, field: string | undefined, fallback: string | undefined) => {
      if (older === 'first_name') return encode(person.first_name || 'there');
      if (older === 'last_name') return encode(person.last_name || '');
      // Not typed by anyone, and encoding a complete address for an href would break the link.
      if (field?.toLowerCase() === GIVING_PAGE_URL_FIELD.toLowerCase()) return person.givingPageUrl ?? fallback ?? '';
      const value = mergeFieldValue(field ?? '', {
        email: person.email,
        firstName: person.first_name,
        lastName: person.last_name,
        phone: person.mobile || person.home_phone,
        unsubscribeUrl: person.unsubscribeUrl,
      });
      // Not typed by anyone, and encoding a complete address for an href would break the link.
      if (value && isUnsubscribeUrlField(field ?? '')) return value;
      // The fallback is the author's own text, which the sanitizer has already escaped.
      return value ? encode(value) : (fallback ?? '');
    },
  );
}

/** Fill in plain text (the subject and the text part). Line breaks in a value become spaces. */
export function fillTextTokens(content: string, person: MergePerson): string {
  return fillTokens(content, person, singleLine);
}

/** Used for an email stored without a subject, and for one whose subject is empty once it is filled in. */
const DEFAULT_SUBJECT = 'Automated message';

/** The subject for one recipient. Never empty, because the mail provider refuses an empty subject. */
export function automationSubject(subject: string | null, person: MergePerson): string {
  return fillTextTokens(subject ?? '', person).trim() || DEFAULT_SUBJECT;
}

/**
 * Finish the cleaned HTML exactly as a newsletter is finished, then fill in the tokens. The order
 * matters: the tokens are placed into markup whose structure is already known. `cleaned` is the
 * author's HTML after `sanitizeEmailDocument`.
 */
export function renderAutomationHtml(cleaned: string, person: MergePerson, options: RenderOptions): string {
  // Each piece is filled in once, so a value that itself contains a token stays as it was typed.
  return finishNewsletterHtml(cleaned, options).replace(TAG_OR_TEXT_RE, (piece) => {
    if (!piece.startsWith('<')) return fillTokens(piece, person, escapeHtml);
    return piece.replace(ATTRIBUTE_RE, (_match, name: string, value: string) => {
      const encode = ENCODED_ATTRIBUTES.has(name.toLowerCase()) ? encodeURIComponent : escapeHtml;
      return `${name}="${fillTokens(value, person, encode)}"`;
    });
  });
}

/**
 * The two parts of one automation email. Each is made from the other when the step has only one, so
 * that no recipient gets a part that holds nothing but the footer. `cleanedHtml` is the step's HTML
 * after `sanitizeEmailDocument`; it is the same for every recipient, and cleaning can take seconds.
 */
export function renderAutomationParts(
  step: { cleanedHtml: string; plain_text_content: string | null; preview_text: string | null },
  person: MergePerson,
  baseUrl: string,
): { html: string; text: string } {
  const html = step.cleanedHtml
    ? renderAutomationHtml(step.cleanedHtml, person, { baseUrl, previewText: step.preview_text })
    : '';
  const text = step.plain_text_content ? fillTextTokens(step.plain_text_content, person) : '';
  return {
    html: html.trim() ? html : escapeHtml(text).replace(/\r?\n/g, '<br>'),
    text: text.trim() ? text : htmlToPlainText(html),
  };
}

/**
 * Mandatory automation-email footer, appended server-side so it cannot be omitted: org address,
 * tenant disclaimer, and the per-recipient unsubscribe link (CAN-SPAM/CASL).
 */
export function buildAutomationFooter(
  unsubscribeUrl: string,
  address?: string,
  disclaimer?: string,
): { html: string; text: string } {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const htmlParts: string[] = [];
  const textParts: string[] = [];

  const addr = (address || '').trim();
  if (addr) {
    htmlParts.push(`<div>${esc(addr).replace(/\n/g, '<br>')}</div>`);
    textParts.push(addr);
  }

  const disc = (disclaimer || '').trim();
  if (disc) {
    htmlParts.push(`<div>${esc(disc).replace(/\n/g, '<br>')}</div>`);
    textParts.push(disc);
  }

  htmlParts.push(`<div><a ${NO_CLICK_TRACKING} href="${esc(unsubscribeUrl)}">Unsubscribe</a></div>`);
  textParts.push(`Unsubscribe: ${unsubscribeUrl}`);

  const html = `<hr style="margin-top:24px"><div style="font-size:12px;color:#888;margin-top:8px">${htmlParts.join('')}</div>`;
  const text = `\n\n----\n${textParts.join('\n')}`;

  return { html, text };
}
