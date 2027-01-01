import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Router } from '@angular/router';

import { SPECIAL_FOLDERS, type ServerEmail } from '../../../../../../../../libs/common/src/lib/emails';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { EmailsService } from '../emails-service';
import { AUTO_REFRESH_INTERVAL_MS, EmailFoldersStore } from './email-folders.store';
import { EmailStateStore } from './email-state.store';

/** Mirrors the page-size constants in email-folders.store.ts. */
const INITIAL_PAGE_SIZE = 50;
const NEXT_PAGE_SIZE = 25;

const FOLDER = 'inbox';

/** `count` server rows with ids startAt+1 … startAt+count (as the backend would page them). */
function rows(count: number, startAt = 0, folderId = FOLDER): ServerEmail[] {
  return Array.from({ length: count }, (_, i) => ({
    id: String(startAt + i + 1),
    folder_id: folderId,
    subject: `Email ${startAt + i + 1}`,
    is_favourite: false,
    updated_at: '2026-07-01T00:00:00.000Z',
  }));
}

describe('EmailFoldersStore paging', () => {
  let getEmails: ReturnType<typeof vi.fn>;
  let getFoldersWithCounts: ReturnType<typeof vi.fn>;
  let campaignId = 'camp-a';
  let store: EmailFoldersStore;
  let state: EmailStateStore;

  beforeEach(() => {
    TestBed.resetTestingModule();
    getEmails = vi.fn();
    getFoldersWithCounts = vi.fn().mockResolvedValue([]);
    campaignId = 'camp-a';
    TestBed.configureTestingModule({
      providers: [
        EmailFoldersStore,
        EmailStateStore,
        { provide: EmailsService, useValue: { getEmails, getFoldersWithCounts } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: vi.fn().mockResolvedValue(undefined), activeCampaignId: () => campaignId },
        },
        { provide: Router, useValue: { url: '/inbox' } },
      ],
    });
    store = TestBed.inject(EmailFoldersStore);
    state = TestBed.inject(EmailStateStore);
    store.currentSelectedFolderId.set(FOLDER);
    state.activeFolderId.set(FOLDER);
  });

  // enterInbox starts the auto-refresh timer; never leave it running into the next test.
  afterEach(() => store.stopAutoRefresh());

  it('loads the first page and keeps hasMore on when the page is full', async () => {
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));

    await store.loadEmailsForFolder(FOLDER);

    expect(getEmails).toHaveBeenCalledWith(FOLDER, INITIAL_PAGE_SIZE, 0, 'newest', undefined);
    expect(state.emailIdsByFolderId()[FOLDER]).toHaveLength(INITIAL_PAGE_SIZE);
    expect(store.hasMore()).toBe(true);
  });

  it('turns hasMore off on a short first page and never fetches again', async () => {
    getEmails.mockResolvedValueOnce(rows(3));

    await store.loadEmailsForFolder(FOLDER);
    expect(store.hasMore()).toBe(false);

    await store.loadNextPage();
    expect(getEmails).toHaveBeenCalledTimes(1); // quiet end-of-list: no extra call
  });

  it('appends the next page at the current offset without losing order or selection', async () => {
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));
    await store.loadEmailsForFolder(FOLDER);
    state.selectEmail({ id: '7' });

    getEmails.mockResolvedValueOnce(rows(NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE));
    await store.loadNextPage();

    expect(getEmails).toHaveBeenLastCalledWith(FOLDER, NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE, 'newest', undefined);
    const ids = state.emailIdsByFolderId()[FOLDER] ?? [];
    expect(ids).toHaveLength(INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE);
    expect(ids[0]).toBe('1'); // existing rows untouched…
    expect(ids[INITIAL_PAGE_SIZE]).toBe(String(INITIAL_PAGE_SIZE + 1)); // …new rows appended after them
    expect(state.currentSelectedEmailId()).toBe('7'); // selection survives the append
    expect(store.hasMore()).toBe(true);
  });

  it('turns hasMore off when the next page comes back short', async () => {
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));
    await store.loadEmailsForFolder(FOLDER);

    getEmails.mockResolvedValueOnce(rows(4, INITIAL_PAGE_SIZE));
    await store.loadNextPage();

    expect(store.hasMore()).toBe(false);
    await store.loadNextPage();
    expect(getEmails).toHaveBeenCalledTimes(2);
  });

  it('does not append a row that is already loaded (offset drift stays visible-duplicate-free)', async () => {
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));
    await store.loadEmailsForFolder(FOLDER);

    // A new email arriving on the server shifts offsets, so the next page can
    // re-contain the last already-loaded row. It must not show twice.
    getEmails.mockResolvedValueOnce(rows(NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE - 1));
    await store.loadNextPage();

    const ids = state.emailIdsByFolderId()[FOLDER] ?? [];
    expect(ids).toHaveLength(INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE - 1);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('ignores a second loadNextPage while one is already in flight', async () => {
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));
    await store.loadEmailsForFolder(FOLDER);

    let resolveFetch: (value: ServerEmail[]) => void = () => undefined;
    getEmails.mockReturnValueOnce(
      new Promise<ServerEmail[]>((resolve) => {
        resolveFetch = resolve;
      }),
    );

    const first = store.loadNextPage();
    const second = store.loadNextPage(); // rapid scroll event — must be a no-op
    resolveFetch(rows(NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE));
    await Promise.all([first, second]);

    expect(getEmails).toHaveBeenCalledTimes(2); // 1 initial + 1 next page
  });

  it('drops a late next-page result if the user switched folders meanwhile', async () => {
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));
    await store.loadEmailsForFolder(FOLDER);

    let resolveFetch: (value: ServerEmail[]) => void = () => undefined;
    getEmails.mockReturnValueOnce(
      new Promise<ServerEmail[]>((resolve) => {
        resolveFetch = resolve;
      }),
    );

    const pending = store.loadNextPage();
    store.currentSelectedFolderId.set('sent'); // user navigates away mid-fetch
    resolveFetch(rows(NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE));
    await pending;

    expect(state.emailIdsByFolderId()[FOLDER]).toHaveLength(INITIAL_PAGE_SIZE); // stale page not landed
  });

  it('reloads after a change with as many rows as are loaded, so scrolled pages stay', async () => {
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));
    await store.loadEmailsForFolder(FOLDER);
    getEmails.mockResolvedValueOnce(rows(NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE));
    await store.loadNextPage();

    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE));
    await store.refreshFolder(FOLDER);

    expect(getEmails).toHaveBeenLastCalledWith(FOLDER, INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE, 0, 'newest', undefined);
    expect(state.emailIdsByFolderId()[FOLDER]).toHaveLength(INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE);
  });

  it('fetches a reload of more than 100 rows in pages of at most 100', async () => {
    state.setEmailsForFolder(FOLDER, rows(150), false);
    getEmails.mockResolvedValueOnce(rows(100)).mockResolvedValueOnce(rows(50, 100));

    await store.refreshFolder(FOLDER);

    expect(getEmails).toHaveBeenNthCalledWith(1, FOLDER, 100, 0, 'newest', undefined);
    expect(getEmails).toHaveBeenNthCalledWith(2, FOLDER, 50, 100, 'newest', undefined);
    expect(state.emailIdsByFolderId()[FOLDER]).toHaveLength(150);
  });

  it('drops an older reload that answers after a newer one', async () => {
    let resolveOld: (value: ServerEmail[]) => void = () => undefined;
    getEmails.mockReturnValueOnce(
      new Promise<ServerEmail[]>((resolve) => {
        resolveOld = resolve;
      }),
    );
    const older = store.loadEmailsForFolder(FOLDER);
    getEmails.mockResolvedValueOnce(rows(2, 500));
    await store.loadEmailsForFolder(FOLDER);
    resolveOld(rows(3));
    await older;

    expect(state.emailIdsByFolderId()[FOLDER]).toEqual(['501', '502']);
  });

  it('asks the server for the chosen order and starts again from the first page', async () => {
    getEmails.mockResolvedValue(rows(3));
    await store.setSortOrder('oldest');

    expect(getEmails).toHaveBeenLastCalledWith(FOLDER, INITIAL_PAGE_SIZE, 0, 'oldest', undefined);
  });

  describe('search', () => {
    it('asks the server for the trimmed text from the first page, and keeps to it on later pages', async () => {
      getEmails.mockResolvedValue(rows(INITIAL_PAGE_SIZE));
      await store.setSearch('  budget ');
      expect(getEmails).toHaveBeenLastCalledWith(FOLDER, INITIAL_PAGE_SIZE, 0, 'newest', 'budget');

      getEmails.mockResolvedValue(rows(NEXT_PAGE_SIZE, 500));
      await store.loadNextPage();
      expect(getEmails).toHaveBeenLastCalledWith(FOLDER, NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE, 'newest', 'budget');

      await store.refreshFolder(FOLDER);
      expect(getEmails.mock.calls.at(-1)?.[4]).toBe('budget');
    });

    it('does not ask again for the same text, and lists everything when it is cleared', async () => {
      getEmails.mockResolvedValue(rows(3));
      await store.setSearch('budget');
      await store.setSearch('budget ');
      expect(getEmails).toHaveBeenCalledTimes(1);
      await store.setSearch('');
      expect(getEmails).toHaveBeenLastCalledWith(FOLDER, INITIAL_PAGE_SIZE, 0, 'newest', undefined);
    });

    it('drops the answer to an earlier text that arrives after the answer to a later one', async () => {
      let resolveOld: (value: ServerEmail[]) => void = () => undefined;
      getEmails.mockReturnValueOnce(new Promise<ServerEmail[]>((resolve) => (resolveOld = resolve)));
      const older = store.setSearch('bud');
      getEmails.mockResolvedValueOnce(rows(1, 500));
      await store.setSearch('budget');
      resolveOld(rows(3));
      await older;
      expect(state.emailIdsByFolderId()[FOLDER]).toEqual(['501']);
    });

    it('starts again instead of adding a page after rows of another search, when that search failed', async () => {
      getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE));
      await store.loadEmailsForFolder(FOLDER);
      getEmails.mockRejectedValueOnce(new Error('offline'));
      await store.setSearch('budget').catch(() => undefined);
      getEmails.mockResolvedValueOnce(rows(1, 500));
      await store.loadNextPage();
      expect(state.emailIdsByFolderId()[FOLDER]).toEqual(['501']);
    });

    it('ends when a folder is opened', async () => {
      getEmails.mockResolvedValue(rows(3));
      await store.setSearch('budget');
      store.selectFolder({ id: '3' } as never);
      expect(store.searchText()).toBe('');
      expect(getEmails).toHaveBeenLastCalledWith('3', INITIAL_PAGE_SIZE, 0, 'newest', undefined);
    });
  });

  it('enterInbox reloads the open folder, and after a campaign switch clears the old mail and selection', async () => {
    getEmails.mockResolvedValueOnce(rows(3));
    await store.enterInbox();
    expect(getEmails).toHaveBeenCalledTimes(1);
    state.selectEmail({ id: '2' });

    campaignId = 'camp-b';
    let resolveB: (value: ServerEmail[]) => void = () => undefined;
    getEmails.mockReturnValueOnce(
      new Promise<ServerEmail[]>((resolve) => {
        resolveB = resolve;
      }),
    );
    const entering = store.enterInbox();
    await Promise.resolve();
    await Promise.resolve();
    expect(state.emailIdsByFolderId()[FOLDER]).toBeUndefined(); // campaign A's rows are gone at once
    expect(state.currentSelectedEmailId()).toBeNull();
    resolveB(rows(1, 900));
    await entering;
    expect(state.emailIdsByFolderId()[FOLDER]).toEqual(['901']);
  });
});

