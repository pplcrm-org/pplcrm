import { Service } from '@angular/core';
import { TRPCService } from './trpc-service';

@Service()
export class NotificationsService extends TRPCService {
  public getLatest(options?: { limit?: number; offset?: number }) {
    return this.api.notifications.getLatest.query(options);
  }

  public getUnreadCount() {
    return this.api.notifications.getUnreadCount.query();
  }

  /** A background poll is the only caller, so a failure shows no message. */
  public getUrgentUnread() {
    return this.api.notifications.getUrgentUnread.query(undefined, { context: { skipErrorHandler: true } });
  }

  public markAllRead() {
    return this.api.notifications.markAllRead.mutate();
  }

  public markRead(id: string) {
    return this.api.notifications.markRead.mutate(id);
  }
}
