import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SessionEnd = typeof import('./session-end');

describe('session-end', () => {
  let sessionEnd: SessionEnd;
  let replace: ReturnType<typeof vi.spyOn>;

  /** A new module instance is what a new document gets; sessionStorage is all that carries over. */
  async function loadDocument(): Promise<SessionEnd> {
    vi.resetModules();
    return import('./session-end');
  }

  beforeEach(async () => {
    sessionStorage.clear();
    sessionEnd = await loadDocument();
    replace = vi.spyOn(sessionEnd.documentLocation, 'replace').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads /signin as a new document and hands it the reason, which is read once', async () => {
    sessionEnd.leaveForSignIn('signed-out-on-device');

    expect(replace).toHaveBeenCalledWith('/signin');
    const next = await loadDocument();
    expect(next.takeSessionEndReason()).toBe('signed-out-on-device');
    expect(next.takeSessionEndReason()).toBeNull();
  });

  it('ignores the 401s that arrive while the page is already leaving', () => {
    sessionEnd.leaveForSignIn('signed-out');
    sessionEnd.leaveForSignIn('expired');

    expect(replace).toHaveBeenCalledTimes(1);
    expect(sessionEnd.takeSessionEndReason()).toBe('signed-out');
  });

  it('leaves again when the browser shows the old document on Back', () => {
    sessionEnd.leaveForSignIn('signed-out');
    replace.mockClear();

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

    expect(replace).toHaveBeenCalledWith('/signin');
  });

  it('reports nothing for an ordinary page load or an unknown stored value', () => {
    expect(sessionEnd.takeSessionEndReason()).toBeNull();

    sessionStorage.setItem('pc-session-end', 'something else');
    expect(sessionEnd.takeSessionEndReason()).toBeNull();
  });
});
