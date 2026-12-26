import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLoadingGate } from './loading-gate';

describe('createLoadingGate', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is neither loaded nor visible before any work begins', () => {
    const gate = createLoadingGate();
    expect(gate.loaded()).toBe(false);
    expect(gate.visible()).toBe(false);
  });

  it('does not report loaded while an operation is still in flight', () => {
    const gate = createLoadingGate({ delay: 300 });
    const end = gate.begin();

    expect(gate.loaded()).toBe(false); // begun, not finished
    expect(gate.visible()).toBe(false); // spinner still delayed

    end();
    expect(gate.loaded()).toBe(true); // completed → result is in place
  });

  // The exact bug this signal exists to prevent: a sub-`delay` operation never
  // trips the spinner, yet consumers must still know a load happened.
  it('reports loaded after a fast operation that never showed the spinner', () => {
    const gate = createLoadingGate({ delay: 300 });
    const end = gate.begin();
    end(); // completes well within the show delay

    vi.advanceTimersByTime(1000);

    expect(gate.visible()).toBe(false); // spinner never appeared
    expect(gate.loaded()).toBe(true); // but the load is known to have completed
  });

  // `active` is the ungated fetch-in-flight flag: it must flip immediately on
  // begin (no show delay) and immediately on completion (no minDuration hold),
  // so skeleton-vs-empty decisions never flash the wrong state.
  it('reports active immediately while work is in flight, without gating delays', () => {
    const gate = createLoadingGate({ delay: 300, minDuration: 300 });
    expect(gate.active()).toBe(false);

    const end = gate.begin();
    expect(gate.active()).toBe(true); // no 300ms wait, unlike visible

    end();
    expect(gate.active()).toBe(false); // no minDuration hold either
  });

  it('stays active until every overlapping operation has finished', () => {
    const gate = createLoadingGate();
    const endA = gate.begin();
    const endB = gate.begin();

    endA();
    expect(gate.active()).toBe(true); // B still running

    endB();
    expect(gate.active()).toBe(false);
  });

  it('shows the spinner for a slow operation and reports loaded once it finishes', () => {
    const gate = createLoadingGate({ delay: 300, minDuration: 300 });
    const end = gate.begin();

    vi.advanceTimersByTime(300);
    expect(gate.visible()).toBe(true);
    expect(gate.loaded()).toBe(false); // still running

    end();
    expect(gate.loaded()).toBe(true);
    vi.advanceTimersByTime(300);
    expect(gate.visible()).toBe(false);
  });

  it('reports a failed load as failed, not as loaded, until a retry succeeds', () => {
    const gate = createLoadingGate();
    const endFirst = gate.begin();
    gate.fail('You can only open lists of your own campaign.');
    endFirst();
    expect(gate.failed()).toBe(true);
    expect(gate.failedReason()).toBe('You can only open lists of your own campaign.');
    expect(gate.loaded()).toBe(false);

    const endRetry = gate.begin();
    expect(gate.failed()).toBe(true); // stays on screen while the retry runs
    endRetry();
    expect(gate.failed()).toBe(false);
    expect(gate.failedReason()).toBeNull();
    expect(gate.loaded()).toBe(true);
  });

  it('stays failed when another load on the same gate succeeds after it', () => {
    const gate = createLoadingGate();
    const endA = gate.begin();
    const endB = gate.begin();
    gate.fail();
    endA();
    endB();
    expect(gate.failed()).toBe(true);
  });

  it('ends a `using` operation when the block is left, by return or by throw', async () => {
    const gate = createLoadingGate();
    const run = async (work: () => Promise<void>): Promise<void> => {
      using _ = gate.begin();
      await work();
    };

    const done = run(() => Promise.resolve());
    expect(gate.active()).toBe(true);
    await done;
    expect(gate.active()).toBe(false);

    await expect(run(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(gate.active()).toBe(false);
  });
});
