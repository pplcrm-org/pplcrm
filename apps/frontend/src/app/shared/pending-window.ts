/** A browser tab opened before its address is known. */
export interface PendingWindow {
  /** Send the tab to its address. */
  go: (url: string) => void;
  /** Close the tab, because there is nothing to show. */
  close: () => void;
}

/**
 * Open an empty tab straight away, to be sent to an address that a request will return.
 *
 * Browsers allow a new tab only as a direct result of a click. After waiting for a request the
 * click no longer counts and the tab is blocked, so call this before the first `await`.
 */
export function openPendingWindow(): PendingWindow {
  // Not 'noopener': with it window.open returns null and the tab could not be sent anywhere.
  const tab = window.open('', '_blank');
  // Cut the link back to this page, which is what 'noopener' would have done.
  if (tab) tab.opener = null;
  return {
    go: (url) => {
      if (tab) tab.location.replace(url);
      else window.open(url, '_blank', 'noopener');
    },
    close: () => tab?.close(),
  };
}
