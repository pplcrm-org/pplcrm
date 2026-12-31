import { MERGE_FIELD_NAMES } from '@common';
import { describe, expect, it } from 'vitest';

import {
  extractMergeTokens,
  htmlToPlainText,
  markTextTokens,
  mergeFieldValue,
  injectPreheader,
  renderNewsletterHtml,
  resolveMergeSubstitutions,
  rewriteRelativeImageUrls,
  stripEditorBlockData,
} from './newsletter-render';

describe('stripEditorBlockData', () => {
  it('removes the editor block-model JSON comment', () => {
    const html = '<p>Hi</p><!-- PPLCRM_VISUAL_BLOCKS_DATA: %5B%7B%22a%22%3A1%7D%5D --><p>Bye</p>';
    expect(stripEditorBlockData(html)).toBe('<p>Hi</p><p>Bye</p>');
  });

  it('removes multiple/multiline block comments', () => {
    const html = '<!-- PPLCRM_VISUAL_BLOCKS_DATA: a\nb\nc -->X<!-- PPLCRM_VISUAL_BLOCKS_DATA: d -->Y';
    expect(stripEditorBlockData(html)).toBe('XY');
  });

  it('leaves ordinary HTML untouched', () => {
    expect(stripEditorBlockData('<p>no marker</p>')).toBe('<p>no marker</p>');
  });
});

describe('rewriteRelativeImageUrls', () => {
  const base = 'https://app.example.com';

  it('rewrites a relative assets path to absolute', () => {
    const out = rewriteRelativeImageUrls('<img src="assets/newsletters/x.png">', base);
    expect(out).toBe('<img src="https://app.example.com/assets/newsletters/x.png">');
  });

  it('rewrites a root-relative path', () => {
    const out = rewriteRelativeImageUrls('<img src="/assets/newsletters/x.png">', base);
    expect(out).toBe('<img src="https://app.example.com/assets/newsletters/x.png">');
  });

  it('rewrites a ./-prefixed path', () => {
    const out = rewriteRelativeImageUrls('<img src="./assets/x.png">', base);
    expect(out).toBe('<img src="https://app.example.com/assets/x.png">');
  });

  it('leaves absolute, protocol-relative, data and cid URLs untouched', () => {
    const html =
      '<img src="https://cdn.example.com/a.png"><img src="//cdn/b.png"><img src="data:image/png;base64,AAAA"><img src="cid:logo">';
    expect(rewriteRelativeImageUrls(html, base)).toBe(html);
  });

  it('strips a trailing slash on the base url and preserves other attributes/quotes', () => {
    const out = rewriteRelativeImageUrls(`<img alt="logo" src='assets/x.png' width="10">`, 'https://app.example.com/');
    expect(out).toBe(`<img alt="logo" src='https://app.example.com/assets/x.png' width="10">`);
  });
});

describe('injectPreheader', () => {
  it('injects a hidden preheader right after <body>', () => {
    const out = injectPreheader('<html><body><p>Hi</p></body></html>', 'Your weekly update');
    expect(out).toContain('<body><div data-pc-preheader');
    expect(out).toContain('Your weekly update');
    expect(out.indexOf('data-pc-preheader')).toBeLessThan(out.indexOf('<p>Hi</p>'));
  });

  it('prepends when there is no <body> tag', () => {
    const out = injectPreheader('<p>Hi</p>', 'Preview');
    expect(out.startsWith('<div data-pc-preheader')).toBe(true);
  });

  it('is a no-op when preview text is empty or whitespace', () => {
    expect(injectPreheader('<p>Hi</p>', '')).toBe('<p>Hi</p>');
    expect(injectPreheader('<p>Hi</p>', '   ')).toBe('<p>Hi</p>');
    expect(injectPreheader('<p>Hi</p>', null)).toBe('<p>Hi</p>');
  });

  it('is idempotent (does not double-inject)', () => {
    const once = injectPreheader('<body>X</body>', 'Preview');
    const twice = injectPreheader(once, 'Preview');
    expect(twice).toBe(once);
  });

  it('escapes HTML in the preview text', () => {
    const out = injectPreheader('<body>X</body>', '<b>hi</b> & "q"');
    expect(out).toContain('&lt;b&gt;hi&lt;/b&gt; &amp; &quot;q&quot;');
  });
});

describe('renderNewsletterHtml', () => {
  it('composes strip + image rewrite + preheader', async () => {
    const html = '<html><body><img src="assets/n/x.png"><!-- PPLCRM_VISUAL_BLOCKS_DATA: z --></body></html>';
    const out = await renderNewsletterHtml(
      html,
      { baseUrl: 'https://app.example.com', previewText: 'Hello' },
      { tenantId: '1', from: 'job' },
    );
    expect(out).not.toContain('PPLCRM_VISUAL_BLOCKS_DATA');
    expect(out).toContain('https://app.example.com/assets/n/x.png');
    expect(out).toContain('data-pc-preheader');
    expect(out).toContain('Hello');
  });
});

