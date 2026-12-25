import { describe, expect, it } from 'vitest';
import { centsToPrice, priceToCents } from './ticket-price';

describe('ticket prices', () => {
  it.each([
    ['25', 2500],
    ['25.5', 2550],
    ['25.55', 2555],
    ['19.99', 1999],
    [' 25 ', 2500],
    ['0', 0],
    ['', 0],
  ])('reads %j as %i cents', (typed, cents) => {
    expect(priceToCents(typed)).toBe(cents);
  });

  it.each(['abc', '-5', '25,50', '1,000', '25.555', '25.', '$25', '1e3', '99999999999999999999'])(
    'does not take %j as a price',
    (typed) => {
      expect(priceToCents(typed)).toBeNull();
    },
  );

  it('writes a stored price the way it is typed, and a free ticket as blank', () => {
    expect(centsToPrice(2500)).toBe('25.00');
    expect(centsToPrice(2555)).toBe('25.55');
    expect(centsToPrice(0)).toBe('');
  });
});
