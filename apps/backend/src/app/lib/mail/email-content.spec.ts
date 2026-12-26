import { describe, expect, it } from 'vitest';

import { button, composeEmail, details, list } from './email-content';

describe('composeEmail', () => {
  it('makes the text and the HTML from the same parts, and leaves out what is missing', () => {
    const mail = composeEmail({
      subject: 'S',
      heading: 'H',
      greet: null,
      body: [
        'First.',
        false,
        details([
          ['Phone', null],
          ['Email', ' a@b.example '],
        ]),
        details([['Notes', '']]),
        list(['one', { label: 'two', url: 'https://x.example/2', detail: 'due today' }]),
        button('Open', 'https://x.example'),
      ],
    });
    expect(mail.preheader).toBe('First.');
    expect(mail.text).toBe(
      'Hi there,\n\nFirst.\n\nEmail: a@b.example\n\n- one\n- two (due today)\n  https://x.example/2\n\nOpen: https://x.example',
    );
    expect(String(mail.html)).not.toMatch(/Phone|Notes|null|false/);
  });

  it('escapes everything that people type, in every kind of part', () => {
    const typed = '<img src=x onerror="a">';
    const mail = composeEmail({
      subject: typed,
      heading: typed,
      greet: typed,
      body: [
        typed,
        details([[typed, typed]]),
        list([{ label: typed, url: `https://x.example/"${typed}` }]),
        button(typed, typed),
      ],
    });
    expect(String(mail.html)).not.toContain('<img');
    expect(String(mail.html)).not.toContain('"<');
  });
});
