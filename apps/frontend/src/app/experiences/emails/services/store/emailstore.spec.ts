import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { EmailsService } from '../emails-service';
import { EmailActionsStore } from './email-actions.store';
import { EmailCacheStore } from './email-cache.store';
import { EmailFoldersStore } from './email-folders.store';
import { EmailStateStore } from './email-state.store';
import { EmailsStore } from './emailstore';

function setup(folderId: string, emailSvc: Record<string, unknown> = {}) {
  const actions = {
    deleteEmail: vi.fn().mockResolvedValue(undefined),
    toggleEmailReadStatus: vi.fn().mockResolvedValue(undefined),
  };
  const confirm = vi.fn().mockResolvedValue(false);
  const alerts = { showError: vi.fn(), showSuccess: vi.fn() };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      EmailsStore,
      EmailStateStore,
      { provide: Router, useValue: { navigate: vi.fn() } },
      { provide: AlertService, useValue: alerts },
      { provide: ConfirmDialogService, useValue: { confirm } },
      { provide: EmailActionsStore, useValue: actions },
      { provide: EmailCacheStore, useValue: {} },
      { provide: CampaignContextService, useValue: { activeCampaignId: () => 'camp-a' } },
      { provide: EmailsService, useValue: emailSvc },
      {
        provide: EmailFoldersStore,
        useValue: {
          allFolders: () => [],
          currentSelectedFolderId: () => folderId,
          hasMore: () => true,
          isLoadingMore: () => false,
          isLoading: () => false,
          isFetching: () => false,
          sortOrder: () => 'newest',
          searchText: () => '',
          refreshFolder: vi.fn().mockResolvedValue(undefined),
          refreshFolderCounts: vi.fn().mockResolvedValue(undefined),
        },
      },
    ],
  });
  const state = TestBed.inject(EmailStateStore);
  state.activeFolderId.set(folderId);
  state.setEmailsForFolder(folderId, [
    { id: '1', folder_id: folderId, is_favourite: false, is_read: false, updated_at: '2026-12-01T00:00:00Z' },
  ]);
  const store = TestBed.inject(EmailsStore);
  return { store, state, actions, confirm, alerts };
}

describe('EmailsStore.deleteEmail', () => {
  it('asks before deleting an email in Trash forever, and does nothing when cancelled', async () => {
    const { store, actions, confirm } = setup(ALL_FOLDERS.TRASH);
    await expect(store.deleteEmail('1')).resolves.toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actions.deleteEmail).not.toHaveBeenCalled();

    confirm.mockResolvedValueOnce(true);
    await expect(store.deleteEmail('1')).resolves.toBe(true);
    expect(actions.deleteEmail).toHaveBeenCalledWith('1', { permanent: true });
  });

  it('moves an email outside Trash to Trash without asking', async () => {
    const { store, actions, confirm } = setup(ALL_FOLDERS.INBOX);
    await store.deleteEmail('1');
    expect(confirm).not.toHaveBeenCalled();
    expect(actions.deleteEmail).toHaveBeenCalledWith('1');
  });
});

describe('EmailsStore marks read only an email the user chose', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('leaves an automatically selected email unread', async () => {
    const { store, actions } = setup(ALL_FOLDERS.INBOX);
    store.selectEmail({ id: '1' });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(1500);
    TestBed.tick();
    expect(actions.toggleEmailReadStatus).not.toHaveBeenCalled();
  });

  it('marks a chosen email read after a moment', async () => {
    const { store, actions } = setup(ALL_FOLDERS.INBOX);
    store.selectEmail({ id: '1' }, { chosen: true });
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(1500);
    TestBed.tick();
    expect(actions.toggleEmailReadStatus).toHaveBeenCalledWith('1', true);
  });
});

