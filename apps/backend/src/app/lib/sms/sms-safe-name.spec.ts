import { describe, expect, it } from 'vitest';

import { smsSafeName } from './sms-safe-name';

describe('smsSafeName', () => {
  it.each([
    'Jordan',
    'José',
    'Jose\u0301', // the same name with a separate combining accent
    "O'Brien",
    'O’Brien',
    'Jean-Luc',
    'Mary Ann',
    'J.R.',
    'J.R',
    'J. R. R.',
    'J.-P.',
    'Robert Jr.',
    'Łukasz',
    '美玲',
    'محمد',
    'می\u200Cنا', // a joiner some scripts need
  ])('leaves the ordinary name %s unchanged', (name) => {
    expect(smsSafeName(name)).toBe(name);
  });

  it.each([
    ['https://evil.com', 'A volunteer'],
    ['HTTP://EVIL.COM/x', 'A volunteer'],
    ['www.evil.com', 'A volunteer'],
    ['(www.evil.com)', 'A volunteer'],
    ['bit.ly/abc', 'A volunteer'],
    ['me@evil.com', 'A volunteer'],
    ['tel:+19005550100', 'A volunteer'],
    ['Ann https://evil.com', 'Ann'],
    ['Ann\nhttps://evil.com\nBob', 'Ann Bob'],
  ])('removes the address from %j', (typed, expected) => {
    expect(smsSafeName(typed)).toBe(expected);
  });

  it.each([
    ['evil.com', 'evil. com'],
    ['a.b.evil.co.uk', 'a.b. evil. co. uk'],
    ['St.John', 'St. John'],
    ['J.R.Smith', 'J.R. Smith'],
    ['evil\u3002com', 'evil\u3002 com'],
    ['ev\u200Bil.\u200Bcom', 'evil. com'],
    ['evil.<b>com', 'evil. b com'],
    ['Al 10.0.0.1', 'Al 10. 0. 0. 1'],
  ])('puts a space after the dot in %j, so it is not a link', (typed, expected) => {
    expect(smsSafeName(typed)).toBe(expected);
  });

  it('removes angle brackets, line breaks and direction overrides', () => {
    expect(smsSafeName('<b>Ann</b>')).toBe('b Ann /b');
    expect(smsSafeName('Ann\r\n\tBob\u2028Cy')).toBe('Ann Bob Cy');
    expect(smsSafeName('\u202EAnn\u202C')).toBe('Ann');
  });

  it('caps the length at 40 characters without splitting one', () => {
    expect(smsSafeName('x'.repeat(40))).toBe('x'.repeat(40));
    expect(smsSafeName('x'.repeat(100))).toBe('x'.repeat(40));
    expect(smsSafeName('𝒜'.repeat(100))).toBe('𝒜'.repeat(40));
  });

  it.each([null, undefined, '', '   ', '<>', '...', '123', '🎉'])('falls back when %j leaves no letters', (typed) => {
    expect(smsSafeName(typed)).toBe('A volunteer');
  });
});
