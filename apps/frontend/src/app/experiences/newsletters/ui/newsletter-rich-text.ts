import { normalizeLinkUrl } from '@uxcommon/components/rich-text-editor/rich-text-extensions';
import DOMPurify from 'dompurify';

import type { EmailBlock } from './newsletter-templates';

/**
 * Paragraph blocks store limited HTML: bold, italic, links and line breaks, nothing else. Headings
 * and button labels stay plain text. Everything here is pure (DOM parsing aside) so the editor, the
 * compiler and the importer share one definition of what a paragraph may contain.
 */

/** The only elements a stored paragraph may contain. `b` and `i` are renamed to these first. */
const PARAGRAPH_TAGS = ['strong', 'em', 'a', 'br'] as const;

/** Elements that start a new line of text. Pasted or imported paragraphs are joined with a blank line. */
const BLOCK_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'blockquote',
  'tr',
  'section',
  'article',
  'pre',
]);

/** Elements whose text is never shown, so it must not end up in a paragraph. */
const HIDDEN_TAGS = new Set(['style', 'script', 'head', 'title', 'template', 'noscript', 'xml']);

/**
 * The merge-field syntax, `{FieldName}` or `{FieldName|fallback}`. The same pattern as the send-time
 * substitution in the backend's newsletter-render.ts, so a token the editor shows is one the server fills in.
 */
export const MERGE_TOKEN_SOURCE = '\\{([a-zA-Z0-9_]+)(?:\\|([^}]*))?\\}';

/** A fresh global regex for merge tokens (global regexes carry state, so never share one). */
export function mergeTokenRegex(): RegExp {
  return new RegExp(MERGE_TOKEN_SOURCE, 'g');
}

