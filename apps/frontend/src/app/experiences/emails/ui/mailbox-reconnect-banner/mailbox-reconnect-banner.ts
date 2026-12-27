import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '@frontend/auth/auth-service';
import { Notice } from '@uxcommon/components/notice/notice';

import { CampaignContextService } from '../../../../services/campaign-context.service';
import { EmailsService, type DisconnectedMailbox } from '../../services/emails-service';
import { EmailsStore } from '../../services/store/emailstore';

/**
 * Shown above the Inbox while a connected mailbox has stopped syncing because Google or Microsoft
 * refuses the stored permission. Only Admins and Owners can open the mailbox settings, so everyone
 * else is told whom to ask. It cannot be dismissed: no new mail arrives until somebody acts.
 */
@Component({
  selector: 'pc-mailbox-reconnect-banner',
  imports: [Notice, RouterLink],
  templateUrl: 'mailbox-reconnect-banner.html',
})
export class MailboxReconnectBanner {
  private readonly auth = inject(AuthService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly emailsService = inject(EmailsService);
  private readonly store = inject(EmailsStore);

  /** Numbers the checks, so a slow answer for a campaign the user has left is ignored. */
  private latestCheck = 0;

  protected readonly mailboxes = signal<DisconnectedMailbox[]>([]);

  protected readonly canReconnect = computed(() => {
    const role = this.auth.getUserSignal()()?.role;
    return role === 'admin' || role === 'owner';
  });

  constructor() {
    // Check when the page opens, when the campaign changes, and after each manual sync.
    effect(() => {
      const campaignId = this.campaignContext.activeCampaignId();
      const syncing = this.store.isSyncing();
      if (syncing) return;
      untracked(() => void this.check(campaignId));
    });
  }

  private async check(campaignId: string | null): Promise<void> {
    const check = ++this.latestCheck;
    const mailboxes = campaignId ? await this.emailsService.getDisconnectedMailboxes(campaignId) : [];
    if (check === this.latestCheck) this.mailboxes.set(mailboxes);
  }
}