// mail2-6: the default sanitizer drops the head and the body element, and the stylesheet with them.
describe('renderNewsletterHtml with a complete HTML document', () => {
  const render = (html: string, previewText?: string): Promise<string> =>
    renderNewsletterHtml(html, { baseUrl: 'https://app.example.com', previewText }, { tenantId: '1', from: 'job' });
  const DOCUMENT =
    '<!DOCTYPE html><html><head><title>My title</title><style>.a{color:red}</style></head>' +
    '<body style="background:#eee"><p class="a">x</p></body></html>';

  it('keeps the stylesheet and the body style, and returns a fragment without the title', async () => {
    expect(await render(DOCUMENT)).toBe(
      '<style>.a{color:red}</style><div style="background:#eee"><p class="a">x</p></div>',
    );
  });

  it('keeps a style element at the start of a fragment', async () => {
    expect(await render('<style>.a{color:red}</style><p class="a">x</p>')).toBe(
      '<style>.a{color:red}</style><p class="a">x</p>',
    );
  });

  it('still removes scripts and event handlers', async () => {
    const out = await render(
      '<html><head><script>alert(1)</script><style>.a{color:red}</style></head>' +
        '<body onload="x()" style="margin:0"><p onclick="x()">x</p><script>alert(2)</script></body></html>',
    );
    expect(out).toBe('<style>.a{color:red}</style><div style="margin:0"><p>x</p></div>');
  });

  it('leaves a plain fragment unchanged', async () => {
    expect(await render('<p>Hi <b>you</b></p>')).toBe('<p>Hi <b>you</b></p>');
  });

  it('adds the preview text once', async () => {
    expect((await render(DOCUMENT, 'Preview')).match(/data-pc-preheader/g)).toHaveLength(1);
  });
});

describe('htmlToPlainText', () => {
  it('converts block closers and <br> into line structure', () => {
    const out = htmlToPlainText('<h1>Title</h1><p>Line one<br>Line two</p><p>Next</p>');
    expect(out).toBe('Title\n\nLine one\nLine two\n\nNext');
  });

  it('keeps link destinations as "text (url)"', () => {
    expect(htmlToPlainText('<a href="https://vote.example.com/donate">Chip in</a>')).toBe(
      'Chip in (https://vote.example.com/donate)',
    );
  });

  // A13-1. One link that is not closed must not swallow the next, and thousands took minutes.
  it('reads the next link after one that is not closed, in linear time', () => {
    expect(htmlToPlainText('<a href="https://a.com">One <a href="https://b.com">Two</a>')).toBe(
      'One Two (https://b.com)',
    );
    const unclosed = '<a href="https://a.com">x'.repeat(20_000);
    const started = performance.now();
    expect(htmlToPlainText(unclosed)).toBe('x'.repeat(20_000));
    expect(performance.now() - started).toBeLessThan(5_000); // the old pattern needed many minutes
  });

  it('keeps the address of a link that has ">" inside a value', () => {
    expect(htmlToPlainText('<a title="a > b" href="https://a.com/?q=x>y">Results</a>')).toBe(
      'Results (https://a.com/?q=x>y)',
    );
  });

  it('does not duplicate a link whose text already is the url, and drops non-http hrefs', () => {
    expect(htmlToPlainText('<a href="https://a.com">https://a.com</a>')).toBe('https://a.com');
    expect(htmlToPlainText('<a href="mailto:x@y.com">Write us</a>')).toBe('Write us');
  });

  it('drops style/script content and the injected preheader', () => {
    const withPreheader = injectPreheader('<body><style>.a{color:red}</style><p>Hi</p></body>', 'Preview line');
    expect(htmlToPlainText(withPreheader)).toBe('Hi');
  });

  it('uses image alt text and drops alt-less images', () => {
    expect(htmlToPlainText('<img src="x.png" alt="Our team">')).toBe('Our team');
    expect(htmlToPlainText('before <img src="x.png"> after')).toBe('before after');
  });

  it('renders list items as dashed lines', () => {
    expect(htmlToPlainText('<ul><li>One</li><li>Two</li></ul>')).toBe('- One\n- Two');
  });

  it('decodes entities and collapses whitespace runs', () => {
    expect(htmlToPlainText('<p>Fish &amp; chips&nbsp;&nbsp;now &lt;cheap&gt;</p>')).toBe('Fish & chips now <cheap>');
  });

  it('never ships the editor block-data comment', () => {
    expect(htmlToPlainText('<p>Hi</p><!-- PPLCRM_VISUAL_BLOCKS_DATA: z -->')).toBe('Hi');
  });

  it('leaves merge tokens intact for SendGrid substitution', () => {
    expect(htmlToPlainText('<p>Hi {FirstName|there},</p>')).toBe('Hi {FirstName|there},');
  });
});