// Found with shared2-2: a slow "Mark as spam" closed the email the user had opened meanwhile.
describe('EmailsStore.closeMovedEmail', () => {
  it('keeps an email the user opened during the move', () => {
    const { store } = setup(ALL_FOLDERS.INBOX);
    store.selectEmail({ id: '2' }, { chosen: true });
    store.closeMovedEmail('1');
    expect(store.currentSelectedEmailId()).toBe('2');
  });

  it.each([
    ['the moved email itself', '1', true],
    ['the next row, which the list selected on its own', '2', false],
  ])('ends the selection of %s', (_label, id, chosen) => {
    const { store } = setup(ALL_FOLDERS.INBOX);
    store.selectEmail({ id }, { chosen });
    store.closeMovedEmail('1');
    expect(store.currentSelectedEmailId()).toBeNull();
  });
});

// inbox-edge-4: "Sync now" only queues the sync, so the result is what the mailboxes say afterwards.
describe('EmailsStore.syncEmails', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const google = { provider: 'Google', syncing: false, failed: false, needsReconnect: false };

  /** Runs a sync whose status checks answer `states` in turn; the last answer repeats. */
  async function sync(states: unknown[], started: object = { failedProviders: [], needsReconnect: false }) {
    const getMailboxSyncStates = vi.fn();
    states.slice(0, -1).forEach((s) => getMailboxSyncStates.mockResolvedValueOnce(s));
    getMailboxSyncStates.mockResolvedValue(states.at(-1));
    const { store, alerts } = setup(ALL_FOLDERS.INBOX, {
      syncEmails: vi.fn().mockResolvedValue(started),
      getMailboxSyncStates,
    });
    const run = store.syncEmails();
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    await run;
    return { store, alerts, getMailboxSyncStates };
  }

  it('says the inbox is synced, without a count the server never gives', async () => {
    const { store, alerts } = await sync([[{ ...google, syncing: true }], [google]]);
    expect(alerts.showSuccess).toHaveBeenCalledExactlyOnceWith('Inbox synced');
    expect(store.lastSyncedAt()).not.toBeNull();
  });

  it.each([
    ['failed', { ...google, failed: true }, 'We couldn’t sync your Google mail. Try again.'],
    [
      'must be reconnected',
      { ...google, failed: true, needsReconnect: true },
      'We couldn’t sync your Google mail. Reconnect the account under Workspace → Email sync.',
    ],
  ])('shows an error, not success, for a mailbox that %s', async (_what, state, message) => {
    const { store, alerts } = await sync([[{ ...google, provider: 'Microsoft' }, state]]);
    expect(alerts.showError).toHaveBeenCalledExactlyOnceWith(message);
    expect(alerts.showSuccess).not.toHaveBeenCalled();
    expect(store.lastSyncedAt()).toBeNull();
  });

  it('uses the outcome stored just after the sync ended, not the one from before', async () => {
    const failedLate = await sync([[google], [{ ...google, failed: true }]]);
    expect(failedLate.alerts.showError).toHaveBeenCalledExactlyOnceWith(
      'We couldn’t sync your Google mail. Try again.',
    );
    expect(failedLate.alerts.showSuccess).not.toHaveBeenCalled();

    const clearedLate = await sync([[{ ...google, failed: true }], [google]]);
    expect(clearedLate.alerts.showSuccess).toHaveBeenCalledExactlyOnceWith('Inbox synced');
    expect(clearedLate.alerts.showError).not.toHaveBeenCalled();
  });

  it('names a mailbox once when it both failed to start and holds an error', async () => {
    const { alerts } = await sync([[{ ...google, failed: true }]], {
      failedProviders: ['Google'],
      needsReconnect: false,
    });
    expect(alerts.showError).toHaveBeenCalledExactlyOnceWith('We couldn’t sync your Google mail. Try again.');
  });

  it('keeps asking while the status cannot be read, and never calls that synced', async () => {
    const recovered = await sync([null, null, [google]]);
    // Two unreadable checks, the one that found it finished, and the second look at the outcome.
    expect(recovered.getMailboxSyncStates).toHaveBeenCalledTimes(4);
    expect(recovered.alerts.showSuccess).toHaveBeenCalledExactlyOnceWith('Inbox synced');

    const never = await sync([null]);
    expect(never.alerts.showSuccess).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('still running'));
    expect(never.store.lastSyncedAt()).toBeNull();
  });
});
