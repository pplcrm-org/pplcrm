import { describe, it, expect } from 'vitest';
import {
  ConfirmMockDonationObj,
  ConfirmMockPledgeObj,
  MAX_MOCK_PAYMENT_AMOUNT_CENTS,
  countryDisplayName,
  donationAmountCentsSchema,
} from './donations.schema';

describe('countryDisplayName', () => {
  it('maps a recognized ISO code to its printed name', () => {
    expect(countryDisplayName('CA')).toBe('Canada');
    expect(countryDisplayName('US')).toBe('United States');
  });

  it('is case-insensitive on the stored code', () => {
    expect(countryDisplayName('ca')).toBe('Canada');
  });

  it('passes through a legacy printed name unchanged', () => {
    expect(countryDisplayName('Canada')).toBe('Canada');
  });

  it('passes through free text unchanged', () => {
    expect(countryDisplayName('Somewhere else')).toBe('Somewhere else');
  });

  it('passes through an unrecognized code unchanged', () => {
    expect(countryDisplayName('ZZ')).toBe('ZZ');
  });

  it('returns an empty string for null, undefined, or empty input', () => {
    expect(countryDisplayName(null)).toBe('');
    expect(countryDisplayName(undefined)).toBe('');
    expect(countryDisplayName('')).toBe('');
  });
});

/**
 * The two mock-payment confirmations took `z.number()` for the amount, so a negative, fractional
 * or oversized value reached the `donations` / `donation_pledges` insert (audit finding PAY-12).
 */
describe.each([
  [
    'ConfirmMockDonationObj',
    'amountCents',
    ConfirmMockDonationObj,
    { personId: '12', sessionId: 'cs_mock_abc', province: 'ON', country: 'CA' },
  ],
  [
    'ConfirmMockPledgeObj',
    'monthlyAmountCents',
    ConfirmMockPledgeObj,
    { personId: '12', mockSubId: 'sub_mock_abc', province: 'ON', country: 'CA' },
  ],
] as const)('%s %s', (_name, field, schema, rest) => {
  const parse = (amount: unknown) => schema.safeParse({ ...rest, [field]: amount });

  it.each([
    ['one cent', 1],
    ['a typical gift', 5000],
    ['exactly the maximum', MAX_MOCK_PAYMENT_AMOUNT_CENTS],
  ])('accepts %s', (_label, amount) => {
    expect(parse(amount).success).toBe(true);
  });

  it.each([
    ['zero', 0],
    ['a negative amount', -500],
    ['a fractional amount', 19.99],
    ['one cent above the maximum', MAX_MOCK_PAYMENT_AMOUNT_CENTS + 1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a numeric string (no coercion)', '5000'],
    ['null', null],
    ['a missing amount', undefined],
  ])('rejects %s', (_label, amount) => {
    expect(parse(amount).success).toBe(false);
  });
});

describe('MAX_MOCK_PAYMENT_AMOUNT_CENTS', () => {
  it('fits the 32-bit integer columns the amounts are stored in', () => {
    const POSTGRES_INTEGER_MAX = 2_147_483_647;
    expect(MAX_MOCK_PAYMENT_AMOUNT_CENTS).toBeLessThanOrEqual(POSTGRES_INTEGER_MAX);
  });
});

describe('donationAmountCentsSchema', () => {
  it.each([1, 1999, MAX_MOCK_PAYMENT_AMOUNT_CENTS + 1])('accepts %s', (cents) => {
    expect(donationAmountCentsSchema.safeParse(cents).success).toBe(true);
  });

  it.each([0, -1, 19.99, 19.99 * 100, Number.NaN, Infinity, '1999'])('rejects %s', (cents) => {
    expect(donationAmountCentsSchema.safeParse(cents).success).toBe(false);
  });
});
