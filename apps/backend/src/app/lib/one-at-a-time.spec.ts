import { describe, expect, it } from 'vitest';
import { OneAtATime } from './one-at-a-time';

describe('OneAtATime', () => {
  /** Work whose runs end only when told to. */
  function manualWork() {
    const ends: ((error?: Error) => void)[] = [];
    const work = () => {
      const run = ends.length + 1;
      return new Promise<number>((resolve, reject) => {
        ends.push((error) => (error ? reject(error) : resolve(run)));
      });
    };
    return { work, ends };
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('gives everyone who asks during a run the result of one later run', async () => {
    const { work, ends } = manualWork();
    const queue = new OneAtATime<number>();
    const first = queue.run('a', work);
    const later = [queue.run('a', work), queue.run('a', work), queue.run('a', work)];
    await settle();
    expect(ends).toHaveLength(1);

    ends[0]?.();
    expect(await first).toBe(1);
    await settle();
    expect(ends).toHaveLength(2);
    // The second run has started, so this caller needs a third.
    const last = queue.run('a', work);
    ends[1]?.();
    expect(await Promise.all(later)).toEqual([2, 2, 2]);
    await settle();
    ends[2]?.();
    expect(await last).toBe(3);
  });

  it('runs different keys side by side', async () => {
    const { work, ends } = manualWork();
    const queue = new OneAtATime<number>();
    const both = [queue.run('a', work), queue.run('b', work)];
    expect(ends).toHaveLength(2);
    ends.forEach((end) => end());
    expect(await Promise.all(both)).toEqual([1, 2]);
  });

  it('gives an error only to the callers of the run that failed', async () => {
    const { work, ends } = manualWork();
    const queue = new OneAtATime<number>();
    const first = queue.run('a', work);
    const second = queue.run('a', work);
    ends[0]?.(new Error('no connection'));
    await expect(first).rejects.toThrow('no connection');
    await settle();
    ends[1]?.();
    expect(await second).toBe(2);
  });
});
