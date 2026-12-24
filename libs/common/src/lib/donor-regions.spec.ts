import { describe, expect, it } from 'vitest';

import { donorRegionCode } from './donor-regions';
import { ADDRESS_COUNTRIES, STRIPE_CONNECT_COUNTRIES } from './schemas/donations.schema';

describe('donorRegionCode', () => {
  it.each([
    ['CA', 'ON', 'ON'],
    ['CA', 'ontario', 'ON'],
    ['CA', ' Ontario ', 'ON'],
    ['US', 'New York', 'NY'],
    ['DE', 'Bavaria', 'DE-BY'],
    ['DE', 'de-by', 'DE-BY'],
  ])('reads the %s region written "%s" as %s', (country, written, code) => {
    expect(donorRegionCode(country, written)).toBe(code);
  });

  it('does not read a region name of one country as a region of another', () => {
    expect(donorRegionCode('US', 'Ontario')).not.toBe('ON');
  });
});

describe('ADDRESS_COUNTRIES', () => {
  it('offers every country a workspace can sign up from, each once', () => {
    const codes = ADDRESS_COUNTRIES.map((country) => country.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const { code } of STRIPE_CONNECT_COUNTRIES) expect(codes).toContain(code);
    expect(codes).toContain('IN');
  });
});