describe('EmailFoldersStore auto-refresh', () => {
  let getEmails: ReturnType<typeof vi.fn>;
  let getFoldersWithCounts: ReturnType<typeof vi.fn>;
  let router: { url: string };
  let visibility: DocumentVisibilityState;
  let store: EmailFoldersStore;
  let state: EmailStateStore;

  const tick = (): Promise<unknown> => vi.advanceTimersByTimeAsync(AUTO_REFRESH_INTERVAL_MS);
  const setVisibility = (v: DocumentVisibilityState): void => {
    visibility = v;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    TestBed.resetTestingModule();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    router = { url: '/inbox' };
    getEmails = vi.fn().mockResolvedValue(rows(INITIAL_PAGE_SIZE));
    getFoldersWithCounts = vi.fn().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        EmailFoldersStore,
        EmailStateStore,
        { provide: EmailsService, useValue: { getEmails, getFoldersWithCounts } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: vi.fn().mockResolvedValue(undefined), activeCampaignId: () => 'camp-a' },
        },
        { provide: Router, useValue: router },
      ],
    });
    store = TestBed.inject(EmailFoldersStore);
    state = TestBed.inject(EmailStateStore);
    store.currentSelectedFolderId.set(FOLDER);
    state.activeFolderId.set(FOLDER);
    await store.enterInbox();
    getEmails.mockClear();
    getFoldersWithCounts.mockClear();
  });

  afterEach(() => {
    store.stopAutoRefresh();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reloads the counts and the open folder every interval, keeping scrolled pages and the selection', async () => {
    getEmails.mockResolvedValueOnce(rows(NEXT_PAGE_SIZE, INITIAL_PAGE_SIZE));
    await store.loadNextPage(); // 75 rows loaded
    state.selectEmail({ id: '60' });
    getEmails.mockClear();
    getEmails.mockResolvedValueOnce(rows(INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE));

    await tick();

    expect(getFoldersWithCounts).toHaveBeenCalledTimes(1);
    expect(getEmails).toHaveBeenCalledWith(FOLDER, INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE, 0, 'newest', undefined);
    expect(state.emailIdsByFolderId()[FOLDER]).toHaveLength(INITIAL_PAGE_SIZE + NEXT_PAGE_SIZE);
    expect(state.currentSelectedEmailId()).toBe('60');
  });

  it('does nothing before the interval has passed', async () => {
    await vi.advanceTimersByTimeAsync(AUTO_REFRESH_INTERVAL_MS - 1);
    expect(getFoldersWithCounts).not.toHaveBeenCalled();
    expect(getEmails).not.toHaveBeenCalled();
  });

  it('skips a tick while a reload is still running', async () => {
    let finish: (v: ServerEmail[]) => void = () => undefined;
    getEmails.mockReturnValueOnce(new Promise<ServerEmail[]>((resolve) => (finish = resolve)));
    const reloading = store.refreshFolder(FOLDER);

    await tick();
    expect(getFoldersWithCounts).not.toHaveBeenCalled();

    finish(rows(INITIAL_PAGE_SIZE));
    await reloading;
    await tick();
    expect(getFoldersWithCounts).toHaveBeenCalledTimes(1);
  });

  it('skips ticks while the tab is hidden and refreshes once when it is visible again', async () => {
    visibility = 'hidden';
    await tick();
    await tick();
    expect(getFoldersWithCounts).not.toHaveBeenCalled();

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(getFoldersWithCounts).toHaveBeenCalledTimes(1);

    // Becoming visible again without a missed tick does not refresh.
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(getFoldersWithCounts).toHaveBeenCalledTimes(1);
  });

  it('stops itself once the user has left the inbox page', async () => {
    router.url = '/people';
    await tick();
    expect(getFoldersWithCounts).not.toHaveBeenCalled();

    router.url = '/inbox?email=5';
    await tick();
    expect(getFoldersWithCounts).not.toHaveBeenCalled(); // the timer is gone
  });

  it('stopAutoRefresh stops the timer and the visibility listener', async () => {
    visibility = 'hidden';
    await tick();
    store.stopAutoRefresh();
    setVisibility('visible');
    await tick();
    expect(getFoldersWithCounts).not.toHaveBeenCalled();
  });

  it('a second start does not add a second timer', async () => {
    store.startAutoRefresh();
    await tick();
    expect(getFoldersWithCounts).toHaveBeenCalledTimes(1);
  });
});

