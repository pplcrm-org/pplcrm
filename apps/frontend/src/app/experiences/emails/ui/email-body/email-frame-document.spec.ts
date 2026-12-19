import { describe, expect, it } from 'vitest';

import { buildEmailFrameDocument } from './email-frame-document';

const PREFIX = 'https://api.example.com/api/emails/7/attachments/cid/';
const REMOTE = 'https://tracker.example';

const build = (html: string, showRemoteImages = false, inlineImagePrefix: string | null = PREFIX) =>
  buildEmailFrameDocument(html, { inlineImagePrefix, showRemoteImages });
const parse = (srcdoc: string): Document => new DOMParser().parseFromString(srcdoc, 'text/html');
const policy = (srcdoc: string): string =>
  parse(srcdoc).querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';

describe('buildEmailFrameDocument', () => {
  it.each([
    ['img src', `<img src="${REMOTE}/a.png">`],
    ['img srcset', `<img srcset="${REMOTE}/a.png 2x">`],
    ['an address without a scheme', `<img src="//tracker.example/a.png">`],
    ['a background attribute', `<table background="${REMOTE}/a.png"><tr><td>x</td></tr></table>`],
    ['a style attribute', `<div style="background: url('${REMOTE}/a.png')">x</div>`],
    ['a leading style element', `<style>p { background: url(${REMOTE}/a.png) }</style><p>x</p>`],
    ['image-set', `<div style='background-image: image-set("${REMOTE}/a.png" 1x)'>x</div>`],
  ])('removes a remote image in %s and reports it', (_name, html) => {
    const result = build(html);
    expect(result.hasRemoteImages).toBe(true);
    expect(result.srcdoc).not.toContain('tracker.example');
  });

  it.each([
    ['@import', `<style>@import url("${REMOTE}/a.css"); p { color: red }</style><p>x</p>`],
    ['video', `<video poster="${REMOTE}/a.png" src="${REMOTE}/a.mp4"></video>`],
    ['link', `<link rel="stylesheet" href="${REMOTE}/a.css">`],
    ['picture source', `<picture><source srcset="${REMOTE}/a.png"></picture>`],
    ['svg', `<svg><image href="${REMOTE}/a.png"></image></svg>`],
    ['image input', `<input type="image" src="${REMOTE}/a.png">`],
    ['frame', `<iframe src="${REMOTE}/"></iframe>`],
  ])('removes %s even when images are shown', (_name, html) => {
    expect(build(html, true).srcdoc).not.toContain('tracker.example');
  });

  it('lets the policy load only data: and this message’s inline images by default', () => {
    expect(policy(build('<p>x</p>').srcdoc)).toBe(
      `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${PREFIX}; base-uri 'none'; form-action 'none'`,
    );
    expect(policy(build('<p>x</p>', false, null).srcdoc)).toContain('img-src data:;');
  });

  it('widens only the image rule when images are shown', () => {
    const { srcdoc, hasRemoteImages } = build(`<img src="${REMOTE}/a.png">`, true);
    expect(hasRemoteImages).toBe(true);
    expect(parse(srcdoc).querySelector('img')?.getAttribute('src')).toBe(`${REMOTE}/a.png`);
    expect(policy(srcdoc)).toBe(
      `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${PREFIX} https: http:; base-uri 'none'; form-action 'none'`,
    );
  });

  it('keeps inline and data: images, and does not report them as remote', () => {
    const { srcdoc, hasRemoteImages } = build(`<img src="${PREFIX}logo?st=t"><img src="data:image/png;base64,AA==">`);
    expect(hasRemoteImages).toBe(false);
    expect([...parse(srcdoc).images].every((image) => image.hasAttribute('src'))).toBe(true);
  });

  it('does not accept an address that only starts like an inline image', () => {
    expect(build(`<img src="${PREFIX}../../../8/attachments/cid/x">`).hasRemoteImages).toBe(true);
    expect(build(`<img src="${PREFIX}logo">`, false, null).hasRemoteImages).toBe(true);
  });

  it('removes scripts, event handlers, forms and a refresh', () => {
    const { srcdoc } = build(
      `<script>x()</script><img src="x" onerror="x()"><form action="${REMOTE}"><button>b</button></form><meta http-equiv="refresh" content="0;url=${REMOTE}"><base href="${REMOTE}">`,
      true,
    );
    const body = parse(srcdoc).body;
    expect(body.querySelector('script, form, button, meta, base, [onerror]')).toBeNull();
    expect(srcdoc).not.toContain('tracker.example');
  });

  it('switches off the message’s own dark-mode rules, because the page stays white', () => {
    const { srcdoc } = build('<style>@media (prefers-color-scheme: dark) { p { color: #fff } }</style><p>x</p>');
    expect(srcdoc).toContain('@media (max-width: 0) { p { color: #fff } }');
  });

  it('opens web links in a new tab, keeps in-message links in the frame, and turns off links into the app', () => {
    const links = parse(
      build('<a href="https://a.example">a</a><a href="#part">b</a><a href="/workspace">c</a>').srcdoc,
    ).querySelectorAll('a');
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[1]?.getAttribute('href')).toBe('about:srcdoc#part');
    expect(links[1]?.getAttribute('target')).toBe('_self');
    expect(links[2]?.hasAttribute('href')).toBe(false);
  });
});
