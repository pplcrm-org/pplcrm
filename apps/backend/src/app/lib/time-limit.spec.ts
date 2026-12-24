import { describe, expect, it } from 'vitest';
import { runWithinTime } from './time-limit';

describe('runWithinTime', () => {
  it('stops work that does not end, and runs the next work', () => {
    const forever = (): string => {
      for (;;);
    };
    expect(runWithinTime(50, forever)).toBeNull();
    expect(runWithinTime(5_000, () => 'done')).toEqual({ value: 'done' });
  });

  it('gives back a result that is null, and throws the error of the work', () => {
    expect(runWithinTime(5_000, () => null)).toEqual({ value: null });
    const error = new Error('of the work');
    expect(() =>
      runWithinTime(5_000, () => {
        throw error;
      }),
    ).toThrow(error);
  });
});
