import { describe, expect, it } from 'vitest';

import { Summary } from './summary';

const text = (hours: number): string => Summary.prototype['formatHours'].call({}, hours);

describe('average durations on the dashboard', () => {
  it.each([
    [0.5, '30m'],
    [0.995, '1.0h'],
    [2.34, '2.3h'],
    [23.96, '1d 0h'],
    [25, '1d 1h'],
    [47.4, '1d 23h'],
    [47.6, '2d 0h'],
  ])('%d hours reads "%s"', (hours, expected) => {
    expect(text(hours)).toBe(expected);
  });
});
