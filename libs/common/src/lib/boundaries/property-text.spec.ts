import { describe, expect, it } from 'vitest';

import { boundaryPropertyText } from './property-text';

describe('boundaryPropertyText', () => {
  it.each([
    [' Ward 7 ', 'Ward 7'],
    [7, '7'],
    [0, '0'],
    ['   ', null],
    [Number.NaN, null],
    [true, null],
    [null, null],
    [undefined, null],
    [{ name: 'Ward 7' }, null],
  ])('reads %j as %j', (value, expected) => {
    expect(boundaryPropertyText(value)).toBe(expected);
  });
});
