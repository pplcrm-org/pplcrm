import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { documentLocation } from './session-end';
import { claimReloadForStaleBundle, isStaleBundleError, loadPageOfStaleBundle } from './stale-bundle';

describe('isStaleBundleError', () => {
  it.each([
    ['Chrome', 'Failed to fetch dynamically imported module: https://app.pplcrm.com/chunk-BJHSTgRT.js'],
    ['Firefox', 'error loading dynamically imported module'],
    ['Safari', 'Importing a module script failed.'],
    [
      'Chrome MIME refusal',
      'Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
    ],
    [
      'Safari MIME refusal',
      "'text/html' is not a valid JavaScript MIME type for module script 'https://app.pplcrm.com/chunk-DpRChVxP.js'.",
    ],
  ])('recognises the %s wording', (_engine, message) => {
    expect(isStaleBundleError(new TypeError(message))).toBe(true);
  });

  it('recognises a bare string message', () => {
    expect(isStaleBundleError('Failed to fetch dynamically imported module: /chunk-a.js')).toBe(true);
  });

  it('leaves unrelated errors alone', () => {
    expect(isStaleBundleError(new Error('Failed to fetch'))).toBe(false);
    expect(isStaleBundleError(new TypeError('x is not a function'))).toBe(false);
    expect(isStaleBundleError(null)).toBe(false);
    expect(isStaleBundleError({ message: 'Failed to fetch dynamically imported module' })).toBe(false);
  });
});

describe('claimReloadForStaleBundle', () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('grants the first reload', () => {
    expect(claimReloadForStaleBundle()).toBe(true);
  });

  it('refuses a second reload inside the cooldown, so a missing chunk cannot loop', () => {
    expect(claimReloadForStaleBundle()).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(claimReloadForStaleBundle()).toBe(false);
  });

  it('grants again once the cooldown has passed', () => {
    expect(claimReloadForStaleBundle()).toBe(true);
    vi.advanceTimersByTime(31_000);
    expect(claimReloadForStaleBundle()).toBe(true);
  });

  it('refuses when sessionStorage is unavailable — without a marker there is no loop guard', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied');
    });
    expect(claimReloadForStaleBundle()).toBe(false);
  });
});

describe('loadPageOfStaleBundle', () => {
  const missing = new TypeError('Failed to fetch dynamically imported module: /chunk-a.js');
  let assign: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sessionStorage.clear();
    assign = vi.spyOn(documentLocation, 'assign').mockImplementation(() => undefined);
  });

  afterEach(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    vi.restoreAllMocks();
  });

  it('loads the address as a new document, once inside the cooldown', () => {
    loadPageOfStaleBundle({ error: missing, url: '/people' });
    loadPageOfStaleBundle({ error: missing, url: '/tasks' });
    expect(assign.mock.calls).toEqual([['/people']]);
  });

  it('leaves another error alone', () => {
    loadPageOfStaleBundle({ error: new Error('no data'), url: '/people' });
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(assign).not.toHaveBeenCalled();
  });

  // F4:SHR-8. After a failed Back the router moves the browser forward again, and that move cancels
  // a page load that has begun.
  it('starts loading again when the browser moves through its history before the page has gone', () => {
    loadPageOfStaleBundle({ error: missing, url: '/people' });
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(assign.mock.calls).toEqual([['/people'], ['/people']]);

    // The browser asks before it leaves a form with changes. After "Cancel" there, Back is Back again.
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(assign).toHaveBeenCalledTimes(2);
  });
});
