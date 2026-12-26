// _loading-gate.ts
import { type Signal, signal } from '@angular/core';

export type loadingGate = {
  /**
   * Spinner visibility — intentionally delayed by `delay` ms and held for
   * `minDuration` ms to suppress flicker. Bind this to spinners ONLY; it can stay
   * false for a whole sub-`delay` operation, so it is not a truthful "did work
   * happen" signal.
   */
  visible: ReturnType<typeof signal<boolean>>;

  /**
   * True once the first operation has COMPLETED — ungated, so it flips even for a
   * fast operation that never trips `visible`. Set when a load finishes (not when
   * it begins), so the data it produced is already in place. Use this for
   * "has loaded at least once" state (first-load gating, skeleton-vs-empty)
   * instead of watching `visible`.
   *
   * A run that called `fail()` does not set it: a list that could not be read is not
   * an empty list, so `loaded() && rows().length === 0` stays a true "nothing here".
   */
  loaded: Signal<boolean>;

  /**
   * True after a run that called `fail()`, until a later run ends without it. It stays true
   * while the retry is in flight, so the "couldn't load" block does not blink away.
   * Check it only where there is nothing to show: after a failed REFETCH the old rows
   * are still on screen and a toast is enough.
   */
  failed: Signal<boolean>;

  /**
   * True while at least one operation is in flight — immediate and ungated,
   * unlike `visible`. Use it to choose skeleton-vs-empty on surfaces that
   * refetch after their first load (an empty list only means "no data" when
   * nothing is fetching). Never bind it to spinners; that is what the
   * delayed `visible` is for.
   */
  active: Signal<boolean>;

  /**
   * Starts an operation. `using _ = gate.begin();` ends it when the enclosing block is left,
   * by any route. Call the returned function instead when the end is not the end of a block.
   */
  begin(): LoadingOperation;

  /** The server's own reason for the last failed run (a refusal), when it gave one. Null when not failed. */
  failedReason: Signal<string | null>;

  /**
   * Call in the `catch` of a load, before the operation ends. Not for failed saves.
   * Pass the server's reason when it refused the request, so the page can say why.
   */
  fail(reason?: string): void;
};

export type LoadingOperation = (() => void) & Disposable;

/**
 * Safari has no `Symbol.dispose` yet, and the code TypeScript emits for `using` throws without it.
 * It lives here because no page can begin an operation without loading this file.
 */
if (!Symbol.dispose) {
  Object.defineProperty(Symbol, 'dispose', { value: Symbol.for('Symbol.dispose') });
}

export function createLoadingGate(options?: { delay?: number; minDuration?: number }): loadingGate {
  const delay = options?.delay ?? 300; // ms before showing
  const minDuration = options?.minDuration ?? 300; // ms the _loading stays once visible

  const visible = signal(false);
  const loaded = signal(false);
  const failed = signal(false);
  const active = signal(false);
  const failedReason = signal<string | null>(null);
  let runFailed = false;
  let runReason: string | null = null;
  let pendingCount = 0;
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let shownAt = 0;

  const clearShowTimer = () => {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  };
  const clearHideTimer = () => {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  function scheduleShow() {
    clearShowTimer();
    showTimer = setTimeout(() => {
      showTimer = null;
      if (pendingCount > 0 && !visible()) {
        visible.set(true);
        shownAt = performance.now();
      }
    }, delay);
  }

  function scheduleHide() {
    clearHideTimer();
    if (!visible()) return; // never shown → nothing to hide

    const remaining = Math.max(0, minDuration - (performance.now() - shownAt));
    hideTimer = setTimeout(() => {
      if (pendingCount === 0) visible.set(false);
    }, remaining);
  }

  function begin(): LoadingOperation {
    pendingCount++;
    active.set(true);
    if (pendingCount === 1) {
      // First operation: start the delayed show
      scheduleShow();
    }
    // Return disposer
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      pendingCount--;
      failed.set(runFailed);
      failedReason.set(runReason);
      if (!runFailed) loaded.set(true); // an operation has completed — its result is now in place
      if (pendingCount <= 0) {
        pendingCount = 0;
        runFailed = false;
        runReason = null;
        active.set(false);
        // If we never showed, cancel the show timer so _loading never appears
        clearShowTimer();
        scheduleHide(); // hides now or after minDuration
      }
    };
    return Object.assign(end, { [Symbol.dispose]: end });
  }

  function fail(reason?: string) {
    runFailed = true;
    runReason ??= reason ?? null;
  }

  return { begin, fail, visible, loaded, failed, failedReason, active };
}
