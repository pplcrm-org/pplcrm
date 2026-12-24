import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { AuthService } from '@frontend/auth/auth-service';

import { CampaignContextService } from '../../../../services/campaign-context.service';
import { EmailsService } from '../../services/emails-service';

/**
 * Says which mailbox the open email leaves through. An answer leaves through the mailbox that
 * received the original, which can be that of a campaign that is not selected, so the campaign is
 * named too when the workspace has more than one. Shows nothing when the mailbox cannot be read.
 */
@Component({
  selector: 'pc-compose-sender',
  template: `
    @if (address(); as from) {
      <p class="text-xs text-base-content/70 break-words" data-testid="compose-sender">
        From mailbox <span class="font-medium text-base-content">{{ from }}</span>
        @if (campaignName(); as name) {
          of the campaign <span class="font-medium text-base-content">{{ name }}</span>
        }
      </p>
    }
  `,
})
export class ComposeSender {
  private readonly auth = inject(AuthService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly emails = inject(EmailsService);

  /** The campaign of an answer or a stored draft; left out for a new email of the selected campaign. */
  public readonly campaignId = input<string | undefined>(undefined);
  private readonly sendingCampaign = computed(() => this.campaignId() ?? this.campaignContext.activeCampaignId());

  protected readonly address = signal<string | null>(null);
  protected readonly campaignName = computed(() => {
    const campaigns = this.campaignContext.campaigns();
    if (campaigns.length < 2) return null;
    return campaigns.find((c) => c.id === this.sendingCampaign())?.name ?? null;
  });

  constructor() {
    effect(() => {
      const campaignId = this.sendingCampaign();
      untracked(() => void this.load(campaignId));
    });
  }

  private async load(campaignId: string | null): Promise<void> {
    this.address.set(null);
    if (!campaignId) return;
    try {
      const userEmail = this.auth.getUserSignal()()?.email ?? null;
      const address = await this.emails.getSendingMailbox(campaignId, userEmail);
      // A slow answer for a campaign that is no longer the one shown is ignored.
      if (campaignId === this.sendingCampaign()) this.address.set(address);
    } catch (e) {
      console.warn('Could not read which mailbox sends this email', e);
    }
  }
}
