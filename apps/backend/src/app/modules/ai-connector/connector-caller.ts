import { effectivePlanKey, getPlanDef } from '@common';

import { BaseRepository } from '../../lib/base.repo';
import { resolveCampaignPin } from '../../lib/campaign-pin';
import { runWithTenant } from '../../lib/tenant-context';
import type { ConnectionOwner } from './connection-store';

/** The person a connector request acts for, as the database describes them now. */
export interface ConnectorCaller {
  tenantId: string;
  userId: string;
  personName: string;
  role: string;
  workspaceName: string;
  planName: string;
  /** The one campaign this person may work in, or null when they may work in all of them. */
  campaign: { id: string; name: string } | null;
}

export type CallerResult =
  | { status: 'ok'; caller: ConnectorCaller }
  /** The account is gone or deactivated: the connection must end. */
  | { status: 'no-user' }
  /** The workspace is on hold. The connection stays, because the hold can end. */
  | { status: 'on-hold' };

/**
 * Role, campaign and account status are read for every request and never kept with the token, so a
 * change applies to the next question the person asks.
 */
export function loadCaller(owner: ConnectionOwner): Promise<CallerResult> {
  return runWithTenant(owner.tenantId, async (): Promise<CallerResult> => {
    const db = BaseRepository.dbInstance;
    const user = await db
      .selectFrom('authusers')
      .select(['first_name', 'last_name', 'role', 'verified', 'campaign_id'])
      .where('id', '=', owner.userId)
      .where('tenant_id', '=', owner.tenantId)
      .where('deleted_at', 'is', null)
      .where('deactivated_at', 'is', null)
      .executeTakeFirst();
    if (!user?.verified) return { status: 'no-user' };

    const tenant = await db
      .selectFrom('tenants')
      .select(['name', 'subscription_plan', 'demo_mode_at', 'suspended_at', 'paused_at', 'deletion_scheduled_at'])
      .where('id', '=', owner.tenantId)
      .executeTakeFirst();
    if (!tenant) return { status: 'no-user' };
    if (tenant.suspended_at || tenant.paused_at || tenant.deletion_scheduled_at) return { status: 'on-hold' };

    const pin = await resolveCampaignPin(db, {
      tenant_id: owner.tenantId,
      role: user.role,
      campaign_id: user.campaign_id,
    });
    const campaign =
      pin === null
        ? null
        : await db
            .selectFrom('campaigns')
            .select(['id', 'name'])
            .where('id', '=', pin)
            .where('tenant_id', '=', owner.tenantId)
            .executeTakeFirst();
    // Someone limited to a campaign that cannot be found must not become someone with no limit.
    if (campaign === undefined) return { status: 'on-hold' };

    return {
      status: 'ok',
      caller: {
        ...owner,
        personName: [user.first_name, user.last_name].filter(Boolean).join(' '),
        role: user.role,
        workspaceName: tenant.name,
        planName: getPlanDef(effectivePlanKey(tenant.subscription_plan, tenant.demo_mode_at))?.name ?? 'Free',
        campaign: campaign && { id: String(campaign.id), name: campaign.name },
      },
    };
  });
}
