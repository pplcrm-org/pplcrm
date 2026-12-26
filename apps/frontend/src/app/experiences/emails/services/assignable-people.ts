import { type Signal, computed, inject } from '@angular/core';
import { type IAuthUser, isPrivilegedRole } from '@common';

import { CampaignContextService } from '../../../services/campaign-context.service';

/**
 * The people who may be given an email of the campaign on screen: active members who are not
 * Viewers and can open that campaign. The server applies the same rule.
 */
export function injectAssignablePeople(users: Signal<IAuthUser[]>): Signal<IAuthUser[]> {
  const campaigns = inject(CampaignContextService);
  return computed(() => {
    const active = campaigns.activeCampaignId();
    const office = campaigns.campaigns().find((c) => c.kind === 'office')?.id ?? null;
    return users().filter((user) => {
      if (user.deactivated_at) return false;
      // Viewers cannot act on an email, and the server refuses to assign one to them.
      if (user.role === 'viewer') return false;
      if (active === null || isPrivilegedRole(user.role)) return true;
      const own = user.campaign_id ?? office;
      return own === null || own === active;
    });
  });
}
