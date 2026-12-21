import { describe, expect, it } from 'vitest';

import {
  isImportableParagraph,
  legacyTextToParagraphHtml,
  normalizeNewsletterLinkUrl,
  paragraphBlockPlainText,
  sanitizeParagraphHtml,
  upgradeParagraphBlock,
} from './newsletter-rich-text';
import type { EmailBlock } from './newsletter-templates';

describe('sanitizeParagraphHtml', () => {
  it('keeps bold, italic, links and line breaks', () => {
    const html = 'A <strong>b</strong> <em>c</em> <a href="https://example.org">d</a><br>e';
    expect(sanitizeParagraphHtml(html)).toBe(html);
  });

  it('renames b and i to strong and em', () => {
    expect(sanitizeParagraphHtml('<b>bold</b> <i>it</i>')).toBe('<strong>bold</strong> <em>it</em>');
  });

  it('removes every other element and keeps its text', () => {
    expect(sanitizeParagraphHtml('<span style="color:red">red</span> <font face="Arial">font</font> <u>u</u>')).toBe(
      'red font u',
    );
  });

  it('removes scripts, styles and their text, and event attributes', () => {
    const html = 'safe<script>alert(1)</script><style>p{color:red}</style><strong onclick="x()">bold</strong>';
    expect(sanitizeParagraphHtml(html)).toBe('safe<strong>bold</strong>');
  });

  it('reduces a Word paste to its words, formatting and paragraph breaks', () => {
    const word =
      '<!--[if gte mso 9]><xml><w:WordDocument></w:WordDocument></xml><![endif]-->' +
      '<p class="MsoNormal" style="margin:0"><span style="font-family:Calibri">Doors open at 6 pm.</span><o:p></o:p></p>' +
      '<p class="MsoNormal"><b><span style="color:#0f3d75">Bring a friend</span></b> and see the ' +
      '<a href="https://example.org/schedule" target="_blank" class="x">full schedule</a>.<o:p></o:p></p>';
    expect(sanitizeParagraphHtml(word)).toBe(
      'Doors open at 6 pm.<br><br><strong>Bring a friend</strong> and see the <a href="https://example.org/schedule">full schedule</a>.',
    );
  });

  it('separates pasted blocks from the text around them', () => {
    expect(sanitizeParagraphHtml('before<div>inside</div>after')).toBe('before<br><br>inside<br><br>after');
    expect(sanitizeParagraphHtml('<div><p>a</p><p>b</p></div>')).toBe('a<br><br>b');
  });

  it('adds https:// to a link without a scheme and turns an email address into a mailto link', () => {
    expect(sanitizeParagraphHtml('<a href="example.org">x</a>')).toBe('<a href="https://example.org">x</a>');
    expect(sanitizeParagraphHtml('<a href="jo@example.org">Jo</a>')).toBe('<a href="mailto:jo@example.org">Jo</a>');
  });

  it('keeps the text of a link whose address cannot be used', () => {
    expect(sanitizeParagraphHtml('<a href="javascript:alert(1)">click</a>')).toBe('click');
    expect(sanitizeParagraphHtml('<a href="data:text/html,x">data</a>')).toBe('data');
    expect(sanitizeParagraphHtml('<a>no address</a>')).toBe('no address');
  });

  it('passes merge-field tokens through character for character', () => {
    const tokens = '{FirstName|there} {LastName} {Email|no email, sorry!} {Name|friend of ours}';
    expect(sanitizeParagraphHtml(`<strong>${tokens}</strong>`)).toBe(`<strong>${tokens}</strong>`);
  });

  it('drops line breaks at either end', () => {
    expect(sanitizeParagraphHtml('<br><br>text<br>')).toBe('text');
    expect(sanitizeParagraphHtml('<p></p>')).toBe('');
  });

  it('is stable: sanitizing its own output changes nothing', () => {
    const inputs = [
      '<p>One</p><p><b>Two</b> <a href="example.org">three</a></p>',
      'Tom &amp; Ann &lt;3 {FirstName|there}<br>next',
      '<span>x</span><div>y</div>',
    ];
    for (const input of inputs) {
      const once = sanitizeParagraphHtml(input);
      expect(sanitizeParagraphHtml(once)).toBe(once);
    }
  });
});

describe('normalizeNewsletterLinkUrl', () => {
  it.each([
    ['example.org', 'https://example.org'],
    ['https://example.org/a', 'https://example.org/a'],
    ['jo@example.org', 'mailto:jo@example.org'],
    ['mailto:jo@example.org', 'mailto:jo@example.org'],
    ['tel:+15555550100', 'tel:+15555550100'],
  ])('turns %s into %s', (raw, expected) => {
    expect(normalizeNewsletterLinkUrl(raw)).toBe(expected);
  });

  it.each(['', 'two words', 'javascript:alert(1)'])('refuses %s', (raw) => {
    expect(normalizeNewsletterLinkUrl(raw)).toBeNull();
  });
});

describe('old plain-text paragraphs', () => {
  it('escapes markup characters and turns new lines into line breaks', () => {
    expect(legacyTextToParagraphHtml('Hi {FirstName|there},\n\nTom & Ann <3 "quotes"')).toBe(
      'Hi {FirstName|there},<br><br>Tom &amp; Ann &lt;3 "quotes"',
    );
  });

  it('upgrades an old paragraph so its text reads the same', () => {
    const old: EmailBlock = { id: '1', type: 'text', content: 'a <b> & c\nd' };
    const upgraded = upgradeParagraphBlock(old);
    expect(upgraded.contentFormat).toBe('html');
    const div = document.createElement('div');
    div.innerHTML = upgraded.content ?? '';
    expect(div.textContent).toBe('a <b> & cd');
    expect(div.querySelectorAll('br')).toHaveLength(1);
  });

  it('leaves current paragraphs and other blocks untouched', () => {
    const current: EmailBlock = { id: '1', type: 'text', content: '<strong>x</strong>', contentFormat: 'html' };
    const heading: EmailBlock = { id: '2', type: 'heading', content: 'a & b' };
    expect(upgradeParagraphBlock(current)).toBe(current);
    expect(upgradeParagraphBlock(heading)).toBe(heading);
  });
});

describe('paragraphBlockPlainText', () => {
  it('writes web links as "text (url)" and leaves other links as their text', () => {
    const block: EmailBlock = {
      id: '1',
      type: 'text',
      contentFormat: 'html',
      content:
        '<a href="https://example.org">site</a>, <a href="https://example.org">https://example.org</a>, <a href="tel:+1555">call</a>',
    };
    expect(paragraphBlockPlainText(block)).toBe('site (https://example.org), https://example.org, call');
  });

  it('decodes entities back to the characters that were typed', () => {
    const block: EmailBlock = { id: '1', type: 'text', contentFormat: 'html', content: 'Tom &amp; Ann&nbsp;&lt;3' };
    expect(paragraphBlockPlainText(block)).toBe('Tom & Ann <3');
  });
});

describe('isImportableParagraph', () => {
  const p = (html: string): Element => {
    const el = document.createElement('p');
    el.innerHTML = html;
    return el;
  };

  it('accepts text with bold, italic, links and line breaks, nested', () => {
    expect(isImportableParagraph(p('a <b>b <a href="https://x.org"><i>c</i></a></b><br>d'))).toBe(true);
  });

  it('refuses anything that would be lost', () => {
    expect(isImportableParagraph(p('<span>x</span>'))).toBe(false);
    expect(isImportableParagraph(p('<img src="x.png">'))).toBe(false);
    expect(isImportableParagraph(p('<a href="javascript:x()">x</a>'))).toBe(false);
  });
});
