import { describe, expect, it } from 'vitest';
import { sanitizeHtml } from '../../../lib/mail/sanitize-util';
import { BODY_TEXT_MAX_CHARS, extractBodyText, plainTextToHtml } from './email-body-text';

describe('extractBodyText', () => {
  it('strips tags and collapses whitespace', () => {
    expect(extractBodyText('<p>Hello   there</p>\n<p>World</p>')).toBe('Hello there World');
  });

  it('keeps words apart across block boundaries', () => {
    // Without block-aware replacement this collapses to "FirstSecond" and search stops matching.
    expect(extractBodyText('<div>First</div><div>Second</div>')).toBe('First Second');
    expect(extractBodyText('Line one<br>Line two')).toBe('Line one Line two');
  });

  it('drops style and head content instead of indexing CSS', () => {
    const html = '<head><title>Ignore</title></head><style>.a{color:red}</style><p>Real content</p>';
    expect(extractBodyText(html)).toBe('Real content');
  });

  it('decodes the entities that matter for search', () => {
    expect(extractBodyText('<p>Tom&nbsp;&amp;&nbsp;Jerry &quot;quoted&quot;</p>')).toBe('Tom & Jerry "quoted"');
  });

  it('caps runaway bodies', () => {
    const html = `<p>${'word '.repeat(50_000)}</p>`;
    expect(extractBodyText(html).length).toBeLessThanOrEqual(BODY_TEXT_MAX_CHARS);
  });

  it('returns an empty string for a body with no text', () => {
    expect(extractBodyText('<div><img src="x.png"></div>')).toBe('');
    expect(extractBodyText('')).toBe('');
  });
});

describe('plainTextToHtml', () => {
  // A plain-text body used to be handed to the sanitizer as if it were HTML: an address in angle
  // brackets was taken for a tag and removed, and every line break collapsed.
  const plain = 'Hi,\n\nJane Doe <jane@example.org> wrote:\n  > see you at 5 & bring <b>snacks</b>';

  it('keeps angle-bracketed text and line breaks through the sanitizer', async () => {
    const html = await sanitizeHtml(plainTextToHtml(plain), { tenantId: '1', from: 'job' });
    expect(html).toContain('&lt;jane@example.org&gt;');
    expect(html).toContain('&lt;b&gt;snacks&lt;/b&gt;');
    expect(html).not.toContain('<b>');
    expect(html).toContain('white-space: pre-wrap');
    expect(html).toContain('Hi,\n\nJane');
  });

  it('extracts the same text it was given', async () => {
    expect(extractBodyText(await sanitizeHtml(plainTextToHtml(plain), { tenantId: '1', from: 'job' }))).toBe(
      'Hi, Jane Doe <jane@example.org> wrote: > see you at 5 & bring <b>snacks</b>',
    );
  });
});
