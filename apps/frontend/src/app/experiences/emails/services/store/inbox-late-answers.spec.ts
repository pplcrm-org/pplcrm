import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { AuthService } from '../../../../auth/auth-service';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { UserService } from '../../../../services/user.service';
import { EmailList } from '../../ui/email-list/email-list';
import { EmailPrinter } from '../email-printer';
import { EmailsService } from '../emails-service';
import { EmailActionsStore } from './email-actions.store';
import { EmailCacheStore } from './email-cache.store';
import { AUTO_REFRESH_INTERVAL_MS, EmailFoldersStore } from './email-folders.store';
import { EmailStateStore } from './email-state.store';
import { EmailsStore } from './emailstore';

type Row = Record<string, any> & { id: string; folder_id: string };
type ServiceCall =
  | 'getEmails'
  | 'getFoldersWithCounts'
  | 'setFavourite'
  | 'setEmailReadStatus'
  | 'assign'
  | 'delete'
  | 'setStatus'
  | 'syncEmails'
  | 'getMailboxSyncStates';
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
};
const row = (id: number | string, extra: Record<string, unknown> = {}): Row => ({
  id: String(id),
  folder_id: '11',
  subject: `Email ${id}`,
  is_favourite: false,
  is_read: true,
  status: 'open',
  assigned_to: null,
  updated_at: '2026-12-01T00:00:00.000Z',
  ...extra,
});
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/**
 * The inbox stores and the email list together, with answers that arrive late or out of order.
 * REVIEW12, F3:INB-2, 4, 5, 7, 10, 12, 15, 16.
 */
