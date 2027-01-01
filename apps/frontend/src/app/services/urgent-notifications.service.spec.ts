import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { VolunteerAccessService } from '@experiences/volunteer-access/services/volunteer-access-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../auth/auth-service';
import { NotificationsService } from './api/notifications-service';
import { UrgentNotificationsService } from './urgent-notifications.service';

const approval = (id: string) => ({
  id,
  type: 'volunteer_approval',
  title: 'Volunteer waiting for approval',
  message: 'Sam is waiting.',
  link: '/volunteer-access',
});
const mailbox = {
  id: '50',
  type: 'warning',
  title: 'Reconnect a mailbox',
  message: 'It stopped.',
  link: '/workspace/email-sync?campaign=1',
};
const webhook = {
  id: '40',
  type: 'warning',
  title: 'A webhook was switched off',
  message: 'Switch it on.',
  link: null,
};

describe('UrgentNotificationsService', () => {
  const user = signal<{ id: string } | null>({ id: 'u1' });
  const pending = signal<number | null>(0);
  const getUrgentUnread = vi.fn();
  const markRead = vi.fn();
  const refreshPendingCount = vi.fn();
  const requestReload = vi.fn();
  const onRead = vi.fn();
  const router = { url: '/summary', navigateByUrl: vi.fn() };
  /** What the server answers for the number of waiting volunteers. */
  let waiting: number;

  /** A new page load: the service starts over, the browser's storage stays. */
  function load(): { service: UrgentNotificationsService; toasts: () => string[]; press: (text: string) => void } {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: NotificationsService, useValue: { getUrgentUnread, markRead } },
        { provide: Router, useValue: router },
        {
          provide: VolunteerAccessService,
          useValue: { pendingApprovals: pending, refreshPendingCount, requestReload },
        },
      ],
    });
    const alerts = TestBed.inject(AlertService);
    return {
      service: TestBed.inject(UrgentNotificationsService),
      toasts: () => alerts.getAlerts().map((a) => a.text),
      press: (text) => alerts.runAction(alerts.getAlerts().find((a) => a.text === text)?.id ?? ''),
    };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    user.set({ id: 'u1' });
    pending.set(0);
    waiting = 0;
    router.url = '/summary';
    markRead.mockResolvedValue(undefined);
    onRead.mockResolvedValue(undefined);
    refreshPendingCount.mockImplementation(() => {
      pending.set(waiting);
      return Promise.resolve();
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('shows one toast with the live number of waiting volunteers', async () => {
    getUrgentUnread.mockResolvedValue([approval('3'), approval('2'), approval('1')]);
    waiting = 2;
    const { service, toasts } = load();
    await service.check(3, onRead);
    expect(toasts()).toEqual(['2 volunteers are waiting for approval.']);
  });

  it('shows nothing when another admin has approved them already', async () => {
    getUrgentUnread.mockResolvedValue([approval('1')]);
    const { service, toasts } = load();
    await service.check(1, onRead);
    expect(toasts()).toEqual([]);
  });

  it('shows a notification once, also after a page load, and a later one again', async () => {
    getUrgentUnread.mockResolvedValue([approval('1')]);
    waiting = 1;
    const first = load();
    await first.service.check(1, onRead);
    await first.service.check(1, onRead);
    expect(first.toasts()).toEqual(['1 volunteer is waiting for approval.']);

    const second = load();
    await second.service.check(1, onRead);
    expect(second.toasts()).toEqual([]);

    getUrgentUnread.mockResolvedValue([approval('2'), approval('1')]);
    waiting = 2;
    await second.service.check(2, onRead);
    expect(second.toasts()).toEqual(['2 volunteers are waiting for approval.']);
  });

  it('shows it to another user of the same browser', async () => {
    getUrgentUnread.mockResolvedValue([mailbox]);
    await load().service.check(1, onRead);
    user.set({ id: 'u2' });
    const { service, toasts } = load();
    await service.check(1, onRead);
    expect(toasts()).toEqual(['Reconnect a mailbox.']);
  });

  it('puts all other alerts in one toast', async () => {
    getUrgentUnread.mockResolvedValue([mailbox, webhook]);
    const { service, toasts } = load();
    await service.check(2, onRead);
    expect(toasts()).toEqual(['Reconnect a mailbox. 1 more alert needs attention in the bell menu.']);
  });

  it('says what to do when there is no page to open', async () => {
    getUrgentUnread.mockResolvedValue([webhook]);
    const { service, toasts } = load();
    await service.check(1, onRead);
    expect(toasts()).toEqual(['Switch it on.']);
  });

  it('Open goes to the page and marks that notification read', async () => {
    getUrgentUnread.mockResolvedValue([mailbox]);
    const { service, press } = load();
    await service.check(1, onRead);
    press('Reconnect a mailbox.');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/workspace/email-sync?campaign=1');
    await vi.waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
    expect(markRead.mock.calls).toEqual([['50']]);
  });

  it('Review on the Approvals page reads its list again', async () => {
    getUrgentUnread.mockResolvedValue([approval('2'), approval('1')]);
    waiting = 2;
    router.url = '/volunteer-access?campaign=1';
    const { service, press } = load();
    await service.check(2, onRead);
    press('2 volunteers are waiting for approval.');
    expect(requestReload).toHaveBeenCalledTimes(1);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(onRead).toHaveBeenCalledTimes(1));
    expect(markRead.mock.calls).toEqual([['2'], ['1']]);
  });

  it('waits for a hidden tab to be shown', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    getUrgentUnread.mockResolvedValue([mailbox]);
    const { service, toasts } = load();
    await service.check(1, onRead);
    expect(toasts()).toEqual([]);

    hidden.mockReturnValue(false);
    await service.check(1, onRead);
    expect(toasts()).toEqual(['Reconnect a mailbox.']);
  });

  it('tries again after a failed request', async () => {
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    getUrgentUnread.mockResolvedValue([approval('1')]);
    waiting = 1;
    refreshPendingCount.mockRejectedValueOnce(new Error('offline'));
    const { service, toasts } = load();
    await service.check(1, onRead);
    expect(toasts()).toEqual([]);
    await service.check(1, onRead);
    expect(toasts()).toEqual(['1 volunteer is waiting for approval.']);
  });

  it('asks for no notifications when nothing is unread, and keeps a badge above zero current', async () => {
    const { service } = load();
    await service.check(0, onRead);
    expect(refreshPendingCount).not.toHaveBeenCalled();
    pending.set(2);
    await service.check(0, onRead);
    expect(getUrgentUnread).not.toHaveBeenCalled();
    expect(pending()).toBe(0);
  });
});
