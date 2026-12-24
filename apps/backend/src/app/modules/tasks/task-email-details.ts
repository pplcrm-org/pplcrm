import { taskDetailsHtml } from '@common';

import { type TrustedHtml, trustedHtml } from '../../lib/html-escape';
import { htmlToPlainText } from '../../lib/mail/newsletter-render';
import { sanitizeHtml } from '../../lib/mail/sanitize-util';

/** What an assignment email shows when the task has no description. */
export const NO_TASK_DETAILS = 'None';

/** A task description in the two forms an assignment email needs. */
export interface TaskEmailDetails {
  /** Cleaned description markup, ready to interpolate into the `html` template. */
  html: TrustedHtml;
  /** The description as plain text, for the text/plain part. */
  text: string;
}

/**
 * Prepares a task's `details` (HTML from the rich-text editor, or plain text) for the task
 * assignment emails.
 *
 * The HTML is cleaned with DOMPurify before it is marked trusted, so `trustedHtml` only
 * ever receives sanitized output — never the stored value. The plain-text form is derived
 * from that same cleaned markup. A description that is empty, or that is empty once
 * cleaned (an empty editor paragraph, or only a script), becomes {@link NO_TASK_DETAILS}.
 */
export function taskEmailDetails(details: string | null | undefined): TaskEmailDetails {
  const cleaned = sanitizeHtml(taskDetailsHtml(details));
  const text = htmlToPlainText(cleaned);
  if (!text) return { html: trustedHtml(NO_TASK_DETAILS), text: NO_TASK_DETAILS };
  return { html: trustedHtml(cleaned), text };
}
