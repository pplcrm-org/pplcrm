import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { EmailsService } from '../emails-service';
import { EmailActionsStore } from './email-actions.store';
import { EmailCacheStore } from './email-cache.store';
import { EmailFoldersStore } from './email-folders.store';
import { EmailStateStore } from './email-state.store';
import { EmailsStore } from './emailstore';

function setup(folderId: string) {
  const actions = {
    deleteEmail: vi.fn().mockResolvedValue(undefined),
    toggleEmailReadStatus: vi.fn().mockResolvedValue(undefined),
  };
  const confirm = vi.fn().mockResolvedValue(false);
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      EmailsStore,
      EmailStateStore,
      { provide: Router, useValue: { navigate: vi.fn() } },
      { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
      { provide: ConfirmDialogService, useValue: { confirm } },
      { provide: EmailActionsStore, useValue: actions },
      { provide: EmailCacheStore, useValue: {} },
      { provide: EmailsService, useValue: {} },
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
  return { store, state, actions, confirm };
}

describe('EmailsStore.deleteEmail', () => {
  it('asks before deleting an email in Trash forever, and does nothing when cancelled', async () => {
    const { store, actions, confirm } = setup(ALL_FOLDERS.TRASH);
    await expect(store.deleteEmail('1')).resolves.toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actions.deleteEmail).not.toHaveBeenCalled();

    confirm.mockResolvedValueOnce(true);
    await expect(store.deleteEmail('1')).resolves.toBe(true);
    expect(actions.deleteEmail).toHaveBeenCalledWith('1');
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
