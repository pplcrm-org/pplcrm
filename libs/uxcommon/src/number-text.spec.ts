import { describe, expect, it } from 'vitest';

import { countOf, formatNumber } from './number-text';

describe('number text', () => {
  it('separates the thousands', () => {
    expect([0, 999, 6301, 39777, 1234567].map(formatNumber)).toEqual(['0', '999', '6,301', '39,777', '1,234,567']);
  });

  it('uses the singular for one only', () => {
    expect([0, 1, 2].map((count) => countOf(count, 'team'))).toEqual(['0 teams', '1 team', '2 teams']);
    expect([1, 6301].map((count) => countOf(count, 'person', 'people'))).toEqual(['1 person', '6,301 people']);
  });
});
