import { Service, inject } from '@angular/core';
import { Router } from '@angular/router';

import { VOLUNTEER_APPROVAL_NOTICE } from '@common';
import { VolunteerAccessService } from '@experiences/volunteer-access/services/volunteer-access-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { countOf } from '@uxcommon/number-text';

import { AuthService } from '../auth/auth-service';
import { NotificationsService } from './api/notifications-service';

const ANNOUNCED_KEY = 'pc-announced-notifications';
const APPROVALS_PATH = '/volunteer-access';

type UrgentNotification = Awaited<ReturnType<NotificationsService['getUrgentUnread']>>[number];

/**
 * Shows a toast for the notifications that need someone to act (`URGENT_NOTIFICATION_TYPES`), each once per
 * browser. They stay unread in the bell until opened, so a missed toast loses nothing.
 */
@Service()
export class UrgentNotificationsService {
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly notifications = inject(NotificationsService);
  private readonly router = inject(Router);
  private readonly volunteers = inject(VolunteerAccessService);

  /** Used beside the stored ids, for a browser that refuses storage. */
  private announced = new Set<string>();
  private checking = false;

  /**
   * Called with every poll of the unread count.
   * @param onRead runs after a toast's button marked its notifications as read.
   */
  public async check(unreadCount: number, onRead: () => Promise<void>): Promise<void> {
    const userId = this.auth.getUserSignal()()?.id;
    // A toast in a hidden tab would be gone before anyone looks; the poll runs again when it is shown.
    if (!userId || this.checking || document.hidden) return;
    this.checking = true;
    try {
      const urgent = unreadCount > 0 ? await this.notifications.getUrgentUnread() : [];
      const seen = this.readAnnounced(userId);
      const fresh = urgent.filter((n) => !seen.has(n.id));
      const isApproval = (n: UrgentNotification): boolean => n.type === VOLUNTEER_APPROVAL_NOTICE;
      const newApproval = fresh.some(isApproval);

      // Another admin may have approved them since, so the live number counts, not the notifications.
      // While volunteers wait, this also keeps the sidebar badge current.
      if (newApproval || (this.volunteers.pendingApprovals() ?? 0) > 0) await this.volunteers.refreshPendingCount();
      // Signed out, or the tab was hidden, while the requests ran.
      if (this.auth.getUserSignal()()?.id !== userId || document.hidden) return;

      this.announceOthers(
        fresh.filter((n) => !isApproval(n)),
        onRead,
      );
      // Last, so that it is the newest toast.
      if (newApproval) this.announceApprovals(urgent.filter(isApproval), onRead);
      if (fresh.length > 0) this.storeAnnounced(userId, urgent);
    } catch (err) {
      // Silent, as the poll that calls this is: nothing is stored, so the next poll tries again.
      console.error('Failed to check for urgent notifications', err);
    } finally {
      this.checking = false;
    }
  }

  private announceApprovals(approvals: UrgentNotification[], onRead: () => Promise<void>): void {
    const waiting = this.volunteers.pendingApprovals() ?? 0;
    if (waiting === 0) return;
    this.alerts.showWarn(`${countOf(waiting, 'volunteer is', 'volunteers are')} waiting for approval.`, {
      label: 'Review',
      run: () => void this.open(approvals, APPROVALS_PATH, onRead),
    });
  }

  /** One toast however many there are: the newest by name, the rest by number. */
  private announceOthers(fresh: UrgentNotification[], onRead: () => Promise<void>): void {
    const [newest, ...rest] = fresh;
    if (!newest) return;
    const { link } = newest;
    // Without a page to open, the toast has to say what to do.
    const text = link ? `${newest.title}.` : newest.message;
    const more =
      rest.length > 0
        ? ` ${countOf(rest.length, 'more alert needs', 'more alerts need')} attention in the bell menu.`
        : '';
    this.alerts.showWarn(
      text + more,
      link ? { label: 'Open', run: () => void this.open([newest], link, onRead) } : undefined,
    );
  }

  private async open(read: UrgentNotification[], link: string, onRead: () => Promise<void>): Promise<void> {
    const alreadyOnApprovals = link === APPROVALS_PATH && this.router.url.split('?')[0] === APPROVALS_PATH;
    if (alreadyOnApprovals) this.volunteers.requestReload();
    else void this.router.navigateByUrl(link);
    try {
      await Promise.all(read.map((n) => this.notifications.markRead(n.id)));
      await onRead();
    } catch (err) {
      // The page opened, which is what the button promised. The bell still shows it as unread.
      console.error('Failed to mark urgent notifications read', err);
    }
  }

  private readAnnounced(userId: string): Set<string> {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(`${ANNOUNCED_KEY}:${userId}`) ?? '[]');
      if (Array.isArray(stored)) return new Set([...this.announced, ...stored.map(String)]);
    } catch {
      // No storage, or something else wrote there: the ids of this page load still count.
    }
    return this.announced;
  }

  /** Keeps only the ids that are still unread, so the list does not grow. */
  private storeAnnounced(userId: string, urgent: UrgentNotification[]): void {
    const ids = urgent.map((n) => n.id);
    this.announced = new Set(ids);
    try {
      localStorage.setItem(`${ANNOUNCED_KEY}:${userId}`, JSON.stringify(ids));
    } catch {
      // See readAnnounced.
    }
  }
}
