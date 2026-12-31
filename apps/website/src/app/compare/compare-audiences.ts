import type { OrgMode } from '@common';

import type { FeatureKey } from './compare-features';
import { campaignPriceNote, inboxPriceNote } from './compare-prices';
import type { CompareSlug } from './compare-tools';

/** What the comparison starts with for each kind of organization: 8 to 12 features, and the products it is likely to consider. */
export interface CompareView {
  readonly tools: readonly CompareSlug[];
  readonly features: readonly FeatureKey[];
  /** What the features are chosen for, below the heading of the table. */
  readonly focus: string;
  /** What pplCRM costs with the feature this organization needs most, when the table doesn't show it. */
  readonly priceNote?: string;
}

export const GENERAL_VIEW: CompareView = {
  tools: ['nationbuilder', 'mailchimp', 'hubspot'],
  features: [
    'free_plan',
    'contact_billing',
    'households',
    'smart_lists',
    'newsletters',
    'email_automation',
    'shared_inbox',
    'donation_pages',
    'event_registration',
    'volunteer_shifts',
    'canvass_app',
    'website_builder',
  ],
  focus: 'The features that most organizations ask about.',
};

export const COMPARE_VIEWS: Readonly<Record<OrgMode, CompareView>> = {
  office: {
    tools: ['nationbuilder', 'hubspot', 'help-scout'],
    features: [
      'shared_inbox',
      'casework',
      'response_targets',
      'timeline',
      'households',
      'tasks',
      'electoral_districts',
      'newsletters',
      'data_location',
      'roles',
      'audit_log',
    ],
    focus: 'Casework, the shared inbox, each constituent’s history and where records are kept.',
    priceNote: inboxPriceNote(),
  },
  campaign: {
    tools: ['nationbuilder', 'ecanvasser'],
    features: [
      'contact_billing',
      'turf_cutting',
      'electoral_districts',
      'canvass_app',
      'offline_canvassing',
      'walk_sheets',
      'sign_deliveries',
      'volunteer_shifts',
      'newsletters',
      'donation_pages',
      'cra_receipts',
      'website_builder',
    ],
    focus: 'Canvassing, volunteers and lawn signs.',
    priceNote: `Canvassing is extra: ${campaignPriceNote()}`,
  },
  nonprofit: {
    tools: ['mailchimp', 'hubspot'],
    features: [
      'contact_billing',
      'donation_pages',
      'recurring_gifts',
      'donor_self_service',
      'cra_receipts',
      'giving_statements',
      'newsletters',
      'email_automation',
      'event_registration',
      'volunteer_shifts',
      'accounting_export',
      'zapier',
    ],
    focus: 'Donations, receipts, newsletters, events and volunteers.',
  },
  church: {
    tools: ['planning-center', 'breeze'],
    features: [
      'households',
      'donation_pages',
      'recurring_gifts',
      'giving_statements',
      'cra_receipts',
      'volunteer_shifts',
      'volunteer_teams',
      'event_registration',
      'event_checkin',
      'newsletters',
      'email_automation',
      'canvass_app',
    ],
    focus: 'Families, giving, volunteers and staying in touch.',
  },
};
