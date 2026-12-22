import { describe, expect, it } from 'vitest';

import { buildRawMime } from './emails-api.route';
import {
  cleanMessageId,
  parseReplyTarget,
  referencesFromRawHeaders,
  threadHeaderLines,
  threadHeadersFor,
} from './reply-threading';

describe('reply threading helpers', () => {
  it('accepts only a numeric reply id', () => {
    expect(parseReplyTarget({ inReplyToEmailId: '42', replyAll: 'true' })).toEqual({ emailId: '42', replyAll: true });
    expect(parseReplyTarget({ inReplyToEmailId: '42' })).toEqual({ emailId: '42', replyAll: false });
    expect(parseReplyTarget({ inReplyToEmailId: '4x' })).toBeUndefined();
    expect(parseReplyTarget({})).toBeUndefined();
  });

  it('refuses a Message-ID that could break a header', () => {
    expect(cleanMessageId('<a@b>')).toBe('<a@b>');
    expect(cleanMessageId('<a@b>\r\nBcc: x@y')).toBeNull();
    expect(cleanMessageId('<a b@c>')).toBeNull();
    expect(cleanMessageId('')).toBeNull();
  });

  it('reads a folded References header from stored headers', () => {
    const raw = 'Message-ID: <m@x>\r\nReferences: <a@x>\r\n <b@x>\r\nSubject: s\r\n';
    expect(referencesFromRawHeaders(raw)).toEqual(['<a@x>', '<b@x>']);
    expect(referencesFromRawHeaders('Message-ID: <m@x>\r\n')).toEqual([]);
  });

  it("appends the original to its References and keeps a long chain's root and newest ids", () => {
    expect(threadHeadersFor('<o@x>', ['<a@x>'])).toEqual({ inReplyTo: '<o@x>', references: ['<a@x>', '<o@x>'] });
    const long = Array.from({ length: 40 }, (_, i) => `<r${i}@x>`);
    const { references } = threadHeadersFor('<o@x>', long);
    expect(references).toHaveLength(20);
    expect(references[0]).toBe('<r0@x>');
    expect(references.at(-1)).toBe('<o@x>');
    expect(references.at(-2)).toBe('<r39@x>');
  });

  it('writes the thread headers into the MIME, and none without a thread', () => {
    const base = {
      fromName: 'S',
      fromEmail: 's@x.org',
      to: ['a@x.org'],
      cc: [],
      bcc: [],
      subject: 'Re: s',
      html: '<p>x</p>',
      attachments: [],
    };
    const mime = buildRawMime({ ...base, thread: { inReplyTo: '<o@x>', references: ['<a@x>', '<o@x>'] } }).toString();
    expect(mime).toContain('In-Reply-To: <o@x>\r\nReferences: <a@x>\r\n <o@x>\r\n');
    expect(buildRawMime(base).toString()).not.toContain('In-Reply-To');
    expect(threadHeaderLines(undefined)).toBe('');
  });
});
