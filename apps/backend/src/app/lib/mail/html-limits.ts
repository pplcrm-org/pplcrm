import { type DefaultTreeAdapterMap, type TreeAdapter, defaultTreeAdapter, parse } from 'parse5';
import { escapeHtml } from '../html-escape';

/**
 * How deep the elements of an email may be nested. Cleaning needs time that grows with the square of
 * the depth: 20,000 nested elements (98 KB) took 9 to 16 seconds and 60,000 took 150. Browsers do not
 * nest deeper than this either.
 */
export const MAX_HTML_DEPTH = 512;

/**
 * How many elements, texts, comments and attributes an email may have in total. A short text can
 * make very many: formatting that is never closed is repeated in every following paragraph. An
 * email of 1 MB made of table cells has about 100,000.
 */
export const MAX_HTML_PARTS = 150_000;

/** How many attributes one element may have. Removing them needs time that grows with the square. */
export const MAX_HTML_ATTRIBUTES = 500;

/** Shown above the text of a received email whose layout is over one of the limits. */
export const TOO_COMPLEX_NOTICE = 'The layout of this email is too complex to show. Only its text is shown here.';

/** Ends the count as soon as a limit is passed. */
class HtmlLimitReached extends Error {
  public override readonly name = 'HtmlLimitReached';
}

/** The ordinary tree builder, which stops with {@link HtmlLimitReached} when a limit is passed. */
function limitedAdapter(): TreeAdapter<DefaultTreeAdapterMap> {
  let depth = 0;
  let parts = 0;
  const count = (added: number): void => {
    parts += added;
    if (parts > MAX_HTML_PARTS) throw new HtmlLimitReached();
  };
  const checkAttributes = (attributes: number): void => {
    if (attributes > MAX_HTML_ATTRIBUTES) throw new HtmlLimitReached();
  };
  return {
    ...defaultTreeAdapter,
    createElement(tagName, namespaceURI, attrs) {
      checkAttributes(attrs.length);
      count(1 + attrs.length);
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    createCommentNode(data) {
      count(1);
      return defaultTreeAdapter.createCommentNode(data);
    },
    // Called for every word. Only a text that begins a new node counts.
    insertText(parentNode, text) {
      const last = parentNode.childNodes.at(-1);
      if (!last || !defaultTreeAdapter.isTextNode(last)) count(1);
      defaultTreeAdapter.insertText(parentNode, text);
    },
    insertTextBefore(parentNode, text, referenceNode) {
      count(1);
      defaultTreeAdapter.insertTextBefore(parentNode, text, referenceNode);
    },
    // A repeated <body> or <html> tag adds its attributes to the first one.
    adoptAttributes(recipient, attrs) {
      count(attrs.length);
      defaultTreeAdapter.adoptAttributes(recipient, attrs);
      checkAttributes(recipient.attrs.length);
    },
    onItemPush() {
      depth++;
      if (depth > MAX_HTML_DEPTH) throw new HtmlLimitReached();
    },
    onItemPop() {
      depth--;
    },
  };
}

/**
 * Whether cleaning this HTML could take so long that nothing else is answered meanwhile. The API,
 * the health checks and all jobs share one thread, and the text comes from anybody who sends an email.
 *
 * It is read here by the parser that the cleaning uses, so the elements counted are the ones the
 * cleaning would get, also where tags are missing or in the wrong order.
 */
export function isHtmlTooComplex(html: string): boolean {
  try {
    parse(html, { treeAdapter: limitedAdapter(), scriptingEnabled: false });
    return false;
  } catch (err) {
    if (err instanceof HtmlLimitReached) return true;
    throw err;
  }
}

/** Elements whose content is not text for the reader. */
const HIDDEN_ELEMENTS = new Set(['script', 'style', 'title', 'template', 'noscript']);
/** Elements that begin on a new line. */
const LINE_ELEMENTS = new Set(
  'address article blockquote br dd div dt footer h1 h2 h3 h4 h5 h6 header hr li ol p pre section table tr ul'.split(
    ' ',
  ),
);
const TAG_NAME = /^\/?([a-z][a-z0-9]*)/i;
/** No tag name is longer than this in {@link HIDDEN_ELEMENTS} or {@link LINE_ELEMENTS}. */
const TAG_NAME_WINDOW = 16;

function decodeEntities(text: string): string {
  return (
    text
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#0?39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      // last, so "&amp;lt;" becomes "&lt;" and not "<"
      .replace(/&amp;/gi, '&')
  );
}

/** The text of any HTML, read once from start to end. For HTML that must not be given to the parser. */
function textOf(html: string): string {
  // Only A to Z: some other letters become two when they are made lowercase, which moves the positions.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const out: string[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (open === -1) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, open));
    const isComment = html.startsWith('<!--', open);
    const name = TAG_NAME.exec(lower.slice(open + 1, open + 1 + TAG_NAME_WINDOW))?.[1];
    if (!isComment && !name && !/^[!?/]/.test(html.slice(open + 1, open + 2))) {
      out.push('<'); // a "less than" sign in the text
      at = open + 1;
      continue;
    }
    // What never ends is not shown by a browser either, so the reading stops there.
    let from = open;
    if (name && HIDDEN_ELEMENTS.has(name) && html[open + 1] !== '/') {
      from = lower.indexOf(`</${name}`, open);
      if (from === -1) break;
    }
    const end = html.indexOf(isComment ? '-->' : '>', from);
    if (end === -1) break;
    if (name && LINE_ELEMENTS.has(name)) out.push('\n');
    at = end + (isComment ? '-->'.length : 1);
  }
  return decodeEntities(out.join(''));
}

/** A received email over the limits, as its text below a notice that says so. Safe HTML. */
export function textOnlyVersion(html: string): string {
  const text = textOf(html)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');
  return (
    `<p><em>${escapeHtml(TOO_COMPLEX_NOTICE)}</em></p>` +
    `<div style="white-space: pre-wrap; word-wrap: break-word">${escapeHtml(text)}</div>`
  );
}
