import { taskDetailsHtml } from '@common';

/** Longest text the task list and board show for a description. */
const MAX_LINE_LENGTH = 80;

/** Elements that put the text after them on a new line. */
const LINE_BREAKING_ELEMENTS = 'p, div, br, li, ul, ol, blockquote, pre, h1, h2, h3, h4, h5, h6, tr';

/**
 * The first line of a task description as plain text, or null when it has no text.
 *
 * Descriptions are HTML from the rich-text editor, or plain text.
 * The document DOMParser returns runs no scripts and loads no images.
 */
export function taskDetailsLine(details: string | null | undefined): string | null {
  if (!details) return null;
  const body = new DOMParser().parseFromString(taskDetailsHtml(details), 'text/html').body;
  for (const element of body.querySelectorAll(LINE_BREAKING_ELEMENTS)) {
    element.before('\n');
    element.after('\n');
  }
  const line = (body.textContent ?? '')
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part !== '');
  if (!line) return null;
  return line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line;
}
