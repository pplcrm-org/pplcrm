import { escapeHtml } from './utils';

/**
 * How HTML from the rich text editor starts. The character after the name is checked, so that text such as
 * `<a@example.org>` is not taken for a link.
 */
const STARTS_WITH_ELEMENT =
  /^\s*<(?:p|h[1-6]|[uo]l|li|blockquote|pre|div|table|hr|br|img|iframe|figure|span|strong|b|em|i|u|s|a|code|script|style)(?=[\s/>])/i;

/**
 * A task description as HTML, before it is cleaned.
 *
 * The editor on the task page and the one in the inbox's task form store HTML. The New task page, an import,
 * an automation and a volunteer's report from the door store plain text. Plain text read as HTML loses its line
 * breaks and everything between angle brackets, so it is escaped and its lines are kept.
 */
export function taskDetailsHtml(details: string | null | undefined): string {
  const text = details?.trim();
  if (!text) return '';
  if (STARTS_WITH_ELEMENT.test(text)) return text;
  return escapeHtml(text.replace(/\r\n?/g, '\n'))
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`)
    .join('');
}
