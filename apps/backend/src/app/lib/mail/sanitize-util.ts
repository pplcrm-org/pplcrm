import DOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { BadRequestError } from '../../errors/app-errors';
import { runWithinTime } from '../time-limit';
import { isHtmlTooComplex, textOnlyVersion } from './html-limits';

let purify = DOMPurify(new JSDOM('').window);

/**
 * The longest that cleaning one HTML text may take. An ordinary email of 1 MB takes less than half a
 * second. The limits in `isHtmlTooComplex` cannot hold every kind of slow HTML: one unknown element
 * around 20,000 line breaks (78 KB) needs 13 seconds, and twice as many need four times as long.
 */
const MAX_CLEANING_MS = 5_000;

/** The result of cleaning `html` with `clean`, or null when it is over a limit or takes too long. */
function cleanWithinLimits<T>(html: string, clean: () => T): T | null {
  const cleaned = runWithinTime(MAX_CLEANING_MS, () => (isHtmlTooComplex(html) ? null : clean()));
  if (cleaned) return cleaned.value;
  // It was stopped in the middle of its work, so it is not used again.
  purify = DOMPurify(new JSDOM('').window);
  return null;
}

/** Shown to staff whose own text is over the limits. */
const TOO_COMPLEX_TO_SEND =
  'The formatting of this message is too complex. Paste the text without its formatting, or remove part of it.';

/**
 * Clean HTML that is read by staff: a received email, or stored text. HTML whose cleaning would hold up
 * every other request (see `cleanWithinLimits`) comes back as its text, below a line that says so.
 */
export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return '';
  return cleanWithinLimits(html, () => purify.sanitize(html)) ?? textOnlyVersion(html);
}

/**
 * Clean HTML that staff wrote in the composer. Refuses what `sanitizeHtml` would reduce to text, so
 * that an email never goes out in another form than the one it was written in.
 */
export function sanitizeComposedHtml(html: string | null | undefined): string {
  if (!html) return '';
  const cleaned = cleanWithinLimits(html, () => purify.sanitize(html));
  if (cleaned === null) throw new BadRequestError(TOO_COMPLEX_TO_SEND);
  return cleaned;
}

/**
 * Clean the HTML of an outgoing email, which may be a complete document. `sanitizeHtml` drops the
 * head and the body element, and a stylesheet with them. This keeps the style elements of the head
 * and the body's own style, and returns a fragment: the styles, then the content. Refuses HTML over
 * the limits, like `sanitizeComposedHtml`.
 */
export function sanitizeEmailDocument(html: string | null | undefined): string {
  if (!html) return '';
  const cleaned = cleanWithinLimits(html, () => cleanDocument(html));
  if (cleaned === null) throw new BadRequestError(TOO_COMPLEX_TO_SEND);
  return cleaned;
}

function cleanDocument(html: string): string {
  const root = purify.sanitize(html, { WHOLE_DOCUMENT: true, RETURN_DOM: true, FORBID_TAGS: ['title'] });
  const body = root?.querySelector('body');
  if (!root || !body) return '';
  const styles = Array.from(root.querySelectorAll('head style'), (style) => style.outerHTML).join('');
  const bodyStyle = body.getAttribute('style');
  if (!bodyStyle) return styles + body.innerHTML;
  const wrapper = body.ownerDocument.createElement('div');
  wrapper.setAttribute('style', bodyStyle);
  wrapper.innerHTML = body.innerHTML;
  return styles + wrapper.outerHTML;
}
