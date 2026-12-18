import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { claimStorageForUser } from './account-scoped-storage';

const GRID_KEY = 'pcdg:/people';
const NAV_KEY = 'pc-record-nav:/people';

describe('claimStorageForUser (ARCH-1)', () => {
  const savedGrid = (): unknown => JSON.parse(localStorage.getItem(GRID_KEY) ?? 'null');

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    claimStorageForUser('user-a');
    localStorage.setItem(GRID_KEY, JSON.stringify({ filters: { email: 'donor@a.example' }, order: ['email', 'name'] }));
    localStorage.setItem('pc-theme', 'dark');
    sessionStorage.setItem(NAV_KEY, JSON.stringify({ ids: ['1', '2'], total: 2 }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('drops grid filters and record lists for another user, and keeps layout and theme', () => {
    claimStorageForUser('user-b');

    expect(savedGrid()).toEqual({ filters: {}, order: ['email', 'name'] });
    expect(sessionStorage.getItem(NAV_KEY)).toBeNull();
    expect(localStorage.getItem('pc-theme')).toBe('dark');
  });

  it('keeps everything when the same user signs in again', () => {
    claimStorageForUser('user-a');

    expect(savedGrid()).toEqual({ filters: { email: 'donor@a.example' }, order: ['email', 'name'] });
    expect(sessionStorage.getItem(NAV_KEY)).not.toBeNull();
  });

  it('clears a tab whose own storage is stale although another tab already claimed localStorage', () => {
    localStorage.setItem('pc-storage-owner', 'user-b');

    claimStorageForUser('user-b');

    expect(sessionStorage.getItem(NAV_KEY)).toBeNull();
  });

  it('removes unreadable grid state and survives blocked storage', () => {
    localStorage.setItem(GRID_KEY, '{not json');
    claimStorageForUser('user-b');
    expect(localStorage.getItem(GRID_KEY)).toBeNull();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied');
    });
    expect(() => claimStorageForUser('user-c')).not.toThrow();
  });
});
