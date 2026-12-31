import { CAMPAIGN_ADDON, GATED_FEATURES, PLANS_BY_KEY, isCampaignAddonFeature, isPlanOrAddonFeature } from '@common';

import type { CompareSlug } from './compare-tools';
import type { OwnAnswer, ToolComparison } from './compare-types';
import { BREEZE } from './tools/breeze';
import { ECANVASSER } from './tools/ecanvasser';
import { HELP_SCOUT } from './tools/help-scout';
import { HUBSPOT } from './tools/hubspot';
import { MAILCHIMP } from './tools/mailchimp';
import { NATIONBUILDER } from './tools/nationbuilder';
import { PLANNING_CENTER } from './tools/planning-center';

/** Recheck every source link in `tools/` and change this date when you change a comparison. */
export const VERIFIED_ON = '30 December 2026';

export const COMPARISONS: Readonly<Record<CompareSlug, ToolComparison>> = {
  nationbuilder: NATIONBUILDER,
  mailchimp: MAILCHIMP,
  hubspot: HUBSPOT,
  'planning-center': PLANNING_CENTER,
  breeze: BREEZE,
  ecanvasser: ECANVASSER,
  'help-scout': HELP_SCOUT,
};

/** The lowest pplCRM plan with this feature, or the add-on it needs, in words. */
export function ownPlanLabel(own: OwnAnswer): string {
  if (own.support === 'no') return '';
  if (own.plan) return own.plan;
  if (!own.gate) return 'Every plan';
  if (isCampaignAddonFeature(own.gate)) return `${CAMPAIGN_ADDON.name}, with a paid plan`;
  const plan = GATED_FEATURES[own.gate].minPlan;
  if (isPlanOrAddonFeature(own.gate)) return `${PLANS_BY_KEY[plan].name} or the ${CAMPAIGN_ADDON.name}`;
  return plan === 'grassroots' ? 'Grassroots and above' : `${PLANS_BY_KEY[plan].name} plan`;
}