/** Escapes text for an HTML text context. Quotes are left alone, so merge-field fallbacks keep them. */
export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Escapes text for a double-quoted HTML attribute, such as an image description or a link address. */
export function escapeHtmlAttribute(text: string): string {
  return escapeHtmlText(text).replace(/"/g, '&quot;');
}

/** An address with an `@`, no scheme and no spaces: what someone types to link an email address. */
const BARE_EMAIL_RE = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

/**
 * The address a link will use, or null when it cannot be used. A bare email address becomes a
 * `mailto:` link; anything else follows the shared editor's rules (`example.org` gets `https://`,
 * only web, email, phone and text-message schemes are allowed).
 */
export function normalizeNewsletterLinkUrl(raw: string): string | null {
  const value = raw.trim();
  if (BARE_EMAIL_RE.test(value)) return `mailto:${value}`;
  return normalizeLinkUrl(value);
}

/**
 * The address written for a button, a linked image or a social icon. The block keeps what the user
 * typed. An address that cannot be used becomes `#`, which the pre-send check reports.
 */
export function blockLinkHref(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  if (value === '' || value === '#') return '#';
  // `{UnsubscribeUrl}` is replaced by a whole address when the email is sent.
  if (value.search(mergeTokenRegex()) === 0) return value;
  return normalizeNewsletterLinkUrl(value) ?? '#';
}

/** Turns an old-format paragraph (plain text, `\n` for a new line) into the stored HTML. */
export function legacyTextToParagraphHtml(text: string): string {
  return escapeHtmlText(text).replace(/\r?\n/g, '<br>');
}

/** True for a paragraph block whose content is still the old plain-text format. */
function isLegacyParagraph(block: EmailBlock): boolean {
  return block.type === 'text' && block.contentFormat !== 'html';
}

/**
 * Returns the block in the current format. An old plain-text paragraph is converted so it shows
 * exactly the same words; every other block is returned unchanged (the same object).
 */
export function upgradeParagraphBlock(block: EmailBlock): EmailBlock {
  if (!isLegacyParagraph(block)) return block;
  return { ...block, content: legacyTextToParagraphHtml(block.content ?? ''), contentFormat: 'html' };
}

/** The sanitized HTML of a paragraph block, whichever format it is stored in. */
export function paragraphBlockHtml(block: EmailBlock): string {
  const content = block.content ?? '';
  return isLegacyParagraph(block) ? legacyTextToParagraphHtml(content) : sanitizeParagraphHtml(content);
}

/** Replaces `el` with its children. */
function unwrap(el: Element): void {
  el.replaceWith(...Array.from(el.childNodes));
}

/** Replaces `el` with a new element named `tag` holding the same children. */
function rename(el: Element, tag: string): void {
  const replacement = el.ownerDocument.createElement(tag);
  replacement.append(...Array.from(el.childNodes));
  el.replaceWith(replacement);
}

/** True when `node` holds no text and no line break, so it adds nothing to the paragraph. */
function isEmpty(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').trim() === '';
  if (node instanceof Element) {
    if (node.tagName.toLowerCase() === 'br') return false;
    return Array.from(node.childNodes).every(isEmpty);
  }
  return true;
}

/**
 * Rewrites the parsed tree into the paragraph shape before DOMPurify sees it: hidden elements go
 * with their text, `b`/`i` become `strong`/`em`, links get a checked address (or lose the link and
 * keep the text), and block elements become line breaks so pasted paragraphs do not run together.
 */
function normalizeTree(root: Element): void {
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (!el.isConnected) continue;
    const tag = el.tagName.toLowerCase();
    if (HIDDEN_TAGS.has(tag) || tag.includes(':')) {
      // Word's <o:p> and other namespaced tags are empty spacers; hidden elements hold no visible text.
      if (HIDDEN_TAGS.has(tag)) el.remove();
      else unwrap(el);
      continue;
    }
    if (tag === 'b') rename(el, 'strong');
    else if (tag === 'i') rename(el, 'em');
    else if (tag === 'a') {
      const href = normalizeNewsletterLinkUrl(el.getAttribute('href') ?? '');
      if (href === null) unwrap(el);
      else {
        for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
        el.setAttribute('href', href);
      }
    }
  }

  // Block elements, innermost first: each becomes its own content, with a blank line before it
  // when something visible precedes it in the paragraph.
  const blocks = Array.from(root.querySelectorAll('*')).filter((el) => BLOCK_TAGS.has(el.tagName.toLowerCase()));
  for (const el of blocks.reverse()) {
    if (isEmpty(el)) {
      el.remove();
      continue;
    }
    const doc = el.ownerDocument;
    if (previousVisibleSibling(el) !== null) el.before(doc.createElement('br'), doc.createElement('br'));
    // Text that follows a block starts on a new line too. A following block has already added its
    // own break (blocks are handled last to first), so a line break next means nothing to add.
    const next = nextVisibleSibling(el);
    const nextTag = next instanceof Element ? next.tagName.toLowerCase() : '';
    if (next !== null && nextTag !== 'br' && !BLOCK_TAGS.has(nextTag)) {
      el.after(doc.createElement('br'), doc.createElement('br'));
    }
    unwrap(el);
  }
}

/** The nearest later sibling that shows something, skipping whitespace-only text. */
function nextVisibleSibling(el: Element): Node | null {
  let node = el.nextSibling;
  while (node !== null && node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() === '') {
    node = node.nextSibling;
  }
  return node;
}

/** The nearest earlier sibling that shows something, skipping whitespace-only text. */
function previousVisibleSibling(el: Element): Node | null {
  let node = el.previousSibling;
  while (node !== null && node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() === '') {
    node = node.previousSibling;
  }
  if (node === null) {
    // First child of an inline wrapper: look past the wrapper.
    const parent = el.parentElement;
    if (parent !== null && !BLOCK_TAGS.has(parent.tagName.toLowerCase()) && parent.tagName !== 'BODY') {
      return previousVisibleSibling(parent);
    }
  }
  return node;
}

