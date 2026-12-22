import { afterEach, describe, expect, it, vi } from 'vitest';

import { openPendingWindow } from './pending-window';

describe('openPendingWindow', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens the tab at once, cuts its link back to this page, and sends it to the address later', () => {
    const tab = { opener: window, location: { replace: vi.fn() }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

    const pending = openPendingWindow();
    expect(open).toHaveBeenCalledExactlyOnceWith('', '_blank');
    expect(tab.opener).toBeNull();

    pending.go('https://stripe.test/login');
    expect(tab.location.replace).toHaveBeenCalledWith('https://stripe.test/login');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('closes the empty tab when there is nothing to show', () => {
    const tab = { opener: null, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

    openPendingWindow().close();
    expect(tab.close).toHaveBeenCalled();
  });

  it('tries an ordinary new tab when the browser refused the empty one', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);

    openPendingWindow().go('https://stripe.test/login');
    expect(open).toHaveBeenLastCalledWith('https://stripe.test/login', '_blank', 'noopener');
  });
});
