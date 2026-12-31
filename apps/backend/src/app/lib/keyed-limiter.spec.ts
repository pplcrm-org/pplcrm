import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TooManyRequestsError } from '../errors/app-errors';
import { KeyedLimiter } from './keyed-limiter';

const LIMITS = { running: 2, waiting: 3, waitMs: 1_000, message: 'Too much at once.' };

/** Lets the promises that are ready run, without advancing the clock. */
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe('KeyedLimiter', () => {
  let limiter: KeyedLimiter;
  const started: string[] = [];
  const refused: unknown[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    limiter = new KeyedLimiter(LIMITS);
    started.length = 0;
    refused.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Asks for a place; `giveBack` is set once it was given. */
  function ask(name: string, key = 'a', signal?: AbortSignal): { giveBack?: () => void } {
    const asked: { giveBack?: () => void } = {};
    limiter.take(key, signal).then(
      (giveBack) => {
        started.push(name);
        asked.giveBack = giveBack;
      },
      (err: unknown) => refused.push(err),
    );
    return asked;
  }

  it('starts as many as the limit, and the next ones in the order they came', async () => {
    const first = ask('1');
    ask('2');
    const third = ask('3');
    ask('4');
    await settle();
    expect(started).toEqual(['1', '2']);

    first.giveBack?.();
    await settle();
    expect(started).toEqual(['1', '2', '3']);
    third.giveBack?.();
    await settle();
    expect(started).toEqual(['1', '2', '3', '4']);
  });

  it('counts each key alone', async () => {
    for (const name of ['1', '2', '3']) ask(name);
    ask('other', 'b');
    await settle();
    expect(started).toEqual(['1', '2', 'other']);
  });

  it('frees one place however often it is given back', async () => {
    const first = ask('1');
    for (const name of ['2', '3', '4']) ask(name);
    await settle();
    first.giveBack?.();
    first.giveBack?.();
    await settle();
    expect(started).toEqual(['1', '2', '3']);
  });

  it('refuses at once when as many wait as may wait', async () => {
    for (const name of ['1', '2', 'w1', 'w2', 'w3']) ask(name);
    await settle();
    expect(refused).toEqual([]);
    ask('w4');
    await settle();
    expect(refused).toEqual([new TooManyRequestsError(LIMITS.message)]);
    expect(refused[0]).toBeInstanceOf(TooManyRequestsError);
  });

  it('refuses one that waited too long, and then passes the place to the next in line', async () => {
    const first = ask('1');
    ask('2');
    ask('late');
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs / 2);
    ask('next');
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs / 2 - 1);
    expect(refused).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toBeInstanceOf(TooManyRequestsError);

    first.giveBack?.();
    await settle();
    expect(started).toEqual(['1', '2', 'next']);
    // Started, so the time limit of its wait no longer applies.
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs * 2);
    expect(refused).toHaveLength(1);
  });

  it('takes one whose caller went away out of the line, with the reason', async () => {
    const first = ask('1');
    ask('2');
    const gone = new AbortController();
    ask('gone', 'a', gone.signal);
    ask('next');
    await settle();
    gone.abort(new Error('went away'));
    first.giveBack?.();
    await settle();
    expect(refused).toEqual([new Error('went away')]);
    expect(started).toEqual(['1', '2', 'next']);

    ask('never', 'b', AbortSignal.abort(new Error('gone before')));
    await settle();
    expect(refused).toHaveLength(2);
    expect(started).not.toContain('never');
  });

  it('gives a place above the limit to work that goes on, and none to others until it is below again', async () => {
    const first = ask('1');
    const second = ask('2');
    ask('3');
    await settle();
    const third = limiter.takeAtOnce('a');
    first.giveBack?.();
    await settle();
    expect(started).toEqual(['1', '2']);
    second.giveBack?.();
    await settle();
    expect(started).toEqual(['1', '2', '3']);
    third();
  });

  it('keeps nothing for a key without work', async () => {
    const asked = [ask('1'), ask('2'), ask('3')];
    await settle();
    asked[0]?.giveBack?.();
    await settle();
    asked[1]?.giveBack?.();
    asked[2]?.giveBack?.();
    expect((limiter as unknown as { entries: Map<string, unknown> }).entries.size).toBe(0);
  });
});
