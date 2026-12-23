// sanitize-html.pipe.ts
import { Pipe, PipeTransform, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

import DOMPurify, { type Config } from 'dompurify';

/**
 * Where an embedded video may come from: the two players the rich-text editor's Video node
 * writes (see `videoEmbedUrl` in rich-text-extensions.ts). Every other iframe is removed.
 */
const VIDEO_EMBED_PREFIXES = ['https://www.youtube.com/embed/', 'https://player.vimeo.com/video/'] as const;

/** The only attributes an iframe keeps: the ones the editor's Video node writes. */
const IFRAME_ATTRS: ReadonlySet<string> = new Set(['src', 'class', 'frameborder', 'allowfullscreen']);

const CONFIG: Config = {
  ALLOWED_TAGS: [
    'a',
    'p',
    'br',
    'strong',
    'em',
    'ul',
    'ol',
    'li',
    'img',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'td',
    'th',
    'colgroup',
    'col',
    'span',
    'div',
    'hr',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'blockquote',
    'pre',
    'code',
    'sub',
    'sup',
    'b',
    'i',
    'u',
    's',
    'strike',
    'del',
    // Only YouTube and Vimeo players survive; see allowVideoEmbedsOnly.
    'iframe',
  ],
  ALLOWED_ATTR: [
    'href',
    'target',
    'rel',
    'src',
    'alt',
    'title',
    'style',
    'class',
    'data-mention',
    'width',
    'height',
    'colspan',
    'rowspan',
    'align',
    'valign',
    'cellpadding',
    'cellspacing',
    'border',
    // Text direction: the editor's right-to-left button writes dir="rtl" on a paragraph.
    'dir',
    // Written by the editor on a video iframe; IFRAME_ATTRS keeps them off every other use.
    'frameborder',
    'allowfullscreen',
  ],
  FORBID_ATTR: ['srcdoc'],
  RETURN_TRUSTED_TYPE: false,
};

/** True when `src` is a YouTube or Vimeo player address, checked as text and as a parsed URL. */
export function isAllowedVideoEmbed(src: string | null): boolean {
  if (!src) return false;
  const prefix = VIDEO_EMBED_PREFIXES.find((p) => src.startsWith(p));
  if (!prefix) return false;
  try {
    const url = new URL(src);
    const allowed = new URL(prefix);
    return url.origin === allowed.origin && url.pathname.startsWith(allowed.pathname);
  } catch {
    return false;
  }
}

/**
 * This pipe's own DOMPurify instance. Hooks are global to an instance, so they are added to a
 * private one: the default `DOMPurify` export, which the datagrid and the email viewer use,
 * keeps its normal behaviour (no iframes at all).
 */
const purify = DOMPurify(window);

purify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName !== 'iframe' || !(node instanceof Element)) return;
  if (!isAllowedVideoEmbed(node.getAttribute('src'))) node.remove();
});

purify.addHook('uponSanitizeAttribute', (node, data) => {
  if (node.nodeName.toLowerCase() === 'iframe' && !IFRAME_ATTRS.has(data.attrName)) data.keepAttr = false;
});

@Pipe({ name: 'sanitizeHtml' })
export class SanitizeHtmlPipe implements PipeTransform {
  private readonly sanitizer = inject(DomSanitizer);

  public transform(value: string | null | undefined): SafeHtml {
    if (!value) return '';
    const clean = purify.sanitize(value, CONFIG);
    return this.sanitizer.bypassSecurityTrustHtml(clean);
  }
}
