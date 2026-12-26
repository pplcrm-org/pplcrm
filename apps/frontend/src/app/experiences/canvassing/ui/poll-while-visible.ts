import type { DestroyRef } from '@angular/core';

/** 30 s: a volunteer's phone sends its position every 60 s, so one poll halves the longest wait. */
export const FIELD_POLL_MS = 30_000;

/**
 * Reads field data again every 30 seconds, and at once when the reader comes back to the browser tab.
 * Nothing is read while the tab is hidden, and everything stops when the component is destroyed.
 */
export function pollWhileVisible(refresh: () => Promise<void>, destroyRef: DestroyRef): void {
  const poll = (): void => {
    if (!document.hidden) void refresh();
  };
  const timer = setInterval(poll, FIELD_POLL_MS);
  document.addEventListener('visibilitychange', poll);
  destroyRef.onDestroy(() => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', poll);
  });
}