describe('Inbox stores with late answers', () => {
  const campaign = signal<string | null>('A');
  let svc: Record<ServiceCall, Mock<(...args: any[]) => unknown>>;
  let folders: EmailFoldersStore;
  let state: EmailStateStore;
  let store: EmailsStore;

  beforeEach(() => {
    campaign.set('A');
    svc = {
      getEmails: vi.fn().mockResolvedValue([]),
      getFoldersWithCounts: vi.fn().mockResolvedValue([]),
      setFavourite: vi.fn().mockResolvedValue(true),
      setEmailReadStatus: vi.fn().mockResolvedValue(true),
      assign: vi.fn().mockResolvedValue(true),
      delete: vi.fn().mockResolvedValue(true),
      setStatus: vi.fn().mockResolvedValue(true),
      syncEmails: vi.fn(),
      getMailboxSyncStates: vi.fn(),
    };
    TestBed.configureTestingModule({
      imports: [EmailList],
      providers: [
        EmailsStore,
        EmailActionsStore,
        EmailFoldersStore,
        EmailStateStore,
        { provide: EmailCacheStore, useValue: { invalidateActivities: vi.fn() } },
        { provide: EmailsService, useValue: svc },
        { provide: Router, useValue: { url: '/inbox', navigate: vi.fn() } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        {
          provide: CampaignContextService,
          useValue: { ensureLoaded: () => Promise.resolve(), activeCampaignId: campaign },
        },
        { provide: EmailPrinter, useValue: {} },
        { provide: AuthService, useValue: { getUser: () => ({ id: '1' }) } },
        { provide: UserService, useValue: { getUsers: () => Promise.resolve([]) } },
      ],
    });
    folders = TestBed.inject(EmailFoldersStore);
    state = TestBed.inject(EmailStateStore);
    store = TestBed.inject(EmailsStore);
  });
  afterEach(() => {
    folders.stopAutoRefresh();
    vi.useRealTimers();
  });
  const ids = () => store.emailsInSelectedFolder().map((e) => e.id);

  it('shows the emails of a folder clicked while the inbox is still opening (F3:INB-5)', async () => {
    svc['getEmails'].mockImplementation((f: string) => Promise.resolve(f === '3' ? [row(300)] : [row(1)]));
    store.selectFolder({ id: '11' } as any);
    await flush();
    const counts = deferred<any[]>();
    svc['getFoldersWithCounts'].mockReturnValueOnce(counts.promise);
    const sent = deferred<any[]>();
    svc['getEmails'].mockReturnValueOnce(sent.promise);
    const opening = store.enterInbox();
    await flush();
    store.selectFolder({ id: '3' } as any);
    counts.resolve([]);
    await opening;
    sent.resolve([row(300)]);
    await flush();
    expect(store.currentSelectedFolderId()).toBe('3');
    expect(store.emailsFetching()).toBe(false);
    expect(ids()).toEqual(['300']);
  });

  it('shows the emails of a folder clicked after the inbox has opened', async () => {
    svc['getEmails'].mockImplementation((f: string) => Promise.resolve(f === '3' ? [row(300)] : [row(1)]));
    store.selectFolder({ id: '11' } as any);
    await store.enterInbox();
    store.selectFolder({ id: '3' } as any);
    await flush();
    expect(ids()).toEqual(['300']);
  });

  it('keeps a star when a list that was read before it was saved arrives after it (F3:INB-7)', async () => {
    svc['getEmails'].mockResolvedValueOnce([row(1)]);
    store.selectFolder({ id: '11' } as any);
    await flush();
    const list = deferred<any[]>();
    svc['getEmails'].mockReturnValueOnce(list.promise);
    const reload = folders.refreshFolder('11'); // the server reads the row here
    await flush();
    await store.toggleEmailFavoriteStatus('1', true);
    expect(state.readEmail('1')?.is_favourite).toBe(true);
    list.resolve([row(1)]);
    await reload;
    expect(state.readEmail('1')?.is_favourite).toBe(true);
  });

  it('keeps a star in a list that was read after it was saved', async () => {
    svc['getEmails'].mockResolvedValueOnce([row(1)]);
    store.selectFolder({ id: '11' } as any);
    await flush();
    await store.toggleEmailFavoriteStatus('1', true);
    svc['getEmails'].mockResolvedValueOnce([row(1, { is_favourite: true })]);
    await folders.refreshFolder('11');
    expect(state.readEmail('1')?.is_favourite).toBe(true);
  });

  it('keeps an assignment saved while a star was being refused (S4:INBOX-6, F3:INB-12)', async () => {
    svc['getEmails'].mockResolvedValueOnce([row(1)]);
    store.selectFolder({ id: '11' } as any);
    await flush();
    const star = deferred<boolean>();
    svc['setFavourite'].mockReturnValueOnce(star.promise);
    const starring = store.toggleEmailFavoriteStatus('1', true);
    await store.assignEmailToUser('1', '7');
    star.reject(new Error('no'));
    await starring.catch(() => undefined);
    expect(state.readEmail('1')?.is_favourite).toBe(false);
    expect(state.readEmail('1')?.assigned_to).toBe('7');
  });

  it('leaves no gap when the user scrolls while the sort order is changing (F3:INB-15)', async () => {
    const all = Array.from({ length: 300 }, (_, i) => row(i + 1));
    const reversed = [...all].reverse();
    const page = (l: number, o: number, s: string) => (s === 'oldest' ? reversed : all).slice(o, o + l);
    svc['getEmails'].mockImplementation((_f: string, l: number, o: number, s: string) =>
      Promise.resolve(page(l, o, s)),
    );
    store.selectFolder({ id: '11' } as any);
    await flush();
    await store.loadNextPage();
    await store.loadNextPage();
    expect(ids()).toHaveLength(100);
    const first = deferred<any[]>();
    svc['getEmails'].mockReturnValueOnce(first.promise);
    const sorting = store.setSortOrder('oldest');
    const more = store.loadNextPage(); // the list is still scrolled to its end
    first.resolve(page(50, 0, 'oldest'));
    await sorting;
    await more;
    const shown = ids();
    expect(shown).toEqual(reversed.slice(0, shown.length).map((r) => r.id));
  });

  it('lists the folder again when the user scrolls after a change of the sort order failed (F3:INB-15)', async () => {
    const all = Array.from({ length: 300 }, (_, i) => row(i + 1));
    const reversed = [...all].reverse();
    svc['getEmails'].mockImplementation((_f: string, l: number, o: number, s: string) =>
      Promise.resolve((s === 'oldest' ? reversed : all).slice(o, o + l)),
    );
    store.selectFolder({ id: '11' } as any);
    await flush();
    svc['getEmails'].mockRejectedValueOnce(new Error('offline'));
    await store.setSortOrder('oldest').catch(() => undefined);
    await store.loadNextPage();
    const shown = ids();
    expect(shown).toEqual(reversed.slice(0, shown.length).map((r) => r.id));
  });

  it('loads every email of the next page after some were assigned in Unassigned (F3:INB-10)', async () => {
    const server = Array.from({ length: 80 }, (_, i) => row(i + 1));
    svc['getEmails'].mockImplementation((_f: string, l: number, o: number) =>
      Promise.resolve(server.filter((r) => r['assigned_to'] === null).slice(o, o + l)),
    );
    svc['assign'].mockImplementation((id: string, user: string) => {
      server.find((r) => r.id === id)!['assigned_to'] = user;
      return Promise.resolve(true);
    });
    store.selectFolder({ id: ALL_FOLDERS.UNASSIGNED } as any);
    await flush();
    for (const id of ['1', '2', '3']) await store.assignEmailToUser(id, '7');
    await store.loadNextPage();
    const missing = server.filter((r) => !ids().includes(r.id)).map((r) => r.id);
    expect(missing.filter((id) => Number(id) <= 75)).toEqual([]);
  });

  it('loads every email of the next page when none was assigned', async () => {
    const server = Array.from({ length: 80 }, (_, i) => row(i + 1));
    svc['getEmails'].mockImplementation((_f: string, l: number, o: number) => Promise.resolve(server.slice(o, o + l)));
    store.selectFolder({ id: ALL_FOLDERS.UNASSIGNED } as any);
    await flush();
    await store.loadNextPage();
    const missing = server.filter((r) => !ids().includes(r.id)).map((r) => r.id);
    expect(missing.filter((id) => Number(id) <= 75)).toEqual([]);
  });

  it('keeps the open email when a timed refresh still lists it', async () => {
    vi.useFakeTimers();
    svc['getEmails'].mockImplementation(() => Promise.resolve([row(1), row(2), row(3)]));
    store.selectFolder({ id: ALL_FOLDERS.UNASSIGNED } as any);
    await store.enterInbox();
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    store.selectEmail({ id: '2' }, { chosen: true });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(AUTO_REFRESH_INTERVAL_MS);
    fixture.detectChanges();
    expect(store.currentSelectedEmailId()).toBe('2');
  });

  it('keeps the open email when a timed refresh drops it because it was assigned (F3:INB-4)', async () => {
    vi.useFakeTimers();
    const server = [row(1), row(2), row(3)];
    svc['getEmails'].mockImplementation(() => Promise.resolve(server.filter((r) => r['assigned_to'] === null)));
    svc['assign'].mockImplementation((id: string, user: string) => {
      server.find((r) => r.id === id)!['assigned_to'] = user;
      return Promise.resolve(true);
    });
    store.selectFolder({ id: ALL_FOLDERS.UNASSIGNED } as any);
    await store.enterInbox();
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    store.selectEmail({ id: '2' }, { chosen: true });
    fixture.detectChanges();
    await store.assignEmailToUser('2', '1');
    fixture.detectChanges();
    expect(store.currentSelectedEmailId()).toBe('2'); // the rule the assign action states
    await vi.advanceTimersByTimeAsync(AUTO_REFRESH_INTERVAL_MS);
    fixture.detectChanges();
    expect(store.currentSelectedEmailId()).toBe('2');
  });

  it('sends one request when Delete is pressed twice, and never a permanent one (F3:INB-2)', async () => {
    const answer = deferred<boolean>();
    svc['delete'].mockReturnValue(answer.promise);
    svc['getEmails'].mockResolvedValue([row(1)]);
    store.selectFolder({ id: '11' } as any);
    await flush();
    const presses = [store.deleteEmail('1'), store.deleteEmail('1')];
    await flush();
    answer.resolve(true);
    await Promise.all(presses);
    expect(TestBed.inject(ConfirmDialogService).confirm).not.toHaveBeenCalled();
    expect(svc['delete']).toHaveBeenCalledExactlyOnceWith('1', false);
  });

  it('asks before deleting an email in Trash, then asks the server for a permanent delete', async () => {
    svc['getEmails'].mockResolvedValue([row(1, { folder_id: ALL_FOLDERS.TRASH })]);
    store.selectFolder({ id: ALL_FOLDERS.TRASH } as any);
    await flush();
    await store.deleteEmail('1');
    expect(TestBed.inject(ConfirmDialogService).confirm).toHaveBeenCalledTimes(1);
    expect(svc['delete']).toHaveBeenCalledExactlyOnceWith('1', true);
  });

  it('opens the first email left in Unassigned after the open one was marked as done', async () => {
    const server = [row(1), row(2), row(3)];
    svc['getEmails'].mockImplementation(() => Promise.resolve(server.filter((r) => r['status'] === 'open')));
    svc['setStatus'].mockImplementation((id: string, status: string) => {
      server.find((r) => r.id === id)!['status'] = status;
      return Promise.resolve(true);
    });
    store.selectFolder({ id: ALL_FOLDERS.UNASSIGNED } as any);
    await flush();
    const fixture = TestBed.createComponent(EmailList);
    fixture.detectChanges();
    store.selectEmail({ id: '2' }, { chosen: true });
    fixture.detectChanges();
    await store.updateEmailStatus('2', 'closed');
    fixture.detectChanges();
    expect(store.currentSelectedEmailId()).toBe('1');
  });

  it('loads the page the user scrolled to during a refresh once the refresh has ended', async () => {
    const all = Array.from({ length: 80 }, (_, i) => row(i + 1));
    svc['getEmails'].mockImplementation((_f: string, l: number, o: number) => Promise.resolve(all.slice(o, o + l)));
    store.selectFolder({ id: '11' } as any);
    await flush();
    const reload = deferred<any[]>();
    svc['getEmails'].mockReturnValueOnce(reload.promise);
    const refreshing = folders.refreshFolder('11');
    await store.loadNextPage();
    expect(ids()).toHaveLength(50);
    reload.resolve(all.slice(0, 50));
    await refreshing;
    await flush();
    expect(ids()).toHaveLength(75);
  });

  it('puts back the last saved assignee when two assignments are refused, whichever answers first', async () => {
    svc['getEmails'].mockResolvedValueOnce([row(1, { assigned_to: '5' })]);
    store.selectFolder({ id: '11' } as any);
    await flush();
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const answers = [deferred<boolean>(), deferred<boolean>()];
      svc['assign'].mockReturnValueOnce(answers[0]!.promise).mockReturnValueOnce(answers[1]!.promise);
      const runs = ['6', '7'].map((user) => store.assignEmailToUser('1', user).catch(() => undefined));
      expect(state.readEmail('1')?.assigned_to).toBe('7');
      for (const i of order) {
        answers[i]!.reject(new Error('no'));
        await flush();
      }
      await Promise.all(runs);
      expect(state.readEmail('1')?.assigned_to).toBe('5');
    }
  });

  it('shows the earlier assignment when it is saved after a later one was refused', async () => {
    svc['getEmails'].mockResolvedValueOnce([row(1)]);
    store.selectFolder({ id: '11' } as any);
    await flush();
    const answers = [deferred<boolean>(), deferred<boolean>()];
    svc['assign'].mockReturnValueOnce(answers[0]!.promise).mockReturnValueOnce(answers[1]!.promise);
    const runs = ['6', '7'].map((user) => store.assignEmailToUser('1', user).catch(() => undefined));
    answers[1]!.reject(new Error('no'));
    await flush();
    answers[0]!.resolve(true);
    await Promise.all(runs);
    expect(state.readEmail('1')?.assigned_to).toBe('6');
  });

  it('takes the value of a list that was read after the change, for example one a colleague changed', async () => {
    svc['getEmails'].mockResolvedValueOnce([row(1)]);
    store.selectFolder({ id: '11' } as any);
    await flush();
    await store.assignEmailToUser('1', '7');
    svc['getEmails'].mockResolvedValueOnce([row(1, { assigned_to: '9' })]);
    await folders.refreshFolder('11');
    expect(state.readEmail('1')?.assigned_to).toBe('9');
  });

  it('shows when the active campaign was synced, not another one (F3:INB-16)', async () => {
    vi.useFakeTimers();
    svc['syncEmails'].mockResolvedValue({ failedProviders: [], needsReconnect: false });
    svc['getMailboxSyncStates'].mockResolvedValue([]);
    const syncing = store.syncEmails();
    await vi.advanceTimersByTimeAsync(10_000);
    await syncing;
    const syncedA = store.lastSyncedAt();
    expect(syncedA).not.toBeNull();
    campaign.set('B');
    expect(store.lastSyncedAt()).toBeNull();
    campaign.set('A');
    expect(store.lastSyncedAt()).toEqual(syncedA);
  });
});
