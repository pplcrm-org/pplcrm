import { afterEach, describe, expect, it, vi } from 'vitest';

import { BackgroundJobWorker } from './worker';

/**
 * The worker runs a bounded pool of jobs so one slow job can't block the queue (SECURITY-REVIEW.md
 * 3.5), and looks for the next job once per finished job. This drives the private pool loop with a
 * stubbed `processNextJob`, so nothing here touches the shared queue.
 */
interface WorkerInternals {
  activeJobsCount: number;
  isRunning: boolean;
  maxConcurrency: number;
  drain(): void;
  hangingSearchMs: number;
  processNextJob(onFound?: () => void): Promise<boolean>;
  wakeUp(): void;
}

const asInternals = (w: BackgroundJobWorker): WorkerInternals => w as unknown as WorkerInternals;

/** Long enough for a search or a drain that was due at once to have happened. */
const SOON_MS = 50;
const soon = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, SOON_MS));

/** A queue of `waiting` jobs that each run until `finishOne` is called. */
function startPool(waiting: number) {
  const worker = new BackgroundJobWorker();
  const w = asInternals(worker);
  const running: (() => void)[] = [];
  const state = { searches: 0, waiting };
  vi.spyOn(w, 'processNextJob').mockImplementation(async (onFound) => {
    state.searches++;
    await Promise.resolve();
    if (state.waiting <= 0) return false;
    state.waiting--;
    onFound?.();
    await new Promise<void>((resolve) => running.push(resolve));
    return true;
  });
  w.isRunning = true;
  w.drain();
  return { finishOne: () => running.shift()?.(), running, state, w, worker };
}

describe('BackgroundJobWorker pool', () => {
  const workers: WorkerInternals[] = [];
  const start = (waiting: number): ReturnType<typeof startPool> => {
    const pool = startPool(waiting);
    workers.push(pool.w);
    return pool;
  };

  afterEach(() => {
    for (const w of workers.splice(0)) w.isRunning = false;
    vi.restoreAllMocks();
  });

  it('caps in-flight jobs at maxConcurrency and drains the whole queue', async () => {
    const worker = new BackgroundJobWorker();
    const w = asInternals(worker);
    workers.push(w);

    const total = 20;
    let remaining = total;
    let inFlight = 0;
    let observedMax = 0;
    let processed = 0;

    vi.spyOn(w, 'processNextJob').mockImplementation(async (onFound) => {
      if (remaining <= 0) return false; // queue empty
      remaining--;
      onFound?.();
      inFlight++;
      observedMax = Math.max(observedMax, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      processed++;
      return true;
    });

    w.isRunning = true;
    w.drain();

    await vi.waitFor(() => expect(processed).toBe(total), { timeout: 2000 });

    // The cap is the correctness bound: exceeding it is the bug this spec exists to catch.
    // Requiring EXACT saturation is scheduler-dependent — with 5ms stub jobs a starved runner
    // can drain the queue without ever having all slots busy at one instant — so the lower
    // bound only pins that the pool actually runs jobs concurrently.
    expect(observedMax).toBeLessThanOrEqual(w.maxConcurrency);
    expect(observedMax).toBeGreaterThan(1);
  });

  it('fills every slot at once, with one search per slot and none while all are busy', async () => {
    const { running, state, w } = start(10);
    await vi.waitFor(() => expect(running).toHaveLength(w.maxConcurrency));
    w.wakeUp();
    await soon();
    expect(state.searches).toBe(w.maxConcurrency);
    expect(running).toHaveLength(w.maxConcurrency);
  });

  it('searches once after a finished job when nothing else may run', async () => {
    const { finishOne, running, state } = start(1);
    await vi.waitFor(() => expect(running).toHaveLength(1));
    await soon();
    const before = state.searches;
    finishOne();
    await soon();
    expect(state.searches - before).toBe(1);
  });

  it('refills the slot of a finished job at once, and searches no further than that slot', async () => {
    const { finishOne, running, state, w } = start(10);
    await vi.waitFor(() => expect(running).toHaveLength(w.maxConcurrency));
    const before = state.searches;
    finishOne();
    await vi.waitFor(() => expect(state.searches - before).toBe(1));
    await soon();
    expect(running).toHaveLength(w.maxConcurrency);
    expect(state.searches - before).toBe(1);
  });

  it('searches again when a job arrives during a search that finds nothing', async () => {
    const worker = new BackgroundJobWorker();
    const w = asInternals(worker);
    workers.push(w);
    const answers: ((found: boolean) => void)[] = [];
    vi.spyOn(w, 'processNextJob').mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    w.isRunning = true;
    w.drain();
    expect(answers).toHaveLength(1);

    w.wakeUp();
    await soon();
    expect(answers).toHaveLength(1); // one search at a time
    answers[0]?.(false);
    await vi.waitFor(() => expect(answers).toHaveLength(2));

    // Nothing arrived during the second one, so the next search is the idle poll.
    answers[1]?.(false);
    await soon();
    expect(answers).toHaveLength(2);
  });

  it('starts another search when one hangs, and the hanging one does not end it', async () => {
    const worker = new BackgroundJobWorker();
    const w = asInternals(worker);
    workers.push(w);
    w.hangingSearchMs = 3 * SOON_MS;
    const answers: ((found: boolean) => void)[] = [];
    vi.spyOn(w, 'processNextJob').mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    w.isRunning = true;
    w.drain();
    await soon();
    expect(answers).toHaveLength(1); // not hanging yet
    await vi.waitFor(() => expect(answers).toHaveLength(2));

    answers[0]?.(false);
    w.wakeUp();
    await soon();
    expect(answers).toHaveLength(2); // the second search is still under way
    answers[1]?.(false);
    await vi.waitFor(() => expect(answers).toHaveLength(3));
  });

  it('stop() waits for the search under way and starts no other', async () => {
    const worker = new BackgroundJobWorker();
    const w = asInternals(worker);
    let answer: (found: boolean) => void = () => undefined;
    const search = vi.spyOn(w, 'processNextJob').mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    w.isRunning = true;
    w.drain();
    w.wakeUp();
    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    await soon();
    expect(stopped).toBe(false);
    answer(false);
    await stopping;
    await soon();
    expect(search).toHaveBeenCalledTimes(1);
    expect(w.activeJobsCount).toBe(0);
  });
});
