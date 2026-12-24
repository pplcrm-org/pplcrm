import DOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';

const window = new JSDOM('').window;
const purify = DOMPurify(window);

export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return '';
  return purify.sanitize(html);
}

/**
 * Clean the HTML of an outgoing email, which may be a complete document. `sanitizeHtml` drops the
 * head and the body element, and a stylesheet with them. This keeps the style elements of the head
 * and the body's own style, and returns a fragment: the styles, then the content.
 */
export function sanitizeEmailDocument(html: string | null | undefined): string {
  if (!html) return '';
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
