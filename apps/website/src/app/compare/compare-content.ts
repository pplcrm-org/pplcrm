import { GATED_FEATURES, PLANS_BY_KEY } from '@common';

import type { CompareSlug } from './compare-tools';
import type { OwnAnswer, ToolComparison } from './compare-types';
import { BREEZE } from './tools/breeze';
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
};

/** The lowest pplCRM plan with this feature, in words. */
export function ownPlanLabel(own: OwnAnswer): string {
  if (own.support === 'no') return '';
  if (!own.gate) return 'Every plan';
  const plan = GATED_FEATURES[own.gate].minPlan;
  return plan === 'grassroots' ? 'Grassroots and above' : `${PLANS_BY_KEY[plan].name} plan`;
}
