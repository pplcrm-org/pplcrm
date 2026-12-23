import { lintNewsletterContent } from '@common';
import { describe, it, expect } from 'vitest';
import {
  compileBlocksToHtml,
  compileBlocksToPlainText,
  compileTemplateHtml,
  compileTemplatePlainText,
  getSocialBgColor,
  getSocialIconColor,
  getTemplateBlocks,
  type EmailBlock,
} from './newsletter-templates';
import { TEMPLATE_OPTIONS } from './newsletter-add.model';

describe('newsletter-templates', () => {
  describe('getTemplateBlocks', () => {
    it('should return the welcome template blocks in order', () => {
      const blocks = getTemplateBlocks('welcome');
      expect(blocks.map((b) => b.type)).toEqual(['spacer', 'heading', 'image', 'text']);
    });

    it('should return the event invitation blocks, ending in an RSVP button', () => {
      const blocks = getTemplateBlocks('event');
      expect(blocks[0]?.content).toBe('You’re invited');
      expect(blocks.at(-1)).toMatchObject({ type: 'button', content: 'RSVP' });
    });

    it('should return the newsletter digest template blocks', () => {
      const blocks = getTemplateBlocks('newsletter');
      expect(blocks[0]?.content).toBe('Weekly update');
      expect(blocks.filter((b) => b.type === 'text')).toHaveLength(3);
    });

    it('should return a single starter heading block for the empty preset', () => {
      const blocks = getTemplateBlocks('empty');
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.type).toBe('heading');
    });
  });

  describe('getSocialBgColor', () => {
    it('should return brand colors for the circular-solid style', () => {
      expect(getSocialBgColor('facebook', 'circular-solid')).toBe('#1877f2');
      expect(getSocialBgColor('twitter', 'circular-solid')).toBe('#000000');
      expect(getSocialBgColor('linkedin', 'circular-solid')).toBe('#0a66c2');
    });

    it('should return gray for the circular-gray style', () => {
      expect(getSocialBgColor('facebook', 'circular-gray')).toBe('#4b5563');
    });

    it('should return transparent for other styles', () => {
      expect(getSocialBgColor('facebook', 'simple-color')).toBe('transparent');
    });

    it('should default to circular-solid behavior when style is empty', () => {
      expect(getSocialBgColor('instagram', '')).toBe('#e1306c');
    });
  });

  describe('getSocialIconColor', () => {
    it('should return white for circular styles', () => {
      expect(getSocialIconColor('facebook', 'circular-solid')).toBe('#ffffff');
      expect(getSocialIconColor('facebook', 'circular-gray')).toBe('#ffffff');
    });

    it('should return brand colors for simple-color style', () => {
      expect(getSocialIconColor('youtube', 'simple-color')).toBe('#ff0000');
    });

    it('should default to gray for simple-gray style', () => {
      expect(getSocialIconColor('facebook', 'simple-gray')).toBe('#4b5563');
    });
  });

  describe('compileBlocksToHtml', () => {
    it('should render a heading block with its text and alignment', () => {
      const blocks: EmailBlock[] = [
        { id: '1', type: 'heading', content: 'Hello World', styles: { textAlign: 'left' } },
      ];
      const html = compileBlocksToHtml(blocks);
      expect(html).toContain('Hello World');
      expect(html).toContain('text-align: left');
    });

    it('should convert newlines in old plain-text paragraphs to <br> and escape their markup characters', () => {
      const blocks: EmailBlock[] = [{ id: '1', type: 'text', content: 'Line one\nTom & Ann <3' }];
      const html = compileBlocksToHtml(blocks);
      expect(html).toContain('Line one<br>Tom &amp; Ann &lt;3');
    });

    it('should sanitize paragraph HTML instead of escaping it', () => {
      const blocks: EmailBlock[] = [
        {
          id: '1',
          type: 'text',
          contentFormat: 'html',
          content:
            'Hi {FirstName|there}, <strong>join</strong> <em>us</em> at <a href="https://example.org" onclick="x()">our site</a><script>alert(1)</script><span style="color:red">!</span>',
        },
      ];
      // The embedded block data (removed at send time) holds the raw input; check the email body only.
      const [html = ''] = compileBlocksToHtml(blocks).split('<!-- PPLCRM_VISUAL_BLOCKS_DATA');
      expect(html).toContain(
        'Hi {FirstName|there}, <strong>join</strong> <em>us</em> at <a href="https://example.org">our site</a>!',
      );
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('onclick');
      expect(html).not.toContain('<span');
    });

    it('should escape heading and button text', () => {
      const blocks: EmailBlock[] = [
        { id: '1', type: 'heading', content: 'Tom & Ann <b>{FirstName|friend}</b>' },
        { id: '2', type: 'button', content: '<i>Go</i>', linkUrl: 'https://example.org' },
      ];
      const html = compileBlocksToHtml(blocks);
      expect(html).toContain('Tom &amp; Ann &lt;b&gt;{FirstName|friend}&lt;/b&gt;');
      expect(html).toContain('&lt;i&gt;Go&lt;/i&gt;');
    });

    it('should wrap an image in a link when linkUrl is set', () => {
      const blocks: EmailBlock[] = [
        { id: '1', type: 'image', imageUrl: 'https://example.com/img.png', linkUrl: 'https://example.com' },
      ];
      const html = compileBlocksToHtml(blocks);
      expect(html).toContain('<a href="https://example.com"');
      expect(html).toContain('src="https://example.com/img.png"');
    });

    // mail2-4: an email has no page to resolve "example.org/donate" against, so the link was dead.
    describe('block links typed without https://', () => {
      const hrefsOf = (link: string): (string | null)[] => {
        const doc = new DOMParser().parseFromString(
          compileBlocksToHtml([
            { id: 'b', type: 'button', content: 'Give', linkUrl: link },
            { id: 'i', type: 'image', imageUrl: 'assets/x.png', linkUrl: link },
            { id: 's', type: 'social', socials: [{ platform: 'facebook', url: link }] },
          ]),
          'text/html',
        );
        expect(doc.querySelector('img')?.getAttribute('src')).toBe('assets/x.png');
        return Array.from(doc.querySelectorAll('a')).map((a) => a.getAttribute('href'));
      };

      it.each([
        ['example.org/donate', 'https://example.org/donate'],
        [' example.org/donate ', 'https://example.org/donate'],
        ['jo@example.org', 'mailto:jo@example.org'],
        ['mailto:jo@example.org', 'mailto:jo@example.org'],
        ['{UnsubscribeUrl}', '{UnsubscribeUrl}'],
        ['example.org/?to={Email}', 'https://example.org/?to={Email}'],
        ['#', '#'],
        ['two words', '#'],
        ['javascript:alert(1)', '#'],
      ])('writes %s as %s in buttons, images and social links', (typed, href) => {
        expect(hrefsOf(typed)).toEqual([href, href, href]);
      });

      it('leaves an image without a link unlinked, and marks an empty button link', () => {
        expect(hrefsOf('')).toEqual(['#', '#']);
      });

      it('writes the full address in the plain text', () => {
        const text = compileBlocksToPlainText([
          { id: 'b', type: 'button', content: 'Give', linkUrl: 'example.org/donate' },
          { id: 's', type: 'social', socials: [{ platform: 'facebook', url: 'facebook.com/jane' }] },
        ]);
        expect(text).toContain('Give: https://example.org/donate');
        expect(text).toContain('FACEBOOK: https://facebook.com/jane');
      });
    });

    it('should render social links with per-platform colors', () => {
      const blocks: EmailBlock[] = [
        {
          id: '1',
          type: 'social',
          socialIconStyle: 'circular-solid',
          socials: [{ platform: 'facebook', url: 'https://facebook.com/x' }],
        },
      ];
      const html = compileBlocksToHtml(blocks);
      expect(html).toContain('https://facebook.com/x');
      expect(html).toContain('#1877f2');
    });

    it('should embed the block list as a recoverable JSON comment', () => {
      const blocks: EmailBlock[] = [{ id: 'abc', type: 'heading', content: 'X' }];
      const html = compileBlocksToHtml(blocks);
      const match = html.match(/<!-- PPLCRM_VISUAL_BLOCKS_DATA: ([\s\S]*?) -->/);
      const encodedPayload = match?.[1];
      if (!encodedPayload) throw new Error('Expected embedded visual blocks metadata comment in compiled HTML');
      const decoded = JSON.parse(decodeURIComponent(encodedPayload.trim()));
      expect(decoded).toEqual(blocks);
    });

    it('should produce a full HTML document shell', () => {
      const html = compileBlocksToHtml([]);
      expect(html).toContain('<!DOCTYPE html>');
      expect(html).toContain('<html>');
      expect(html).toContain('</html>');
    });
  });

  it('escapes image descriptions and addresses, so a quote cannot end the attribute early', () => {
    const doc = new DOMParser().parseFromString(
      compileBlocksToHtml([
        {
          id: 'i',
          type: 'image',
          imageUrl: 'https://example.org/a.png?x=1&y=2',
          imageAlt: 'The "Yes" sign" onerror="alert(1)',
          linkUrl: 'https://example.org/"onclick="alert(1)',
        },
      ]),
      'text/html',
    );
    const image = doc.querySelector('img');

    expect(image?.getAttribute('alt')).toBe('The "Yes" sign" onerror="alert(1)');
    expect(image?.getAttribute('src')).toBe('https://example.org/a.png?x=1&y=2');
    expect(image?.hasAttribute('onerror')).toBe(false);
    expect(image?.closest('a')?.hasAttribute('onclick')).toBe(false);
  });

  describe('compileBlocksToPlainText', () => {
    it('should write paragraph links as "text (url)" and keep line breaks and merge fields', () => {
      const text = compileBlocksToPlainText([
        {
          id: '1',
          type: 'text',
          contentFormat: 'html',
          content:
            'Hi {FirstName|there},<br><strong>Sign up</strong> at <a href="https://example.org/v">our site</a> or <a href="mailto:jo@example.org">email Jo</a>.',
        },
      ]);
      expect(text).toBe('Hi {FirstName|there},\nSign up at our site (https://example.org/v) or email Jo.');
    });

    it('should keep old plain-text paragraphs exactly as written', () => {
      const text = compileBlocksToPlainText([{ id: '1', type: 'text', content: 'Tom & Ann\n<3 {Name}' }]);
      expect(text).toBe('Tom & Ann\n<3 {Name}');
    });

    it('should render a heading with an underline', () => {
      const text = compileBlocksToPlainText([{ id: '1', type: 'heading', content: 'Title' }]);
      expect(text).toContain('Title');
      expect(text).toContain('====================');
    });

    it('should render a button as text with its link', () => {
      const text = compileBlocksToPlainText([
        { id: '1', type: 'button', content: 'Click Me', linkUrl: 'https://example.com' },
      ]);
      expect(text).toBe('Click Me: https://example.com');
    });

    it('should render social blocks as pipe-separated platform/url pairs', () => {
      const text = compileBlocksToPlainText([
        {
          id: '1',
          type: 'social',
          socials: [
            { platform: 'facebook', url: 'https://fb.com' },
            { platform: 'twitter', url: 'https://tw.com' },
          ],
        },
      ]);
      expect(text).toContain('FACEBOOK: https://fb.com');
      expect(text).toContain('TWITTER: https://tw.com');
    });

    it('should trim leading and trailing whitespace from the result', () => {
      const text = compileBlocksToPlainText([
        { id: '1', type: 'spacer' },
        { id: '2', type: 'text', content: 'Body' },
      ]);
      expect(text.startsWith(' ') || text.startsWith('\n')).toBe(false);
      expect(text.endsWith(' ') || text.endsWith('\n')).toBe(false);
    });
  });

  describe('built-in template list', () => {
    it('shows the empty canvas first', () => {
      expect(TEMPLATE_OPTIONS[0]?.id).toBe('empty');
    });

    it('lists every preset exactly once', () => {
      const ids = TEMPLATE_OPTIONS.map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(8);
    });

    it.each(TEMPLATE_OPTIONS.map((t) => t.id))('gives every block of the %s preset a unique id', (preset) => {
      const ids = getTemplateBlocks(preset).map((b) => b.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it.each(TEMPLATE_OPTIONS.map((t) => t.id))('returns a fresh copy of the %s preset each call', (preset) => {
      expect(getTemplateBlocks(preset)).not.toBe(getTemplateBlocks(preset));
    });

    it('labels every button in a preset', () => {
      for (const { id } of TEMPLATE_OPTIONS) {
        for (const block of getTemplateBlocks(id).filter((b) => b.type === 'button')) {
          expect(block.content?.trim()).toBeTruthy();
        }
      }
    });
  });

  describe('unfinished-content check (preflight-lint) against the templates', () => {
    const lintCodes = (html: string): string[] => lintNewsletterContent({ subject: 'Update', html }).map((f) => f.code);

    // The check's prompt list lives in libs/common (newsletter-template-prompts.ts). Every prompt
    // paragraph must be caught on its own, so editing the rest of the email does not hide it.
    const promptBlocks = TEMPLATE_OPTIONS.filter((t) => t.id !== 'welcome').flatMap((t) =>
      getTemplateBlocks(t.id)
        .filter((b) => b.type === 'text' || (t.id === 'empty' && b.type === 'heading'))
        .map((b) => [`${t.id} ${b.id}`, b] as const),
    );

    it.each(promptBlocks)('catches the %s prompt when it is left unchanged', (_label, block) => {
      expect(lintCodes(compileBlocksToHtml([block]))).toContain('template-prompts-left');
    });

    it.each(TEMPLATE_OPTIONS.filter((t) => getTemplateBlocks(t.id).some((b) => b.type === 'button')).map((t) => t.id))(
      'blocks the %s template until its buttons get links',
      (preset) => {
        expect(lintCodes(compileTemplateHtml(preset))).toContain('placeholder-links');
      },
    );

    it('finds nothing unfinished in the welcome template', () => {
      const found = lintCodes(compileTemplateHtml('welcome'));
      expect(found).not.toContain('template-prompts-left');
      expect(found).not.toContain('placeholder-links');
    });
  });

  describe('compileTemplateHtml / compileTemplatePlainText', () => {
    it.each(TEMPLATE_OPTIONS.map((t) => t.id))('keeps dummy links out of the %s preset', (preset) => {
      for (const part of [compileTemplateHtml(preset), compileTemplatePlainText(preset)]) {
        expect(part).not.toMatch(/example\.com|https:\/\/(facebook|twitter|linkedin|instagram)\.com/);
      }
    });
    it('should compile the welcome preset consistently through both helpers', () => {
      const html = compileTemplateHtml('welcome');
      const text = compileTemplatePlainText('welcome');
      for (const part of [html, text]) {
        expect(part).toContain('Welcome');
        expect(part).toContain('Hi {FirstName|there},');
        expect(part).not.toContain('[User Name]');
      }
    });
  });
});
