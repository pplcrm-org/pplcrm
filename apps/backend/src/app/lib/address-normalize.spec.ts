import { describe, expect, it } from 'vitest';

import { fingerprintFull, fingerprintGeocodeRequest } from './address-normalize';

const OTTAWA = { street1: '12 Main Street', city: 'Ottawa', state: 'ON', zip: 'K1A 0B1', country: 'CA' };
const MONTREAL = { street1: '12 rue Côté', city: 'Montréal', state: 'QC', zip: 'H2X 1Y4', country: 'CA' };

describe('fingerprintFull', () => {
  it.each([
    ['a street abbreviation', OTTAWA, { ...OTTAWA, street1: '12 main st' }],
    ['no accents', MONTREAL, { ...MONTREAL, street1: '12 rue Cote', city: 'Montreal' }],
    ['no space in the postal code', MONTREAL, { ...MONTREAL, zip: 'h2x1y4' }],
    ['the name of the province', OTTAWA, { ...OTTAWA, state: 'Ontario' }],
    ['the French name of the province', MONTREAL, { ...MONTREAL, state: 'Québec' }],
    ['points in the province code', OTTAWA, { ...OTTAWA, state: 'O.N.' }],
    ['the name of the country', OTTAWA, { ...OTTAWA, country: 'Canada' }],
    ['no country, with a Canadian postal code', OTTAWA, { ...OTTAWA, country: '' }],
    ['no country and no postal code, with a province', { ...OTTAWA, zip: '' }, { ...OTTAWA, zip: null, country: null }],
    [
      'no country and no postal code, with points in the province code',
      { street1: '1 Elm St', city: 'Hope', state: 'B.C.' },
      { street1: '1 Elm St', city: 'Hope', state: 'BC', country: 'CA' },
    ],
    [
      'a German street with "ß" and with "ss"',
      { street1: 'Hauptstraße 5', city: 'Bonn', zip: '53111', country: 'DE' },
      { street1: 'Hauptstrasse 5', city: 'Bonn', zip: '53111', country: 'DE' },
    ],
    [
      'no country, with an American state',
      { street1: '1 Elm St', city: 'Albany', state: 'New York', zip: '12207', country: 'United States' },
      { street1: '1 Elm St', city: 'Albany', state: 'NY', zip: '12207' },
    ],
    [
      'a German state with and without its country prefix',
      { street1: 'Hauptstr. 1', city: 'München', state: 'DE-BY', zip: '80331', country: 'DE' },
      { street1: 'Hauptstr. 1', city: 'Munchen', state: 'Bavaria', zip: '80331', country: 'Germany' },
    ],
  ])('gives one address one key: %s', (_what, one, other) => {
    expect(fingerprintFull(other)).toBe(fingerprintFull(one));
  });

  it.each([
    ['another postal code', { ...OTTAWA, zip: 'K1A 0B2' }],
    ['another province', { ...OTTAWA, state: 'QC' }],
    ['another country', { ...OTTAWA, country: 'FR' }],
    ['another unit', { ...OTTAWA, apt: '4' }],
  ])('keeps two addresses apart: %s', (_what, other) => {
    expect(fingerprintFull(other)).not.toBe(fingerprintFull(OTTAWA));
  });

  it('gives streets in another alphabet keys of their own', () => {
    const ermou = { street1: 'Ερμού 10', city: 'Αθήνα', zip: '10563', country: 'GR' };
    expect(fingerprintFull(ermou)).not.toBeNull();
    expect(fingerprintFull({ ...ermou, street1: 'Αιόλου 10' })).not.toBe(fingerprintFull(ermou));
  });
});

describe('fingerprintGeocodeRequest', () => {
  it('gives two streets in another alphabet two keys', () => {
    const ermou = { street_num: '10', street1: 'Ερμού', city: 'Αθήνα', zip: '10563', country: 'GR' };
    expect(fingerprintGeocodeRequest({ ...ermou, street1: 'Αιόλου' })).not.toBe(fingerprintGeocodeRequest(ermou));
  });

  it('keeps the key under which addresses in Latin letters are already remembered', () => {
    // Written out: with another key every known address would be sent to Google, and paid for, again.
    expect(fingerprintGeocodeRequest(OTTAWA)).toBe('12 main street ottawa on k1a 0b1 ca');
    expect(fingerprintGeocodeRequest({ ...MONTREAL, street1: '12 Main St' })).toBe(
      '12 main street montr al qc h2x 1y4 ca',
    );
  });
});
