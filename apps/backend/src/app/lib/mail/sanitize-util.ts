import { BadRequestError } from '../../errors/app-errors';
import { type CleaningCaller, HtmlCleaningThreads } from './html-cleaning-threads';
import { textOnlyVersion } from './html-limits';

let threads = new HtmlCleaningThreads();

/** Tests only: use threads with other limits. Returns the ones used until now, to put them back. */
export function setHtmlCleaningThreadsForTests(replacement: HtmlCleaningThreads): HtmlCleaningThreads {
  const previous = threads;
  threads = replacement;
  return previous;
}

/** Ends the cleaning threads when the process stops. */
export function closeHtmlCleaning(): Promise<void> {
  return threads.close();
}

/** Shown to staff whose own text is over the limits. */
const TOO_COMPLEX_TO_SEND =
  'The formatting of this message is too complex. Paste the text without its formatting, or remove part of it.';

/** The refusal of a text that staff wrote and that cannot be cleaned within the limits. */
export function tooComplexToSend(): BadRequestError {
  return new BadRequestError(TOO_COMPLEX_TO_SEND);
}

/**
 * Clean HTML that is read by staff: a received email, or stored text. HTML that is too large or takes
 * too long to clean comes back as its text, below a line that says so.
 */
export async function sanitizeHtml(html: string | null | undefined, caller: CleaningCaller): Promise<string> {
  if (!html) return '';
  return (await threads.clean('fragment', html, caller)) ?? textOnlyVersion(html);
}

/**
 * Clean HTML that staff wrote in the composer. Refuses what `sanitizeHtml` would reduce to text, so
 * that an email never goes out in another form than the one it was written in.
 */
export async function sanitizeComposedHtml(html: string | null | undefined, caller: CleaningCaller): Promise<string> {
  if (!html) return '';
  const cleaned = await threads.clean('fragment', html, caller);
  if (cleaned === null) throw tooComplexToSend();
  return cleaned;
}

/**
 * Clean the HTML of an outgoing email, which may be a complete document, and keep its styles. The
 * result is a fragment. Null when it cannot be cleaned within the limits.
 */
export async function cleanEmailDocument(
  html: string | null | undefined,
  caller: CleaningCaller,
): Promise<string | null> {
  if (!html) return '';
  return threads.clean('document', html, caller);
}

/** `cleanEmailDocument` that refuses HTML over the limits, like `sanitizeComposedHtml`. */
export async function sanitizeEmailDocument(html: string | null | undefined, caller: CleaningCaller): Promise<string> {
  const cleaned = await cleanEmailDocument(html, caller);
  if (cleaned === null) throw tooComplexToSend();
  return cleaned;
}
