import { describe, expect, it } from 'vitest';

import { RecordDonationObj, donationAddressSchema } from './donations.schema';

const ADDRESS = {
  street: '218 Alder St',
  city: 'Ottawa',
  state: 'ON',
  zip: 'K1A 0B1',
  country: 'CA',
};
const VALID = { personId: '12', amountCents: 5000, method: 'cash' as const, address: ADDRESS };

const parse = (over: Record<string, unknown>) => RecordDonationObj.safeParse({ ...VALID, ...over });

describe('RecordDonationObj amountCents', () => {
  it.each([
    ['one cent', 1],
    ['a typical gift', 5000],
  ])('accepts %s', (_label, amountCents) => {
    expect(parse({ amountCents }).success).toBe(true);
  });

  it.each([
    ['a fractional amount (19.99)', 19.99],
    ['a negative amount', -1],
    ['zero', 0],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['an integer beyond the safe range', Number.MAX_SAFE_INTEGER + 2],
    ['a numeric string (no coercion)', '5000'],
    ['null', null],
  ])('rejects %s', (_label, amountCents) => {
    expect(parse({ amountCents }).success).toBe(false);
  });

  it('rejects a missing amount', () => {
    const { amountCents: _omitted, ...rest } = VALID;
    expect(RecordDonationObj.safeParse(rest).success).toBe(false);
  });

  // Deliberately NOT asserted either way: the schema declares no maximum, so a hand-recorded gift
  // of any safe-integer size is accepted today. Whether a ceiling should exist, and at what amount,
  // is a product decision (REVIEW11.md, open question on gift size) — a test must not invent one.
});

describe('RecordDonationObj other fields', () => {
  it.each([
    ['digits', '12', true],
    ['letters', 'abc', false],
    ['empty', '', false],
    ['negative', '-1', false],
    ['a number instead of a string', 12, false],
  ])('personId %s -> %s', (_label, personId, expected) => {
    expect(parse({ personId }).success).toBe(expected);
  });

  it.each(['card', 'check', 'cash', 'bank_transfer'])('accepts method %s', (method) => {
    expect(parse({ method }).success).toBe(true);
  });

  it('rejects an unknown method', () => {
    expect(parse({ method: 'bitcoin' }).success).toBe(false);
  });

  it.each([
    ['2026-12-31', true],
    ['2026-1-5', false],
    ['12/31/2026', false],
    ['2026-12-31T00:00:00Z', false],
    ['', false],
  ])('gift_date %j is accepted: %s', (gift_date, expected) => {
    expect(parse({ gift_date }).success).toBe(expected);
  });

  it('requires an address', () => {
    const { address: _omitted, ...rest } = VALID;
    expect(RecordDonationObj.safeParse(rest).success).toBe(false);
  });

  it('strips unknown keys from the output (mass assignment)', () => {
    const result = parse({ tenant_id: '999', receipt_number: 'R-1', isAdmin: true });
    expect(result.success).toBe(true);
    expect(result.data).toEqual(VALID);
  });
});

describe('donationAddressSchema limits', () => {
  it.each([
    ['street', 150],
    ['city', 100],
    ['state', 100],
    ['zip', 20],
    ['country', 100],
  ])('%s accepts %i characters and rejects one more', (field, max) => {
    expect(donationAddressSchema.safeParse({ ...ADDRESS, [field]: 'x'.repeat(max) }).success).toBe(true);
    expect(donationAddressSchema.safeParse({ ...ADDRESS, [field]: 'x'.repeat(max + 1) }).success).toBe(false);
  });

  it('unit accepts 30 characters, rejects 31, and may be null or omitted', () => {
    expect(donationAddressSchema.safeParse({ ...ADDRESS, apt: 'x'.repeat(30) }).success).toBe(true);
    expect(donationAddressSchema.safeParse({ ...ADDRESS, apt: 'x'.repeat(31) }).success).toBe(false);
    expect(donationAddressSchema.safeParse({ ...ADDRESS, apt: null }).success).toBe(true);
    expect(donationAddressSchema.safeParse(ADDRESS).success).toBe(true);
  });

  it('trims, and rejects a whitespace-only required field', () => {
    expect(donationAddressSchema.parse({ ...ADDRESS, city: '  Ottawa  ' }).city).toBe('Ottawa');
    expect(donationAddressSchema.safeParse({ ...ADDRESS, street: '   ' }).success).toBe(false);
  });
});
