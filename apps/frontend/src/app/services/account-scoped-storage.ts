/**
 * Browser storage outlives a session, so some of what the app saves there belongs to one account
 * and must not be applied to the next one that signs in on the same browser.
 *
 * Column layout, theme, sidebar state and pinned menu items describe the screen, not a workspace's
 * data, and are deliberately kept.
 */

const OWNER_KEY = 'pc-storage-owner';
/** Saved grid state (see GridStoreService). Its `filters` hold values typed or picked by the user. */
const GRID_STATE_PREFIX = 'pcdg:';
/** Record ids a grid handed to the detail pages (see RecordNavigationService). */
const RECORD_NAV_PREFIX = 'pc-record-nav:';

/**
 * Call with the signed-in user's id before any page renders. When the storage was last used by
 * somebody else, or by nobody on record, drops saved grid filters and record navigation lists.
 *
 * Each storage carries its own owner: sessionStorage is per tab, so a tab can still hold the
 * previous account's lists after another tab has claimed localStorage.
 */
export function claimStorageForUser(userId: string): void {
  for (const getStorage of [() => localStorage, () => sessionStorage]) {
    try {
      const storage = getStorage();
      if (storage.getItem(OWNER_KEY) === userId) continue;
      dropAccountData(storage);
      storage.setItem(OWNER_KEY, userId);
    } catch {
      // Storage blocked or full. Sign-in must not fail because of saved preferences.
    }
  }
}

function dropAccountData(storage: Storage): void {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    if (key?.startsWith(RECORD_NAV_PREFIX)) storage.removeItem(key);
    if (key?.startsWith(GRID_STATE_PREFIX)) dropGridFilters(storage, key);
  }
}

function dropGridFilters(storage: Storage, key: string): void {
  const raw = storage.getItem(key);
  storage.removeItem(key);
  try {
    const state: unknown = JSON.parse(raw ?? '');
    if (typeof state !== 'object' || state === null) return;
    storage.setItem(key, JSON.stringify({ ...state, filters: {} }));
  } catch {
    // Unreadable state is simply gone.
  }
}
