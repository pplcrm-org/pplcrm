import { TestBed } from '@angular/core/testing';
import { DomSanitizer } from '@angular/platform-browser';
import DOMPurify from 'dompurify';
import { beforeEach, describe, expect, it } from 'vitest';

import { SanitizeHtmlPipe, isAllowedVideoEmbed } from './sanitize-html.pipe';

describe('SanitizeHtmlPipe', () => {
  let clean: (value: string) => string;

  beforeEach(() => {
    TestBed.resetTestingModule();
    // Return the cleaned string unchanged, so the spec can read what the pipe produced.
    TestBed.configureTestingModule({
      providers: [{ provide: DomSanitizer, useValue: { bypassSecurityTrustHtml: (v: string) => v } }],
    });
    const pipe = TestBed.runInInjectionContext(() => new SanitizeHtmlPipe());
    clean = (value) => String(pipe.transform(value));
  });

  it('keeps right-to-left text direction', () => {
    expect(clean('<p dir="rtl">مرحبا</p>')).toBe('<p dir="rtl">مرحبا</p>');
  });

  // shared2-8: the Strikethrough button writes <s>, which was removed, so a crossed-out item read as
  // still to do.
  it.each([
    '<p><strong>x</strong></p>',
    '<p><em>x</em></p>',
    '<p><u>x</u></p>',
    '<p><s>x</s></p>',
    '<p><del>x</del></p>',
    '<p><strike>x</strike></p>',
    '<p><sub>x</sub></p>',
    '<p><sup>x</sup></p>',
    '<blockquote><p>x</p></blockquote>',
    '<pre><code>x</code></pre>',
    '<ul><li><p>x</p></li></ul>',
    '<ol><li><p>x</p></li></ol>',
    '<h1>x</h1><h6>x</h6>',
  ])('keeps the formatting the editor writes: %s', (html) => {
    expect(clean(html)).toBe(html);
  });

  it.each(['https://www.youtube.com/embed/dQw4w9WgXcQ?showinfo=0', 'https://player.vimeo.com/video/76979871/'])(
    'keeps a video embed the editor wrote (%s)',
    (src) => {
      const out = clean(`<iframe class="pc-video" frameborder="0" allowfullscreen="true" src="${src}"></iframe>`);
      const iframe = new DOMParser().parseFromString(out, 'text/html').querySelector('iframe');
      expect(iframe?.getAttribute('src')).toBe(src);
      expect(iframe?.getAttribute('class')).toBe('pc-video');
      expect(iframe?.getAttribute('frameborder')).toBe('0');
      expect(iframe?.hasAttribute('allowfullscreen')).toBe(true);
    },
  );

  it.each([
    ['another site', '<iframe src="https://evil.example/embed/x"></iframe>'],
    ['a look-alike host', '<iframe src="https://www.youtube.com.evil.example/embed/x"></iframe>'],
    ['plain http', '<iframe src="http://www.youtube.com/embed/x"></iframe>'],
    ['a YouTube page that is not the player', '<iframe src="https://www.youtube.com/watch?v=x"></iframe>'],
    ['a javascript: source', '<iframe src="javascript:alert(1)"></iframe>'],
    ['srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
    ['no source', '<iframe></iframe>'],
  ])('removes an iframe with %s', (_label, input) => {
    const out = clean(`<p>before</p>${input}<p>after</p>`);
    expect(out).not.toContain('<iframe');
    expect(out).toBe('<p>before</p><p>after</p>');
  });

  it('drops srcdoc and other attributes the editor never writes from an allowed embed', () => {
    const out = clean(
      '<iframe src="https://www.youtube.com/embed/x" srcdoc="<b>x</b>" style="position:fixed" onload="alert(1)" allow="camera"></iframe>',
    );
    expect(out).toBe('<iframe src="https://www.youtube.com/embed/x"></iframe>');
  });

  it('still removes scripts and event handlers', () => {
    expect(clean('<p onclick="x()">Hi</p><script>alert(1)</script><img src="a.png" onerror="x()">')).toBe(
      '<p>Hi</p><img src="a.png">',
    );
  });

  it('does not change the shared DOMPurify instance other code uses', () => {
    clean('<iframe src="https://www.youtube.com/embed/x"></iframe>'); // the pipe's hooks have run
    expect(
      DOMPurify.sanitize('<iframe src="https://www.youtube.com/embed/x"></iframe><p style="color:red">x</p>'),
    ).toBe('<p style="color:red">x</p>');
  });
});

describe('isAllowedVideoEmbed', () => {
  it.each([
    ['https://www.youtube.com/embed/abc', true],
    ['https://player.vimeo.com/video/123/', true],
    ['https://www.youtube.com/embed@evil.example/x', false],
    ['https://player.vimeo.com/videos/123', false],
    [null, false],
  ])('%s → %s', (src, expected) => {
    expect(isAllowedVideoEmbed(src)).toBe(expected);
  });
});
