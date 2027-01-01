/**
 * The code that shows one of our public pages (a form, an event, a shift) inside a page of somebody
 * else's website, and the message that keeps the frame as tall as the page in it.
 *
 * The page in the frame is on another address than the website around it, so neither can measure the
 * other. The framed page therefore says how tall it is (`reportFrameHeight`, called by `pc-public-page`)
 * and the short script in the pasted code sets the frame to that height. A website builder that removes
 * scripts leaves the frame at `FRAME_START_HEIGHT` with its own scroll bar, which still works.
 */

import type { EmbedCode } from '@uxcommon/components/public-link-panel/public-link-panel';

/** The `type` of the message a framed public page sends to the page around it. */
export const FRAME_HEIGHT_MESSAGE = 'pplcrm:height';

/** Marks the frames that the pasted script may resize. */
const FRAME_ATTRIBUTE = 'data-pplcrm-embed';

/** Height of the frame until the page in it has said how tall it is, in pixels. */
const FRAME_START_HEIGHT = 640;

/**
 * One line, because some website builders add line breaks or paragraph tags at the line ends of pasted
 * code. It only listens to a frame of ours on the same page, and only to the page inside that frame.
 */
const RESIZE_SCRIPT =
  `<script>window.addEventListener("message",function(e){var d=e.data;` +
  `if(!d||d.type!=="${FRAME_HEIGHT_MESSAGE}"||!(d.height>0))return;` +
  `var f=document.querySelectorAll("iframe[${FRAME_ATTRIBUTE}]");` +
  `for(var i=0;i<f.length;i++)if(f[i].contentWindow===e.source)f[i].style.height=Math.ceil(d.height)+"px"});</script>`;

export function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The code to paste into another website so that the public page at `url` shows there.
 * `title` names the frame for screen readers.
 */
export function framedPageCode(url: string, title: string): string {
  const frame =
    `<iframe src="${escapeHtmlAttr(url)}" title="${escapeHtmlAttr(title)}" width="100%" ` +
    `height="${FRAME_START_HEIGHT}" style="border:0" ${FRAME_ATTRIBUTE}></iframe>`;
  return `${frame}\n${RESIZE_SCRIPT}`;
}

/** True when this page is shown inside a frame of another page. */
export function isFramed(): boolean {
  return window.parent !== window;
}

/**
 * Tells the page around the frame how tall `content` is, now and whenever it changes. Returns the
 * function that stops it. The height is the only thing sent, so any website may receive it.
 */
export function reportFrameHeight(content: HTMLElement): () => void {
  const report = (): void => {
    const height = Math.ceil(content.getBoundingClientRect().height);
    if (height > 0) window.parent.postMessage({ type: FRAME_HEIGHT_MESSAGE, height }, '*');
  };
  report();
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const observer = new ResizeObserver(report);
  observer.observe(content);
  return () => observer.disconnect();
}

/**
 * The `embed` of a `pc-public-link-panel` for a page that has one code: `thing` is what shows on the
 * other website ("The RSVP page") and `source` what changes it ("the event"). Empty while there is no address.
 */
export function framedPageEmbed(url: string, title: string, thing: string, source: string): EmbedCode[] {
  if (!url) return [];
  return [
    {
      label: 'The page as it is',
      code: framedPageCode(url, title),
      hint: `Copy this code and paste it into a page of your website. ${thing} shows there and changes by itself when you edit ${source} here.`,
    },
  ];
}
