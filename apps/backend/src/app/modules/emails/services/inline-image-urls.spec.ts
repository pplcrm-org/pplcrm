import { afterEach, describe, expect, it, vi } from 'vitest';

import { signedEmailAttachmentUrl, verifyEmailAttachmentToken } from '../../../lib/signed-download';
import { signInlineImageUrls } from './inline-image-urls';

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
