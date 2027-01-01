import { describe, expect, it } from 'vitest';

import { sanitizeEmailDocument } from './sanitize-util';
import { asksForGivingPage, fillTextTokens, renderAutomationHtml, renderAutomationParts } from './automation-render';

const OPTIONS = { baseUrl: 'https://app.test' };
const render = async (content: string, first_name: string | null, last_name: string | null = null): Promise<string> =>
  renderAutomationHtml(
    await sanitizeEmailDocument(content, { tenantId: '1', from: 'job' }),
    { email: 'a@x.test', first_name, last_name },
    OPTIONS,
  );

describe('renderAutomationHtml', () => {
  it('escapes a value once in text and in an ordinary attribute', async () => {
    expect(await render('<p title="For {{first_name}}">Hi {{first_name}}</p>', 'Ann & "B" <i>')).toBe(
      '<p title="For Ann &amp; &quot;B&quot; &lt;i&gt;">Hi Ann &amp; &quot;B&quot; &lt;i&gt;</p>',
    );
  });

  it('percent-encodes a value inside a link address', async () => {
    expect(await render('<a href="https://x.test/?a=1&amp;n={{first_name}}">Go</a>', 'A&b=2#"/é')).toBe(
      '<a href="https://x.test/?a=1&amp;n=A%26b%3D2%23%22%2F%C3%A9">Go</a>',
    );
  });

  it('keeps the stylesheet of a complete HTML document and fills in the tokens', async () => {
    expect(
      await render(
        '<html><head><style>.a{color:red}</style></head><body><p class="a">Hi {{first_name}}</p></body></html>',
        'Ann',
      ),
    ).toBe('<style>.a{color:red}</style><p class="a">Hi Ann</p>');
  });

  it('does not let a value choose where a link goes', async () => {
    expect(await render('<a href="{{first_name}}">Go</a>', 'javascript:alert(1)')).not.toContain('javascript:');
    expect(await render('<a href="{{first_name}}">Go</a>', 'https://evil.test')).not.toContain('https://');
  });

  it('does not let a value add a style rule', async () => {
    expect(await render('<p style="color:{{first_name}}">x</p>', 'red;background:url(//evil.test)')).not.toContain(';');
  });

  it('does not fill in a token that arrived inside a value', async () => {
    expect(await render('<p title="{{first_name}}">{{first_name}}</p>', '{{last_name}}', 'Lee')).toBe(
      '<p title="{{last_name}}">{{last_name}}</p>',
    );
  });

  it('keeps the fallback greeting and leaves the author’s own entities alone', async () => {
    expect(await render('<p>Hi {{first_name}} &amp; friends {{last_name}}</p>', null)).toBe(
      '<p>Hi there &amp; friends </p>',
    );
  });
});

describe('{GivingPageUrl}', () => {
  const donor = {
    email: 'a@x.test',
    first_name: null,
    last_name: null,
    givingPageUrl: 'https://maple.pplforms.com/g/tok',
  };

  it('is the whole address, in text and as a link', () => {
    expect(renderAutomationHtml('<a href="{GivingPageUrl}">{GivingPageUrl}</a>', donor, OPTIONS)).toBe(
      '<a href="https://maple.pplforms.com/g/tok">https://maple.pplforms.com/g/tok</a>',
    );
    expect(fillTextTokens('Go to {GivingPageUrl}', donor)).toBe('Go to https://maple.pplforms.com/g/tok');
  });

  it('is asked for only by an email that uses it', () => {
    const step = (html_content: string | null, plain_text_content: string | null = null) => ({
      html_content,
      plain_text_content,
    });
    expect(asksForGivingPage(step('<p>{GivingPageUrl}</p>'))).toBe(true);
    expect(asksForGivingPage(step(null, '{givingpageurl|ask us}'))).toBe(true);
    expect(asksForGivingPage(step('<p>{FirstName}</p>'))).toBe(false);
  });
});

describe('fillTextTokens', () => {
  it('keeps the characters readable and removes line breaks', () => {
    expect(
      fillTextTokens('Hi {{first_name}}', { email: 'a@x.test', first_name: "O'B & <Co>\r\nBcc: x", last_name: null }),
    ).toBe("Hi O'B & <Co> Bcc: x");
  });
});

describe('the editor’s merge fields', () => {
  const ann = { email: 'ann@x.test', first_name: 'Ann & Co', last_name: null, mobile: null, home_phone: '555' };

  it('fills in the fields the editor inserts, and uses the fallback when the value is missing', async () => {
    expect(fillTextTokens('{FirstName} {LastName|friend} {Email} {Phone} {Nope|x} {Nope}', ann)).toBe(
      'Ann & Co friend ann@x.test 555 x ',
    );
    expect(await render('<p>Hi {FirstName|there}, {LastName|you &amp; yours}</p>', '<b>')).toBe(
      '<p>Hi &lt;b&gt;, you &amp; yours</p>',
    );
  });

  it('leaves other double-brace text as it is', () => {
    expect(fillTextTokens('{{other}}', ann)).toBe('{{other}}');
  });
});

describe('renderAutomationParts', () => {
  const ann = { email: 'ann@x.test', first_name: 'Ann', last_name: null };
  const step = { cleanedHtml: '', plain_text_content: null, preview_text: null };

  it('makes the HTML part from the text when the step has only text', () => {
    const parts = renderAutomationParts(
      { ...step, plain_text_content: 'Hi {FirstName}\n1 < 2' },
      ann,
      'https://app.test',
    );
    expect(parts).toEqual({ html: 'Hi Ann<br>1 &lt; 2', text: 'Hi Ann\n1 < 2' });
  });

  it('makes the text part from the HTML when the step has only HTML', () => {
    const parts = renderAutomationParts({ ...step, cleanedHtml: '<p>Hi {FirstName}</p>' }, ann, 'https://app.test');
    expect(parts.text).toBe('Hi Ann');
  });

  it('is empty when the step is empty', () => {
    expect(renderAutomationParts(step, ann, 'https://app.test')).toEqual({ html: '', text: '' });
  });
});
