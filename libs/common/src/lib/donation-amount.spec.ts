import { describe, expect, it } from 'vitest';

import {
  isWithinOnlineDonationLimits,
  onlineDonationAmountMessage,
  onlineDonationLimitsLabel,
  parseDonationAmountCents,
} from './donation-amount';

describe('parseDonationAmountCents', () => {
  it.each([
    ['5', 500],
    ['5.5', 550],
    ['4.99', 499],
    ['50.00', 5000],
    ['  50.00  ', 5000],
    ['$50', 5000],
    ['$ 50.25', 5025],
    ['1,000', 100_000],
    ['$10,000.00', 1_000_000],
    ['10000.01', 1_000_001],
    ['19.99', 1999],
    ['0', 0],
  ])('reads %j as %d cents', (raw, cents) => {
    expect(parseDonationAmountCents(raw)).toBe(cents);
  });

  it.each([
    '',
    '   ',
    '1e3',
    '12abc',
    'abc',
    '0.001',
    '50.',
    '.50',
    '-5',
    '+5',
    '5 0',
    '10,00',
    '1,0000',
    ',500',
    '1.000,50',
    '0x10',
    'Infinity',
    'NaN',
    '$$5',
    '5$',
    '£5',
    '٥',
    '5\n6',
  ])('refuses %j', (raw) => {
    expect(parseDonationAmountCents(raw)).toBeNull();
  });

  it("accepts the sign of the gift's own currency only", () => {
    expect(parseDonationAmountCents('£25', 'GBP')).toBe(2500);
    expect(parseDonationAmountCents('€25', 'EUR')).toBe(2500);
    expect(parseDonationAmountCents('$25', 'GBP')).toBeNull();
  });
});

describe('online donation limits', () => {
  it.each([
    [499, false],
    [500, true],
    [1_000_000, true],
    [1_000_001, false],
    [500.5, false],
    [Number.NaN, false],
  ])('%d cents allowed: %s', (cents, allowed) => {
    expect(isWithinOnlineDonationLimits(cents)).toBe(allowed);
  });

  it('states both limits in the currency of the gift', () => {
    expect(onlineDonationLimitsLabel('CAD')).toBe('between $5.00 and $10,000.00 CAD');
    expect(onlineDonationAmountMessage('GBP')).toBe(
      'Enter an amount between £5.00 and £10,000.00 GBP, such as 50 or 50.00.',
    );
  });
});