describe('extractMergeTokens', () => {
  it('extracts distinct tokens across multiple content strings', () => {
    const tokens = extractMergeTokens('Hi {FirstName}', '<p>{FirstName} {LastName|there}</p>', null);
    expect(tokens).toEqual([
      { token: '{FirstName}', field: 'FirstName', fallback: '' },
      { token: '{LastName|there}', field: 'LastName', fallback: 'there' },
    ]);
  });

  it('returns an empty array when there are no tokens', () => {
    expect(extractMergeTokens('no tokens here', undefined)).toEqual([]);
  });
});

describe('resolveMergeSubstitutions', () => {
  const recipient = { email: 'jane@example.com', firstName: 'Jane', lastName: 'Doe', phone: '555-1234' };

  it('resolves the supported fields', () => {
    const tokens = extractMergeTokens('{FirstName} {LastName} {Name} {Email} {Phone}');
    const subs = resolveMergeSubstitutions(tokens, recipient);
    expect(subs['{FirstName}']).toBe('Jane');
    expect(subs['{LastName}']).toBe('Doe');
    expect(subs['{Name}']).toBe('Jane Doe');
    expect(subs['{Email}']).toBe('jane@example.com');
    expect(subs['{Phone}']).toBe('555-1234');
  });

  it('uses the fallback when the field is empty', () => {
    const tokens = extractMergeTokens('{FirstName|friend}');
    const subs = resolveMergeSubstitutions(tokens, { email: 'x@y.com', firstName: null });
    expect(subs['{FirstName|friend}']).toBe('friend');
  });

  it('falls back to empty string for an unknown field with no fallback', () => {
    const tokens = extractMergeTokens('{Unknown}');
    const subs = resolveMergeSubstitutions(tokens, recipient);
    expect(subs['{Unknown}']).toBe('');
  });

  it('escapes HTML-breaking characters in resolved values', () => {
    const tokens = extractMergeTokens('{FirstName}');
    const subs = resolveMergeSubstitutions(tokens, { email: 'x@y.com', firstName: '<b>A</b> & "B"' });
    expect(subs['{FirstName}']).toBe('&lt;b&gt;A&lt;/b&gt; &amp; &quot;B&quot;');
  });

  // mail2-3: the sanitizer has already escaped the author's fallback in the HTML.
  it('leaves the fallback as the author’s HTML has it, and still escapes the recipient’s own value', () => {
    const tokens = extractMergeTokens('<p>{FirstName|Tom &amp; Ann}</p>', '{FirstName|Tom & Ann}');
    const nameless = resolveMergeSubstitutions(tokens, { email: 'x@y.com', firstName: null });
    expect(nameless['{FirstName|Tom &amp; Ann}']).toBe('Tom &amp; Ann');
    expect(nameless['{text:FirstName|Tom & Ann}']).toBe('Tom & Ann');

    const named = resolveMergeSubstitutions(tokens, { email: 'x@y.com', firstName: 'A & B' });
    expect(named['{FirstName|Tom &amp; Ann}']).toBe('A &amp; B');
  });

  // mail2-5: the editor offers fields from this list, so the sender must fill every one of them.
  it.each(MERGE_FIELD_NAMES)('fills in {%s}, which the editor may offer', (name) => {
    expect(mergeFieldValue(name, recipient)).toBeTruthy();
  });

  it('builds Name from only the available part', () => {
    const tokens = extractMergeTokens('{Name}');
    expect(resolveMergeSubstitutions(tokens, { email: 'x@y.com', firstName: 'Solo' })['{Name}']).toBe('Solo');
  });
});

describe('markTextTokens', () => {
  it('gives the subject and text their own unescaped values', () => {
    const subject = 'Hi {FirstName|there}';
    const subs = resolveMergeSubstitutions(extractMergeTokens(subject), {
      email: 'x@y.com',
      firstName: 'Tom & Ann\r\nX',
    });
    const fill = (content: string): string =>
      Object.entries(subs).reduce((out, [token, value]) => out.replaceAll(token, value), content);
    expect(fill(markTextTokens(subject))).toBe('Hi Tom & Ann X');
    expect(fill(subject)).toBe('Hi Tom &amp; Ann\r\nX');
  });
});
