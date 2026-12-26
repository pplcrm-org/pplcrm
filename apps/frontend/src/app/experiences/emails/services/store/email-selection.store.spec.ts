import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { EmailsService } from '../emails-service';
import { EmailActionsStore } from './email-actions.store';
import { EmailCacheStore } from './email-cache.store';
import { EmailSelectionStore } from './email-selection.store';
import { EmailStateStore } from './email-state.store';

const row = (id: string, status: 'open' | 'closed' = 'open') => ({
  id,
  folder_id: ALL_FOLDERS.INBOX,
  is_favourite: false,
  status,
  updated_at: '2026-07-16T00:00:00.000Z',
});

describe('EmailSelectionStore', () => {
  const canWrite = signal(true);
  const svc = { assignMany: vi.fn(), setStatusMany: vi.fn(), deleteMany: vi.fn(), restoreFromTrash: vi.fn() };
  const alerts = { showSuccess: vi.fn(), showError: vi.fn(), showInfo: vi.fn() };
  const confirm = vi.fn();
  const refreshAfterChange = vi.fn();
  let state: EmailStateStore;
  let store: EmailSelectionStore;

  const undo = () => (alerts.showSuccess.mock.calls.at(-1)?.[1] as { run: () => void }).run();

  beforeEach(() => {
    vi.resetAllMocks();
    canWrite.set(true);
    refreshAfterChange.mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: EmailsService, useValue: svc },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm } },
        { provide: EmailActionsStore, useValue: { refreshAfterChange } },
        { provide: EmailCacheStore, useValue: { invalidateActivities: vi.fn() } },
      ],
    });
    state = TestBed.inject(EmailStateStore);
    store = TestBed.inject(EmailSelectionStore);
    state.activeFolderId.set(ALL_FOLDERS.INBOX);
    state.setEmailsForFolder(ALL_FOLDERS.INBOX, [row('1'), row('2'), row('3', 'closed')]);
  });

  it('ticks one email, then all, then none', () => {
    store.toggle('2');
    expect(store.ids()).toEqual(['2']);
    store.toggleAll();
    expect(store.ids()).toEqual(['1', '2', '3']);
    store.toggleAll();
    expect(store.ids()).toEqual([]);
  });

  it('starts with nothing ticked in another folder, and drops an email that left the list', () => {
    store.toggleAll();
    state.removeEmail('2');
    expect(store.ids()).toEqual(['1', '3']);
    state.activeFolderId.set(ALL_FOLDERS.SENT);
    expect(store.count()).toBe(0);
    state.activeFolderId.set(ALL_FOLDERS.INBOX);
    expect(store.count()).toBe(0);
  });

  it('is not offered to a Viewer, nor in Drafts', () => {
    canWrite.set(false);
    store.toggle('1');
    expect(store.count()).toBe(0);
    canWrite.set(true);
    state.activeFolderId.set(ALL_FOLDERS.DRAFTS);
    expect(store.available()).toBe(false);
  });

  it('marks the ticked emails done; Undo reopens only those that were open', async () => {
    svc.setStatusMany.mockResolvedValueOnce(['1', '2']).mockResolvedValueOnce(['1', '2']);
    store.toggleAll();

    await store.setStatus('closed');

    expect(svc.setStatusMany).toHaveBeenCalledWith(['1', '2', '3'], 'closed');
    expect(alerts.showSuccess).toHaveBeenCalledWith('Marked 2 emails done.', expect.anything());
    expect(state.readEmail('1')?.status).toBe('closed');
    expect(store.count()).toBe(0);
    expect(refreshAfterChange).toHaveBeenCalledTimes(1);

    undo();
    await vi.waitFor(() => expect(refreshAfterChange).toHaveBeenCalledTimes(2));
    expect(svc.setStatusMany).toHaveBeenLastCalledWith(['1', '2'], 'open');
    expect(state.readEmail('1')?.status).toBe('open');
    expect(state.readEmail('3')?.status).toBe('closed');
  });

  it('assigns the ticked emails and names the assignee', async () => {
    svc.assignMany.mockResolvedValue(['1']);
    store.toggle('1');
    await store.assign('9', 'Ana');
    expect(svc.assignMany).toHaveBeenCalledWith(['1'], '9');
    expect(state.readEmail('1')?.assigned_to).toBe('9');
    expect(alerts.showSuccess).toHaveBeenCalledWith('Assigned 1 email to Ana.');
  });

  it('keeps the emails ticked and shows the reason when the server refuses', async () => {
    svc.assignMany.mockRejectedValue(new Error('refused'));
    store.toggle('1');
    await store.assign('9', 'Ana');
    expect(alerts.showError).toHaveBeenCalledWith('refused');
    expect(store.ids()).toEqual(['1']);
    expect(store.busy()).toBe(false);
    expect(refreshAfterChange).not.toHaveBeenCalled();
  });

  it('moves to Trash without asking, and Undo restores', async () => {
    svc.deleteMany.mockResolvedValue(true);
    svc.restoreFromTrash.mockResolvedValue(2);
    store.toggle('1');
    store.toggle('2');
    await store.delete();
    expect(confirm).not.toHaveBeenCalled();
    expect(svc.deleteMany).toHaveBeenCalledWith(['1', '2'], false);
    expect(state.readEmail('1')).toBeUndefined();
    undo();
    await vi.waitFor(() => expect(svc.restoreFromTrash).toHaveBeenCalledWith(['1', '2']));
  });

  it('asks before deleting forever, and deletes nothing when the answer is no', async () => {
    state.setEmailsForFolder(ALL_FOLDERS.TRASH, [row('7')]);
    state.activeFolderId.set(ALL_FOLDERS.TRASH);
    store.toggle('7');
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await store.delete();
    expect(svc.deleteMany).not.toHaveBeenCalled();
    await store.delete();
    expect(svc.deleteMany).toHaveBeenCalledWith(['7'], true);
  });

  it('says so when some emails were no longer in Trash', async () => {
    svc.restoreFromTrash.mockResolvedValue(1);
    store.toggle('1');
    store.toggle('2');
    await store.restore();
    expect(alerts.showInfo).toHaveBeenCalledWith('Restored 1 of 2 emails. The others were no longer in Trash.');
  });
});