/**
 * Reduces any HTML to a stored paragraph: `strong`, `em`, `a href` and `br` only. Other markup is
 * removed and its text kept (pasted Word or web content), link addresses are checked, and the result
 * is stable: sanitizing it again returns the same string. Merge-field tokens pass through unchanged.
 */
export function sanitizeParagraphHtml(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  normalizeTree(doc.body);
  const clean = DOMPurify.sanitize(doc.body.innerHTML, {
    ALLOWED_TAGS: [...PARAGRAPH_TAGS],
    ALLOWED_ATTR: ['href'],
    KEEP_CONTENT: true,
  });
  // Line breaks at either end add nothing in an email; an empty paragraph is ''.
  return clean.replace(/^(?:\s*<br>)+/, '').replace(/(?:<br>\s*)+$/, '');
}

/**
 * True when a paragraph element's content can be stored as a paragraph without losing anything:
 * only text, line breaks, bold, italic and links with a usable address.
 */
export function isImportableParagraph(el: Element): boolean {
  return Array.from(el.childNodes).every((child) => {
    if (child.nodeType === Node.TEXT_NODE) return true;
    if (child.nodeType === Node.COMMENT_NODE) return true;
    if (!(child instanceof Element)) return false;
    const tag = child.tagName.toLowerCase();
    if (tag === 'br') return child.childNodes.length === 0;
    if (tag === 'a' && normalizeNewsletterLinkUrl(child.getAttribute('href') ?? '') === null) return false;
    if (!['strong', 'b', 'em', 'i', 'a'].includes(tag)) return false;
    return isImportableParagraph(child);
  });
}

/** Text of a node for the plain-text part: line breaks kept, links as "text (url)". */
function plainTextOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element)) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  const inner = Array.from(node.childNodes).map(plainTextOf).join('');
  if (tag !== 'a') return inner;
  // Same rule as htmlToPlainText in the backend's newsletter-render.ts: only web addresses are
  // spelled out, and only when the link text is not already the address.
  const href = (node.getAttribute('href') ?? '').trim();
  const text = inner.trim();
  if (!/^https?:\/\//i.test(href) || text === href) return inner || href;
  return text ? `${inner} (${href})` : href;
}

/** The plain-text version of a paragraph block (for the email's text part). */
export function paragraphBlockPlainText(block: EmailBlock): string {
  const html = paragraphBlockHtml(block);
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  return plainTextOf(doc.body).replace(/\u00a0/g, ' ');
}

/** Elements that start and end on their own line in the plain-text part. */
const PLAIN_TEXT_BLOCK_TAGS = new Set([
  ...['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote'],
  ...['table', 'tr', 'section', 'article', 'header', 'footer', 'pre'],
]);

function documentTextOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ');
  if (!(node instanceof Element)) return '';
  const tag = node.tagName.toLowerCase();
  // Hidden preview text (a preheader) is not part of the message people read.
  if (HIDDEN_TAGS.has(tag) || /display\s*:\s*none/i.test(node.getAttribute('style') ?? '')) return '';
  if (tag === 'br') return '\n';
  if (tag === 'img') return node.getAttribute('alt') ?? '';
  const inner = Array.from(node.childNodes).map(documentTextOf).join('');
  if (tag === 'a') {
    // The same rule as plainTextOf above.
    const href = (node.getAttribute('href') ?? '').trim();
    const text = inner.trim();
    if (!/^https?:\/\//i.test(href) || text === href) return inner;
    return text ? `${inner} (${href})` : href;
  }
  if (tag === 'li') return `\n- ${inner.trim()}`;
  if (tag === 'td' || tag === 'th') return `${inner} `;
  return PLAIN_TEXT_BLOCK_TAGS.has(tag) ? `\n\n${inner}\n\n` : inner;
}

/**
 * The plain-text part for a whole HTML email someone wrote by hand. Styles, scripts and the page
 * title are left out: removing tags alone would keep their contents and send them to readers.
 */
export function htmlDocumentPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return documentTextOf(doc.body)
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
