import { describe, expect, it } from 'vitest';

import { normalizeE164, textableNumber } from './phone';

describe('normalizeE164', () => {
  it('normalizes a bare 10-digit NANP number', () => {
    expect(normalizeE164('(613) 555-0142')).toBe('+16135550142');
    expect(normalizeE164('613.555.0142')).toBe('+16135550142');
    expect(normalizeE164('6135550142')).toBe('+16135550142');
  });

  it('normalizes an 11-digit number with a leading 1', () => {
    expect(normalizeE164('1 613 555 0142')).toBe('+16135550142');
  });

  it('passes through international numbers with a plus', () => {
    expect(normalizeE164('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizeE164('+16135550142')).toBe('+16135550142');
  });

  // No area code in Canada, the US or the Caribbean begins with 0 or 1.
  it('rejects ten digits in the local form of another country', () => {
    expect(normalizeE164('0412 345 678')).toBeNull(); // Australia
    expect(normalizeE164('06 12 34 56 78')).toBeNull(); // France
    expect(normalizeE164('1 012 345 6789')).toBeNull();
    expect(normalizeE164('+61 412 345 678')).toBe('+61412345678');
  });

  it('rejects what it cannot normalize safely', () => {
    expect(normalizeE164(null)).toBeNull();
    expect(normalizeE164(undefined)).toBeNull();
    expect(normalizeE164('')).toBeNull();
    expect(normalizeE164('555-0142')).toBeNull(); // 7 digits — no area code
    expect(normalizeE164('26135550142')).toBeNull(); // 11 digits, not a leading 1
    expect(normalizeE164('+1234')).toBeNull(); // too short for E.164
    expect(normalizeE164('not a number')).toBeNull();
  });
});

describe('textableNumber', () => {
  it.each([
    ['Ottawa', '(613) 555-0142', '+16135550142'],
    ['New York', '+1 212 555 0142', '+12125550142'],
    ['Hawaii', '1 808 555 0142', '+18085550142'],
  ])('allows a number in Canada or the US: %s', (_place, raw, expected) => {
    expect(textableNumber(raw)).toBe(expected);
  });

  it.each([
    ['the United Kingdom', '+44 7700 900123'],
    ['Mexico', '+52 55 1234 5678'],
    ['Jamaica, which shares +1', '876 555 0142'],
    ['the Dominican Republic, which shares +1', '+1 809 555 0142'],
    ['Puerto Rico, a US territory', '+1 787 555 0142'],
  ])('refuses a number in another country or territory: %s', (_place, raw) => {
    expect(normalizeE164(raw)).not.toBeNull();
    expect(textableNumber(raw)).toBeNull();
  });

  it('refuses a +1 number that is too short, too long or has no such area code', () => {
    expect(textableNumber('+1 613 555 014')).toBeNull();
    expect(textableNumber('+1 613 555 0142 99')).toBeNull();
    expect(textableNumber('+1 012 345 6789')).toBeNull();
    expect(textableNumber(null)).toBeNull();
  });
});
