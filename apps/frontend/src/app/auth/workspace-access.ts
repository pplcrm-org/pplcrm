import {
  type GatedFeature,
  type IAuthUser,
  type WorkspaceAccess,
  effectivePlanKey,
  looksUpEveryAddress,
  planAllowsCompanyLookup,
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

/**
 * When this workspace looks up an address to put it on the map: by itself after every save and import,
 * only when somebody opens the household (Movement without the Campaign add-on), or never.
 */
export function addressLookupTiming(user: IAuthUser | null | undefined): 'always' | 'when_opened' | 'never' {
  const access = accessOf(user);
  if (looksUpEveryAddress(access)) return 'always';
  return workspaceAllowsGeocoding(access) ? 'when_opened' : 'never';
}

/** Whether this workspace may fill in companies from Google: Movement and up, and demo workspaces. */
export function workspaceLooksUpCompanies(user: IAuthUser | null | undefined): boolean {
  return planAllowsCompanyLookup(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at));
}

/**
 * Said beside a filter by riding, ward or district where most households may have no position yet, so
 * nobody takes the result for everyone who lives there. Null where every address is looked up.
 */
export function areaFilterNote(user: IAuthUser | null | undefined): string | null {
  return addressLookupTiming(user) === 'when_opened'
    ? 'Finds only households already on the map, or whose import file named the area. Opening a household puts it on the map.'
    : null;
}
