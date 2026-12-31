import {
  type GatedFeature,
  type IAuthUser,
  type WorkspaceAccess,
  workspaceAllowsFeature,
  workspaceAllowsGeocoding,
} from '@common';

function accessOf(user: IAuthUser | null | undefined): WorkspaceAccess {
  return {
    plan: user?.tenant_plan,
    demoModeAt: user?.tenant_demo_mode_at,
    campaignAddon: user?.tenant_campaign_addon === true,
  };
}

/**
 * Whether the signed-in user's workspace has a feature, through its plan or the Campaign add-on. The
 * server decides again on every request; this only keeps pages from offering what it would refuse.
 */
export function workspaceHasFeature(user: IAuthUser | null | undefined, feature: GatedFeature): boolean {
  return workspaceAllowsFeature(accessOf(user), feature);
}

/** Whether addresses saved in this workspace are looked up and put on the map. */
export function workspaceLooksUpAddresses(user: IAuthUser | null | undefined): boolean {
  return workspaceAllowsGeocoding(accessOf(user));
}