// F3:INB-8, S4:INBOX-5: the sidebar shows this number while the user is on other pages.
describe('EmailFoldersStore count of open emails assigned to the user', () => {
  const campaign = signal<string | null>('office');
  let getFoldersWithCounts: ReturnType<typeof vi.fn>;
  let store: EmailFoldersStore;

  const mine = (count: number) => [{ id: SPECIAL_FOLDERS.ASSIGNED_TO_ME, name: 'Mine', email_count: count }];

  beforeEach(() => {
    campaign.set('office');
    getFoldersWithCounts = vi.fn().mockResolvedValue(mine(4));
    TestBed.configureTestingModule({
      providers: [
        { provide: EmailsService, useValue: { getFoldersWithCounts } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: vi.fn().mockResolvedValue(undefined), activeCampaignId: campaign },
        },
        { provide: Router, useValue: { url: '/people' } },
      ],
    });
    store = TestBed.inject(EmailFoldersStore);
  });

  it('is unknown after a campaign switch until the folders of that campaign were counted', async () => {
    await store.loadAllFoldersWithCounts();
    expect(store.assignedOpenCount()).toBe(4);

    campaign.set('election');
    expect(store.assignedOpenCount()).toBeNull();

    getFoldersWithCounts.mockResolvedValueOnce(mine(1));
    await store.loadAllFoldersWithCounts();
    expect(store.assignedOpenCount()).toBe(1);
  });

  it('ignores the counts of the previous campaign when they arrive last', async () => {
    let answer: (folders: unknown) => void = () => undefined;
    getFoldersWithCounts.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const office = store.loadAllFoldersWithCounts();
    await Promise.resolve();
    campaign.set('election');
    getFoldersWithCounts.mockResolvedValueOnce(mine(1));
    await store.loadAllFoldersWithCounts();
    answer(mine(4));
    await office;
    expect(store.assignedOpenCount()).toBe(1);
    expect(store.allFolders()).toEqual(mine(1));
  });
});
