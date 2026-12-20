import DOMPurify from 'dompurify';

/**
 * Builds the document shown in the inbox's message frame.
 *
 * The frame is sandboxed without scripts and without access to the app (see `email-body.ts`), so
 * the message cannot draw over the interface. This file decides what the message may load. Two
 * things block remote images, and either one is enough:
 *
 *  - the Content-Security-Policy in the document, which the browser enforces for every kind of
 *    request, including those that rewriting could miss;
 *  - rewriting, which takes the remote addresses out of the markup, so that copying the message
 *    into another email does not carry them along, and which counts them for the "Show images" bar.
 *
 * Remote stylesheets, fonts, audio and video are never loaded, even when images are shown.
 */

export interface EmailFrameOptions {
  /** Where this message's inline (cid) images are served from; null when none may load (spam). */
  inlineImagePrefix: string | null;
  showRemoteImages: boolean;
  /** Shown above the message, when it is printed. */
  heading?: HTMLElement;
}

export interface EmailFrameDocument {
  srcdoc: string;
  hasRemoteImages: boolean;
}

/**
 * Elements a message does not need. Each can load something, take input, or (svg, math) hold markup
 * that follows other rules than HTML. Their text is kept.
 */
const FORBIDDEN_TAGS = [
  'audio',
  'button',
  'dialog',
  'form',
  'input',
  'math',
  'select',
  'source',
  'svg',
  'template',
  'textarea',
  'track',
  'video',
];

const LINK_SCHEMES = /^(?:https?|mailto|tel):/i;
const CSS_IMPORT = /@import\b[^;]*;?/gi;
const CSS_IMAGE_SET = /(?:-webkit-)?image-set\((?:[^()]|\([^()]*\))*\)/gi;
const CSS_DARK_QUERY = /prefers-color-scheme\s*:\s*dark/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;

/**
 * The colours are fixed, in the dark theme too: senders choose text colours for a white page, and
 * their dark text would be unreadable on the app's dark background. A message's own dark-mode rules are
 * switched off for the same reason: they can set light text without a dark background.
 */
const BASE_STYLE = `
html { color-scheme: light !important; background: #fff; }
body { margin: 0; padding: 12px; background: #fff; color: #1f2937; overflow-wrap: break-word;
  font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
a { color: #1d4ed8; }
img { max-width: 100%; height: auto; }
pre { white-space: pre-wrap; }
blockquote { margin: 0 0 0 8px; padding-left: 12px; border-left: 3px solid #d1d5db; }
`;

export function buildEmailFrameDocument(html: string, options: EmailFrameOptions): EmailFrameDocument {
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: FORBIDDEN_TAGS,
    // Without this a <style> at the start of the message is dropped.
    FORCE_BODY: true,
  });
  // A document made by DOMParser loads nothing, so the addresses can be read and removed safely.
  // The explicit <body> keeps a leading <style> in the body, where the rest of this reads it.
  const { body } = new DOMParser().parseFromString(`<body>${clean}`, 'text/html');
  const hasRemoteImages = rewriteImages(body, options);
  rewriteLinks(body);

  const srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(options)}">
<meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">
<base target="_blank"><style>${BASE_STYLE}</style></head><body>${options.heading?.outerHTML ?? ''}${body.innerHTML}</body></html>`;
  return { srcdoc, hasRemoteImages };
}

function contentSecurityPolicy({ inlineImagePrefix, showRemoteImages }: EmailFrameOptions): string {
  const images = ['data:'];
  if (inlineImagePrefix) images.push(inlineImagePrefix);
  if (showRemoteImages) images.push('https:', 'http:');
  return [
    `default-src 'none'`,
    `style-src 'unsafe-inline'`,
    `img-src ${images.join(' ')}`,
    `base-uri 'none'`,
    `form-action 'none'`,
  ].join('; ');
}

/** Finds the message's remote images and, unless they are to be shown, removes their addresses. */
function rewriteImages(body: HTMLElement, { inlineImagePrefix, showRemoteImages }: EmailFrameOptions): boolean {
  let found = false;
  const isRemote = (address: string): boolean => {
    const value = address.trim();
    if (!value || /^data:/i.test(value)) return false;
    return !(inlineImagePrefix && isInline(value, inlineImagePrefix));
  };
  const blocksAddress = (address: string): boolean => {
    if (!isRemote(address)) return false;
    found = true;
    return !showRemoteImages;
  };

  for (const image of body.querySelectorAll('img')) {
    if (blocksAddress(image.getAttribute('src') ?? '')) image.removeAttribute('src');
    // A srcset lists several addresses. If it names anything at all, treat it as remote.
    if (blocksAddress(image.getAttribute('srcset') ?? '')) image.removeAttribute('srcset');
  }
  for (const element of body.querySelectorAll('[background]')) {
    if (blocksAddress(element.getAttribute('background') ?? '')) element.removeAttribute('background');
  }

  const rewriteCss = (css: string): string =>
    css
      .replace(CSS_IMPORT, '')
      .replace(CSS_DARK_QUERY, 'max-width: 0')
      .replace(CSS_IMAGE_SET, (match) => (blocksAddress(match) ? 'none' : match))
      .replace(CSS_URL, (match, double?: string, single?: string, bare?: string) =>
        blocksAddress(double ?? single ?? bare ?? '') ? 'none' : match,
      );
  for (const element of body.querySelectorAll('[style]')) {
    element.setAttribute('style', rewriteCss(element.getAttribute('style') ?? ''));
  }
  for (const sheet of body.querySelectorAll('style')) {
    sheet.textContent = rewriteCss(sheet.textContent ?? '');
  }
  return found;
}

/** Compares resolved addresses, so `<prefix>../` does not count as inline. */
function isInline(address: string, prefix: string): boolean {
  return URL.canParse(address) && new URL(address).href.startsWith(new URL(prefix).href);
}

/**
 * Links open in a new tab. A link with no scheme would point into the app itself, so it is turned off.
 * A link to a place in the message needs the frame's own address: the browser resolves a bare `#name`
 * against the app's address and would load the app inside the frame.
 */
function rewriteLinks(body: HTMLElement): void {
  for (const link of body.querySelectorAll('a[href], area[href]')) {
    const href = (link.getAttribute('href') ?? '').trim();
    if (href.startsWith('#')) {
      link.setAttribute('href', `about:srcdoc${href}`);
      link.setAttribute('target', '_self');
    } else if (LINK_SCHEMES.test(href)) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    } else {
      link.removeAttribute('href');
    }
  }
}
