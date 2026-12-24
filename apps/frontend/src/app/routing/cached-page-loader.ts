import { DestroyRef, effect, inject, untracked } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { loadingGate } from '@uxcommon/loading-gate';

import { CachedPageShownService } from './cached-page-shown.service';

export interface CachedPageLoaderOptions<T> {
  /** Read the page's data. Reads the current filters each time it is called. */
  fetch: () => Promise<T>;
  /** Put the data on the page. `background` is true when the page was already showing rows. */
  apply: (data: T, background: boolean) => void;
  /** A load the person is waiting for failed. Background failures are reported by the loader. */
  onError: (err: unknown) => void;
  /** Spinner for loads the person is waiting for. A background refresh never shows it. */
  gate: loadingGate;
  /** Plural name of the rows, for the message shown when a background refresh fails. */
  noun: string;
  /** A count that goes up when another page in this tab saves a record shown here. */
  changed?: () => number;
}

export interface CachedPageLoader {
  /** Load with the spinner: the first load, a filter change, a retry. Replaces any earlier load. */
  load: () => Promise<void>;
  /**
   * Call when an edit, save or drag starts, and call the returned function when it ends. Until then
   * no background refresh is applied, so a reply read before the save cannot undo it on screen. A
   * refresh that was held back runs afterwards.
   */
  hold: () => () => void;
}

/**
 * The one way a page in the route-reuse cache (`data: { shouldReuse: true }`) loads its data.
 *
 * - The page calls `load()` once from `ngOnInit`. When the page is shown again, or `changed` goes
 *   up, the data is read again in the background: no spinner, and the rows stay until the reply.
 * - Only the newest load may change the page.
 * - If a background refresh fails, the rows stay and a message says they may be out of date.
 *
 * It refreshes every time the page is shown again. `changed` cannot rule that out: it counts saves
 * made in this tab only, not those of colleagues, public forms or background jobs.
 *
 * Grids built on `pc-datagrid` do not need this; the grid itself reloads at the same moments and keeps
 * its page, filters and selection. It fires `(reloading)`, on which a page loads its own totals.
 * Must be called in an injection context (a field initializer or the constructor).
 */
export function createCachedPageLoader<T>(options: CachedPageLoaderOptions<T>): CachedPageLoader {
  const shown = inject(CachedPageShownService);
  const alerts = inject(AlertService);
  const readChanged = (): number => options.changed?.() ?? 0;

  let destroyed = false;
  /** False until the page asks for its first load, e.g. never on a page the person may not see. */
  let started = false;
  /** True once data has been put on the page. */
  let hasData = false;
  let latest = 0;
  let inFlight = false;
  let holds = 0;
  let holdCount = 0;
  let wanted = false;
  let seenShown = untracked(shown.count);
  let seenChanged = untracked(readChanged);

  const markSeen = (): void => {
    seenShown = untracked(shown.count);
    seenChanged = untracked(readChanged);
  };

  const run = async (background: boolean): Promise<void> => {
    const id = ++latest;
    const holdCountAtStart = holdCount;
    const isCurrent = (): boolean => id === latest && !destroyed;
    const end = background ? null : options.gate.begin();
    inFlight = true;
    try {
      const data = await options.fetch();
      if (!isCurrent()) return;
      if (hasData && holdCount !== holdCountAtStart) {
        // A save began after this was read, so the reply may not include it. Read again after it.
        wanted = true;
        return;
      }
      options.apply(data, background);
      hasData = true;
    } catch (err) {
      if (!isCurrent()) return;
      if (background) alerts.showError(`We couldn’t refresh ${options.noun}. The list may be out of date.`);
      else options.onError(err);
    } finally {
      end?.();
      if (id === latest) {
        inFlight = false;
        refreshIfWanted();
      }
    }
  };

  const refreshIfWanted = (): void => {
    if (!wanted || inFlight || holds > 0 || destroyed) return;
    wanted = false;
    markSeen();
    // With nothing on the page yet (the first load failed) the person is waiting, so show it.
    void run(hasData);
  };

  const check = (): void => {
    // During a hold, wait: the release below decides.
    if (!started || holds > 0) return;
    if (untracked(shown.count) === seenShown && untracked(readChanged) === seenChanged) return;
    markSeen();
    wanted = true;
    refreshIfWanted();
  };

  effect(() => {
    shown.count();
    readChanged();
    // A microtask later, so a load() started by the same event counts and is not made twice.
    queueMicrotask(check);
  });

  inject(DestroyRef).onDestroy(() => {
    destroyed = true;
  });

  return {
    load: () => {
      started = true;
      wanted = false;
      markSeen();
      return run(false);
    },
    hold: () => {
      holds++;
      holdCount++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds--;
        if (holds > 0) return;
        // The page's own save raised `changed`, and the page already shows that save.
        seenChanged = untracked(readChanged);
        check();
        refreshIfWanted();
      };
    },
  };
}
