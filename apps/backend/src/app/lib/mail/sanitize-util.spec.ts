import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { type CleaningCaller, HtmlCleaningThreads } from './html-cleaning-threads';
import { MAX_HTML_ATTRIBUTES, MAX_HTML_DEPTH, TOO_COMPLEX_NOTICE, isHtmlTooComplex } from './html-limits';
import {
  sanitizeComposedHtml,
  sanitizeEmailDocument,
  sanitizeHtml,
  setHtmlCleaningThreadsForTests,
} from './sanitize-util';

const JOB: CleaningCaller = { tenantId: '1', from: 'job' };

describe('sanitizeHtml', () => {
  it('should return empty string for null, undefined, or empty inputs', async () => {
    expect(await sanitizeHtml(null, JOB)).toBe('');
    expect(await sanitizeHtml(undefined, JOB)).toBe('');
    expect(await sanitizeHtml('', JOB)).toBe('');
  });

  it('should strip out dangerous script tags', async () => {
    const dirty = '<p>Hello</p><script>alert("XSS")</script>';
    const clean = await sanitizeHtml(dirty, JOB);
    expect(clean).toBe('<p>Hello</p>');
  });

  it('should strip out dangerous event handler attributes', async () => {
    const dirty = '<p onclick="alert(1)" onload="doBadThings()">Click me</p>';
    const clean = await sanitizeHtml(dirty, JOB);
    expect(clean).toBe('<p>Click me</p>');
  });

  it('should remove javascript: hrefs and sources', async () => {
    const dirty = '<a href="javascript:alert(1)">Click</a><img src="javascript:alert(2)">';
    const clean = await sanitizeHtml(dirty, JOB);
    expect(clean).not.toContain('javascript:');
    expect(clean).toBe('<a>Click</a><img>');
  });

  it('should remove iframes and other unauthorized tags', async () => {
    const dirty = '<div><iframe src="https://unsafe.site"></iframe><p>Safe content</p></div>';
    const clean = await sanitizeHtml(dirty, JOB);
    expect(clean).not.toContain('iframe');
    expect(clean).toBe('<div><p>Safe content</p></div>');
  });

  it('should preserve safe styling, formatting, and layout tags', async () => {
    const dirty =
      '<h1>My Title</h1><div style="color: red; font-weight: bold;">Styled Text</div><table><tr><td>Cell</td></tr></table>';
    const clean = await sanitizeHtml(dirty, JOB);
    expect(clean).toContain('<h1>My Title</h1>');
    expect(clean).toContain('style="color: red; font-weight: bold;"');
    expect(clean).toContain('<table>');
    expect(clean).toContain('<td>Cell</td>');
  });
});

/**
 * Anybody can send an email to a connected mailbox (A13-1). The limits of `isHtmlTooComplex` are
 * counted, not timed. The time allowed for each of these tests is far above what the count needs, and
 * far below what cleaning the same HTML took.
 */
describe('HTML that would take too long to clean', () => {
  const TIME_ALLOWED_MS = 30_000;

  // Took 150 seconds.
  it(
    'shows the text of a body with 60,000 nested elements',
    async () => {
      const clean = await sanitizeHtml(`<p>Dear Jane,</p>${'<div>'.repeat(60_000)}see you on Monday`, JOB);
      expect(clean).toContain(TOO_COMPLEX_NOTICE);
      expect(clean).toContain('Dear Jane,\nsee you on Monday');
    },
    TIME_ALLOWED_MS,
  );

  // The API, the health checks and every job share one thread (A-3).
  it(
    'lets everything else go on while a slow text is cleaned',
    async () => {
      const order: string[] = [];
      const cleaning = Promise.resolve(sanitizeHtml(`<foo>${'<br>'.repeat(20_000)}`, JOB)).then(() =>
        order.push('cleaned'),
      );
      setTimeout(() => order.push('timer'), 10);
      await cleaning;
      expect(order).toEqual(['timer', 'cleaned']);
    },
    TIME_ALLOWED_MS,
  );
});

