import { afterEach, describe, expect, it, vi } from 'vitest';

import { signedEmailAttachmentUrl, verifyEmailAttachmentToken } from '../../../lib/signed-download';
import { sanitizeHtml } from '../../../lib/mail/sanitize-util';
import { linkInlineImages, shownContentIds, signInlineImageUrls } from './inline-image-urls';

const opts = { apiUrl: 'https://api.example.com', emailId: '42', tenantId: '7' };
const stored = (emailId: string, cid: string): string =>
  `<p>x</p><img alt="a" src="https://old-api.example.com/api/emails/${emailId}/attachments/cid/${cid}">`;

function signedUrl(html: string): URL {
  const src = /src="([^"]+)"/.exec(html)?.[1];
  if (!src) throw new Error('no src in the result');
  return new URL(src);
}

describe('signInlineImageUrls', () => {
  afterEach(() => vi.useRealTimers());

  it('gives the same address for the whole hour, and one that still works 22 hours later', () => {
    vi.useFakeTimers({ now: new Date('2026-12-19T10:00:05Z') });
    const first = signInlineImageUrls(stored('42', 'logo'), opts);
    vi.setSystemTime(new Date('2026-12-19T10:59:00Z'));
    expect(signInlineImageUrls(stored('42', 'logo'), opts)).toBe(first);
    vi.setSystemTime(new Date('2026-12-20T08:59:00Z'));
    const token = signedUrl(first).searchParams.get('st') ?? '';
    expect(verifyEmailAttachmentToken(token, '42', 'logo').tenant_id).toBe('7');
  });

  it('signs the address of this email’s inline image, on the current API host', () => {
    const url = signedUrl(signInlineImageUrls(stored('42', 'logo@host+1&amp;b%40'), opts));
    expect(url.origin).toBe('https://api.example.com');
    expect(decodeURIComponent(url.pathname.split('/cid/')[1] ?? '')).toBe('logo@host+1&b%40');
    const token = url.searchParams.get('st') ?? '';
    expect(verifyEmailAttachmentToken(token, '42', 'logo@host+1&b%40').tenant_id).toBe('7');
  });

  it('issues a token that opens that one image and no other file of the email', () => {
    const token = signedUrl(signInlineImageUrls(stored('42', 'logo'), opts)).searchParams.get('st') ?? '';
    expect(() => verifyEmailAttachmentToken(token, '42', 'other')).toThrow();
    expect(() => verifyEmailAttachmentToken(token, '42')).toThrow();
    expect(() => verifyEmailAttachmentToken(token, '43', 'logo')).toThrow();
  });

  it('still lets an attachment link’s token open the files of its email', () => {
    const token = new URL(signedEmailAttachmentUrl('42', '9', '7'), 'http://x').searchParams.get('st') ?? '';
    expect(verifyEmailAttachmentToken(token, '42').tenant_id).toBe('7');
  });

  it('leaves other addresses alone', () => {
    const html = `${stored('43', 'logo')}<img src="https://elsewhere.example/a.png"><a href="https://api.example.com/api/emails/42/attachments/cid/logo">l</a>`;
    expect(signInlineImageUrls(html, opts)).toBe(html);
  });
});

describe('linkInlineImages', () => {
  const clean = (html: string): Promise<string> => sanitizeHtml(html, { tenantId: '7', from: 'job' });
  const link = async (html: string, cids: string[]): Promise<string> =>
    linkInlineImages(await clean(html), { apiUrl: 'https://api.example.com', emailId: '42', cids });
  const address = 'https://api.example.com/api/emails/42/attachments/cid';

  it('links only the pictures that the email has', async () => {
    expect(await link('<img src="cid:Logo"><img src="cid:other">', ['logo'])).toBe(
      `<img src="${address}/logo"><img src="cid:other">`,
    );
    expect(await link('<img src="cid:a&amp;b">', ['a&b'])).toBe(`<img src="${address}/a&amp;b">`);
  });

  // The sender writes both the body and the Content-ID, and the body is not cleaned after this step.
  it.each([`<img src="cid:x' onerror=alert(1) y=">`, `<img alt="src='cid:x' onerror=alert(1) y=">`])(
    'a quote inside %s does not add an attribute to the element',
    async (html) => {
      expect(await link(html, ['x'])).toBe(await clean(html));
    },
  );

  it('knows which Content-IDs the body shows as an image', async () => {
    const isShown = shownContentIds(await clean('<img src="cid:Logo"><p>cid:text</p>'));
    expect([isShown('logo'), isShown('text')]).toEqual([true, false]);
  });
});
