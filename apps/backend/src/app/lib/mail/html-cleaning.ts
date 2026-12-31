import DOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import { isHtmlTooComplex } from './html-limits';

/**
 * The cleaning itself. It keeps its thread busy until it is done, for seconds with some HTML, so only
 * `html-cleaning.worker.ts` imports this file. Everything else asks `sanitize-util.ts`.
 */

/** `fragment` is the inside of a page. `document` is an email that may have a head and a body element. */
export type CleaningMode = 'fragment' | 'document';

const purify = DOMPurify(new JSDOM('').window);

/** The cleaned HTML, or null when it is over the limits of `isHtmlTooComplex`. */
export function cleanHtml(mode: CleaningMode, html: string): string | null {
  if (isHtmlTooComplex(html)) return null;
  return mode === 'document' ? cleanDocument(html) : purify.sanitize(html);
}

/**
 * Cleaning as a fragment drops the head and the body element, and a stylesheet with them. This keeps
 * the style elements of the head and the body's own style, and returns a fragment: the styles, then
 * the content.
 */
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