describe('HTML that only the time limit stops', () => {
  const TIME_ALLOWED_MS = 60_000;
  const LIMIT_MS = 1_000;
  let usual: HtmlCleaningThreads;
  const impatient = new HtmlCleaningThreads({ limitMs: LIMIT_MS });
  beforeAll(() => {
    usual = setHtmlCleaningThreadsForTests(impatient);
  });
  afterAll(async () => {
    setHtmlCleaningThreadsForTests(usual);
    await impatient.close();
  });

  // Within the limits on depth, parts and attributes. Each needs far longer than the time allowed here,
  // so that a faster computer does not finish them.
  it.each([
    ['an unknown element around 60,000 line breaks', `<foo>${'<br>'.repeat(60_000)}`],
    [
      'formatting closed in the wrong order around 40,000 elements',
      `${Array.from({ length: 300 }, (_, i) => `<b id="${i}">`).join('')}<div>${'<i>x</i>'.repeat(40_000)}${'</b>'.repeat(300)}`,
    ],
  ])(
    'stops the cleaning of %s, and cleans the next email',
    async (_name, html) => {
      expect(isHtmlTooComplex(html)).toBe(false);
      expect(await sanitizeHtml(`<p>Dear Jane</p>${html}`, JOB)).toContain(TOO_COMPLEX_NOTICE);
      expect(await sanitizeHtml('<p onclick="x()">Hello <b>you</b></p>', JOB)).toBe('<p>Hello <b>you</b></p>');
      await expect(sanitizeEmailDocument(html, JOB)).rejects.toThrow('too complex');
    },
    TIME_ALLOWED_MS,
  );
});

describe('the counted limits', () => {
  const TIME_ALLOWED_MS = 30_000;
  const attributes = (count: number) => Array.from({ length: count }, (_, i) => `a${i}="1"`).join(' ');

  it(
    'counts the elements that the parser makes, not the tags in the text',
    async () => {
      const fonts = Array.from({ length: 400 }, (_, i) => `<font size="${i}">`).join('');
      const html = `<p>${fonts}</p>${'<p>x</p>'.repeat(2_000)}`;
      expect(html.length).toBeLessThan(25_000);
      expect(await sanitizeHtml(html, JOB)).toContain(TOO_COMPLEX_NOTICE);
    },
    TIME_ALLOWED_MS,
  );

  it('accepts HTML at the limits and not above them', () => {
    // html and body are elements too.
    const nested = (depth: number) => `${'<div>'.repeat(depth - 2)}x`;
    expect(isHtmlTooComplex(nested(MAX_HTML_DEPTH))).toBe(false);
    expect(isHtmlTooComplex(nested(MAX_HTML_DEPTH + 1))).toBe(true);
    expect(isHtmlTooComplex(`<p ${attributes(MAX_HTML_ATTRIBUTES)}>x</p>`)).toBe(false);
    expect(isHtmlTooComplex(`<p ${attributes(MAX_HTML_ATTRIBUTES + 1)}>x</p>`)).toBe(true);
    expect(isHtmlTooComplex(`<body ${attributes(MAX_HTML_ATTRIBUTES)}><body more="1">x`)).toBe(true);
    // The parser of the cleaning reads the content of noscript as elements.
    expect(isHtmlTooComplex(`<body><noscript>${nested(MAX_HTML_DEPTH)}</noscript>`)).toBe(true);
  });

  it(
    'keeps the layout of a large ordinary email',
    async () => {
      const words = 'We meet at the hall. '.repeat(50_000);
      const table = `<table>${'<tr><td style="color: red">cell</td></tr>'.repeat(20_000)}</table>`;
      const clean = await sanitizeHtml(`<p>${words}</p>${table}`, JOB);
      expect(clean).not.toContain(TOO_COMPLEX_NOTICE);
      expect(clean).toContain('<td style="color: red">cell</td>');
    },
    TIME_ALLOWED_MS,
  );

  it('returns only escaped text, without scripts and styles', async () => {
    const clean = await sanitizeHtml(
      `<style>p{color:red}</style><script>alert(1)</script><!-- <p>note</p> --><P>Tom &amp; Ann &lt;b&gt;, 1 < 2</P>${'<div>'.repeat(600)}<img src=x onerror=alert(2)>end`,
      JOB,
    );
    expect(clean).toContain('>Tom &amp; Ann &lt;b&gt;, 1 &lt; 2\nend</div>');
    expect(clean).not.toMatch(/alert|color:red|note|<img/);
  });

  it('refuses to send what it would have to change', async () => {
    const html = '<div>'.repeat(600);
    await expect(sanitizeComposedHtml(html, JOB)).rejects.toThrow('too complex');
    await expect(sanitizeEmailDocument(html, JOB)).rejects.toThrow('too complex');
    expect(await sanitizeComposedHtml('<p onclick="x()">Hello</p>', JOB)).toBe('<p>Hello</p>');
  });
});
