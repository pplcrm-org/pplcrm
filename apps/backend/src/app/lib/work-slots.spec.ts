import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NoFreeSlotError, WorkSlots } from './work-slots';

describe('WorkSlots', () => {
  /** Work that reports its start and ends only when told to. */
  function manualWork() {
    const started: string[] = [];
    const ends = new Map<string, (error?: Error) => void>();
    const work = (name: string) => () => {
      started.push(name);
      return new Promise<string>((resolve, reject) => {
        ends.set(name, (error) => (error ? reject(error) : resolve(name)));
      });
    };
    return { work, started, end: (name: string, error?: Error) => ends.get(name)?.(error) };
  }
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs as many at once as there are slots, and the rest in the order they came', async () => {
    const { work, started, end } = manualWork();
    const slots = new WorkSlots(2);
    const runs = ['a', 'b', 'c', 'd'].map((name) => slots.run(work(name)));
    await settle();
    expect(started).toEqual(['a', 'b']);
    end('b');
    await settle();
    expect(started).toEqual(['a', 'b', 'c']);
    end('a');
    await settle();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    end('c');
    end('d');
    expect(await Promise.all(runs)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('gives the slot back when the work fails', async () => {
    const { work, started, end } = manualWork();
    const slots = new WorkSlots(1);
    const first = slots.run(work('a'));
    const second = slots.run(work('b'));
    await settle();
    end('a', new Error('broken'));
    await expect(first).rejects.toThrow('broken');
    await settle();
    expect(started).toEqual(['a', 'b']);
    end('b');
    expect(await second).toBe('b');
  });

  it('gives up after the waiting time and does not start that work later', async () => {
    const { work, started, end } = manualWork();
    const slots = new WorkSlots(1);
    const first = slots.run(work('a'), 1000);
    const refused = slots.run(work('b'), 1000).catch((err: unknown) => err);
    const patient = slots.run(work('c'), 5000);

    await vi.advanceTimersByTimeAsync(999);
    expect(started).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await refused).toBeInstanceOf(NoFreeSlotError);

    end('a');
    expect(await first).toBe('a');
    await settle();
    expect(started).toEqual(['a', 'c']);
    // Work that has started is not stopped by its waiting time.
    await vi.advanceTimersByTimeAsync(10_000);
    end('c');
    expect(await patient).toBe('c');
  });
});
