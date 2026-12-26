import { workspaceDates } from '../../../testing/date-format';
import { describe, expect, it } from 'vitest';

import {
  type OriginalMessage,
  buildForwardBody,
  buildReplyBody,
  extractAddresses,
  prefixedSubject,
  readHeader,
  replyAllRecipients,
  replyTargets,
} from './reply-builder';

const original = (over: Partial<OriginalMessage> = {}): OriginalMessage => ({
  fromEmail: 'ada@example.org',
  fromName: 'Ada',
  replyTo: null,
  subject: 'Shift',
  date: new Date('2026-12-01T15:00:00Z'),
  toList: ['office@campaign.org', 'bob@example.org'],
  ccList: ['Cy <cy@example.org>', 'me@campaign.org'],
  html: '<p>Hello</p>',
  ...over,
});

describe('reply-builder', () => {
  it('prefixes a subject once and never says "undefined"', () => {
    expect(prefixedSubject('Re:', undefined)).toBe('Re:');
    expect(prefixedSubject('Re:', 'Shift')).toBe('Re: Shift');
    expect(prefixedSubject('Re:', 're: Shift')).toBe('re: Shift');
    expect(prefixedSubject('Fwd:', null)).toBe('Fwd:');
  });

  it('reads Reply-To without regard to case and from a list value', () => {
    expect(readHeader({ 'Reply-To': 'x@example.org' }, 'reply-to')).toBe('x@example.org');
    expect(readHeader({ 'reply-to': ['y@example.org'] }, 'reply-to')).toBe('y@example.org');
    expect(readHeader(null, 'reply-to')).toBeNull();
  });

  it('extracts addresses from a display-name header', () => {
    expect(extractAddresses('"Ada, L" <ada@example.org>, bob@example.org')).toEqual([
      'ada@example.org',
      'bob@example.org',
    ]);
  });

  it('replies to Reply-To when present, else the sender', () => {
    expect(replyTargets(original({ replyTo: 'Team <team@example.org>' }))).toEqual(['team@example.org']);
    expect(replyTargets(original())).toEqual(['ada@example.org']);
  });

  it('reply all leaves out the user and the connected mailbox, and puts Cc in Cc', () => {
    const { to, cc } = replyAllRecipients(original(), ['ME@campaign.org', 'office@campaign.org']);
    expect(to).toEqual(['ada@example.org', 'bob@example.org']);
    expect(cc).toEqual(['cy@example.org']);
  });

  it('quotes the original body sanitized, without images or scripts', () => {
    const body = buildReplyBody(
      original({ html: '<p>Hi</p><img src="https://t.example/p.gif"><script>alert(1)</script>', fromName: '<b>X</b>' }),
      workspaceDates(),
    );
    expect(body).toContain('<blockquote><p>Hi</p></blockquote>');
    expect(body).not.toContain('<img');
    expect(body).not.toContain('<script');
    expect(body).toContain('&lt;b&gt;X&lt;/b&gt;');
    expect(body).toContain('wrote:');
  });

  it('forwards with the original headers and body', () => {
    const body = buildForwardBody(original(), workspaceDates('dd/MM/yyyy'));
    expect(body).toContain('Forwarded message');
    expect(body).toContain('Date: 01/12/2026, 10:00 AM EST');
    expect(body).toContain('Subject: Shift');
    expect(body).toContain('<blockquote><p>Hello</p></blockquote>');
  });
});
