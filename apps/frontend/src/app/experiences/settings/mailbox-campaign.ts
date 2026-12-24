import { type Signal, computed, inject } from '@angular/core';

import { CampaignContextService } from '../../services/campaign-context.service';

/** The campaign that the mailbox settings work on. */
export interface MailboxCampaign {
  id: string;
  /** Null while the workspace has one campaign only: naming it would tell the user nothing. */
  name: string | null;
}

/**
 * Which campaign the mailbox settings show and change: the one named by `linked` (the `?campaign=` of
 * the "Reconnect a mailbox" notice), else the selected one. A mailbox belongs to one campaign, and the
 * notice can be about a campaign that is not selected.
 *
 * Call it in an injection context.
 */
export function mailboxCampaign(linked: Signal<string | undefined>): Signal<MailboxCampaign | null> {
  const context = inject(CampaignContextService);
  return computed(
    () => {
      const campaigns = context.campaigns();
      const id = campaigns.find((c) => c.id === linked())?.id ?? context.activeCampaignId();
      if (!id) return null;
      return { id, name: campaigns.length > 1 ? (campaigns.find((c) => c.id === id)?.name ?? null) : null };
    },
    { equal: (a, b) => a?.id === b?.id && a?.name === b?.name },
  );
}
