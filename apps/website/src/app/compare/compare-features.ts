/**
 * The features on every comparison page, and what pplCRM does for each one.
 *
 * Where pplCRM does not have something, say "no". Sources of truth: the plan of a feature is
 * `GATED_FEATURES` in `libs/common/src/lib/billing/plans.ts`; the rest is the linked Help article
 * and the `pplcrm-feature-catalog` skill. When a feature on this list ships or changes, change it
 * here in the same commit. A key added here must be answered for every product in `tools/`, or the
 * build fails.
 */
import { CAMPAIGN_ADDON, PLANS_BY_KEY } from '@common';

import type { CompareGroup } from './compare-types';

const { free, movement } = PLANS_BY_KEY;
const count = (value: number | null | undefined): string => (value ?? 0).toLocaleString('en-US');

export const COMPARE_GROUPS = [
  {
    id: 'plans',
    label: 'Plans and contacts',
    features: [
      {
        key: 'free_plan',
        label: 'Free plan',
        own: {
          support: 'yes',
          note: `${count(free.seats)} staff users, ${count(free.contacts)} contacts and ${count(free.pricing?.brackets[0]?.upTo)} email subscribers, with no end date.`,
          link: '/pricing',
        },
      },
      {
        key: 'contact_billing',
        label: 'Unlimited contacts',
        own: {
          support: 'yes',
          note: `Free holds ${count(free.contacts)}. On paid plans, the price depends on how many people are subscribed, not how many you store.`,
          plan: 'Grassroots and above',
          link: '/pricing',
        },
      },
    ],
  },
  {
    id: 'people',
    label: 'People and records',
    features: [
      {
        key: 'households',
        label: 'Households or families',
        own: {
          support: 'yes',
          note: 'Everyone at an address is in one household. Each person keeps their own history.',
          link: '/docs/households',
        },
      },
      {
        key: 'organizations',
        label: 'Company records',
        own: { support: 'yes', note: 'Link people to their employer, sponsor or partner.', link: '/docs/companies' },
      },
      {
        key: 'custom_fields',
        label: 'Your own fields on a person',
        own: { support: 'no', note: 'Use tags, issues and notes for details that have no field.' },
      },
      {
        key: 'tags',
        label: 'Tags',
        own: {
          support: 'yes',
          note: 'Tags, plus a separate list of issues that people care about.',
          link: '/docs/tags-issues',
        },
      },
      {
        key: 'smart_lists',
        label: 'Lists that update themselves',
        own: {
          support: 'yes',
          note: 'Set rules on contact details, districts, gifts, door visits, events and email opens.',
          gate: 'lists',
          link: '/docs/lists',
        },
      },
      {
        key: 'duplicates',
        label: 'Find and merge duplicates',
        own: {
          support: 'yes',
          note: 'A nightly check for people, households and companies.',
          link: '/docs/duplicates',
        },
      },
      {
        key: 'import_export',
        label: 'CSV import and export',
        own: {
          support: 'yes',
          note: 'Import people, households, companies and tasks. Export the records you’re allowed to see.',
          link: '/docs/import',
        },
      },
      {
        key: 'timeline',
        label: 'One history for each person',
        own: {
          support: 'yes',
          note: 'Emails, gifts, events, shifts, visits and changes are on the person’s page.',
          link: '/docs/person-profile',
        },
      },
    ],
  },
  {
    id: 'email',
    label: 'Email and messages',
    features: [
      {
        key: 'newsletters',
        label: 'Newsletters',
        own: {
          support: 'yes',
          note: 'Drag-and-drop editor, templates, scheduling and a check for problems before you send.',
          link: '/features/email',
        },
      },
      {
        key: 'ab_testing',
        label: 'A/B testing',
        own: { support: 'no', note: 'Each newsletter goes out in one version.' },
      },
      {
        key: 'resend_nonopeners',
        label: 'Resend to people who didn’t open',
        own: { support: 'yes', note: 'One follow-up with a new subject line.', link: '/docs/newsletters' },
      },
      {
        key: 'email_automation',
        label: 'Automated emails and steps',
        own: {
          support: 'yes',
          note: 'Start from a form, gift, event, shift or tag. Send emails, add tags and create tasks.',
          gate: 'automations',
          link: '/features/automations',
        },
      },
      {
        key: 'shared_inbox',
        label: 'Shared inbox',
        own: {
          support: 'yes',
          note: 'Connect Gmail or Microsoft mailboxes, assign messages and comment on them.',
          gate: 'inbox',
          link: '/features/casework',
        },
      },
      {
        key: 'bulk_sms',
        label: 'Text messages to a list',
        own: { support: 'no', note: 'pplCRM texts volunteers their links and codes, but not your contacts.' },
      },
    ],
  },
  {
    id: 'casework',
    label: 'Tasks and casework',
    features: [
      {
        key: 'tasks',
        label: 'Tasks',
        own: {
          support: 'yes',
          note: 'A list and a board, with an assignee, due date and priority.',
          link: '/docs/tasks',
        },
      },
      {
        key: 'casework',
        label: 'Following a person’s request',
        own: {
          support: 'partial',
          note: 'Assigned emails and linked tasks show on the person’s page. There are no numbered cases.',
          gate: 'inbox',
          link: '/features/casework',
        },
      },
      {
        key: 'response_targets',
        label: 'Response-time targets',
        own: {
          support: 'yes',
          note: 'Set targets for email and tasks in your working hours. Email targets need the shared inbox.',
          link: '/docs/settings',
        },
      },
    ],
  },
  {
    id: 'fundraising',
    label: 'Fundraising',
    features: [
      {
        key: 'donation_pages',
        label: 'Donation pages',
        own: {
          support: 'yes',
          note: 'Card gifts go to your own Stripe account. pplCRM takes 1% and Stripe charges its fees.',
          gate: 'donations',
          link: '/features/fundraising',
        },
      },
      {
        key: 'recurring_gifts',
        label: 'Monthly gifts',
        own: {
          support: 'yes',
          note: 'Donors choose a monthly gift on your page.',
          gate: 'donations',
          link: '/docs/donations',
        },
      },
      {
        key: 'donor_self_service',
        label: 'Donors manage their own giving',
        own: {
          support: 'yes',
          note: 'A personal link shows gifts and receipts. Donors can change the card or amount, or cancel.',
          gate: 'donations',
          link: '/docs/donations',
        },
      },
      {
        key: 'cra_receipts',
        label: 'Canadian tax receipts',
        own: {
          support: 'yes',
          note: 'Numbered receipts for charities and for federal, Ontario, BC and Alberta politics. Some exceptions apply.',
          gate: 'donations',
          link: '/docs/donation-receipts',
        },
      },
      {
        key: 'giving_statements',
        label: 'Yearly giving statements',
        own: {
          support: 'yes',
          note: 'Prepare and email them for all donors at once.',
          gate: 'donations',
          link: '/docs/donation-receipts',
        },
      },
      {
        key: 'offline_gifts',
        label: 'Cash and cheque gifts',
        own: {
          support: 'yes',
          note: 'Enter them one at a time. Past gifts can’t be imported.',
          gate: 'donations',
          link: '/docs/donations',
        },
      },
      {
        key: 'accounting_export',
        label: 'Accounting export',
        own: {
          support: 'yes',
          note: 'A journal entry file for QuickBooks Online.',
          gate: 'donations',
          link: '/docs/donations',
        },
      },
    ],
  },
  {
    id: 'events',
    label: 'Events and volunteers',
    features: [
      {
        key: 'event_registration',
        label: 'Event registration',
        own: {
          support: 'yes',
          note: 'A public page with ticket types and a capacity limit.',
          gate: 'volunteers',
          link: '/features/events',
        },
      },
      {
        key: 'paid_tickets',
        label: 'Paid tickets',
        own: { support: 'no', note: 'You can show a price, but pplCRM doesn’t collect payment for events.' },
      },
      {
        key: 'event_checkin',
        label: 'Check-in at the door',
        own: {
          support: 'yes',
          note: 'Check guests in from a computer. With the Campaign add-on, volunteers can use their own phones, even offline.',
          gate: 'volunteers',
          link: '/docs/event-check-in',
        },
      },
      {
        key: 'child_checkin',
        label: 'Children’s check-in',
        own: { support: 'no', note: 'There are no name labels or guardian matching.' },
      },
      {
        key: 'volunteer_shifts',
        label: 'Volunteer shifts',
        own: {
          support: 'yes',
          note: 'People sign up on a public page. Attendance and hours are saved to their record.',
          gate: 'volunteers',
          link: '/features/volunteers',
        },
      },
      {
        key: 'volunteer_teams',
        label: 'Teams',
        own: { support: 'yes', note: 'Teams have a lead, members and tasks.', gate: 'volunteers', link: '/docs/teams' },
      },
    ],
  },
  {
    id: 'field',
    label: 'Canvassing and field work',
    features: [
      {
        key: 'voter_data',
        label: 'Voter data supplied',
        own: { support: 'no', note: 'You import your own voter list.' },
      },
      {
        key: 'turf_cutting',
        label: 'Dividing up the doors',
        own: {
          support: 'addon',
          note: 'Choose a list and the number of doors. pplCRM groups the households into turfs.',
          gate: 'canvassing',
          link: '/canvassing',
        },
      },
      {
        key: 'electoral_districts',
        label: 'Matching addresses to districts',
        own: {
          support: 'yes',
          note: `Six federal, provincial and state maps are included. Import or draw others. Movement has ${count(movement.addressLookups)} address lookups a month, and the add-on adds ${count(CAMPAIGN_ADDON.addressLookups)}.`,
          plan: 'Movement or the Campaign add-on',
          link: '/districts',
        },
      },
      {
        key: 'walk_sheets',
        label: 'Printed walk sheets',
        own: {
          support: 'addon',
          note: 'A map, doors in walking order and a QR code for the phone.',
          gate: 'canvassing',
          link: '/canvassing',
        },
      },
      {
        key: 'canvass_app',
        label: 'Canvassing on a phone',
        own: {
          support: 'addon',
          note: 'Volunteers open a link in their phone’s browser. They don’t need a staff account.',
          gate: 'canvassing',
          link: '/canvassing',
        },
      },
      {
        key: 'offline_canvassing',
        label: 'Canvassing offline',
        own: {
          support: 'addon',
          note: 'Visits stay on the phone and sync when it reconnects.',
          gate: 'canvassing',
          link: '/canvassing',
        },
      },
      {
        key: 'phone_banking',
        label: 'Phone banking',
        own: { support: 'no', note: 'You can log a call on a person’s page, but there is no calling screen.' },
      },
      {
        key: 'sign_deliveries',
        label: 'Lawn sign deliveries',
        own: {
          support: 'addon',
          note: 'Collect requests, group them into outings and record each delivery on a phone.',
          gate: 'deliveries',
          link: '/deliveries',
        },
      },
    ],
  },
  {
    id: 'web',
    label: 'Website and forms',
    features: [
      {
        key: 'web_forms',
        label: 'Online forms',
        own: {
          support: 'yes',
          note: 'Link to a form or embed it. Answers are saved on the person’s record.',
          gate: 'forms',
          link: '/features/forms',
        },
      },
      {
        key: 'petitions',
        label: 'Petitions',
        own: {
          support: 'partial',
          note: 'A form can collect names, but there is no public count or goal.',
          gate: 'forms',
          link: '/docs/forms',
        },
      },
      {
        key: 'website_builder',
        label: 'Website builder',
        own: {
          support: 'no',
          note: 'Forms, donations, events and shifts have their own pages. You need a separate website.',
        },
      },
      {
        key: 'social_media',
        label: 'Social media posting',
        own: { support: 'no', note: 'You can save a person’s social links.' },
      },
    ],
  },
  {
    id: 'platform',
    label: 'Accounts and integrations',
    features: [
      {
        key: 'roles',
        label: 'Staff roles',
        own: {
          support: 'yes',
          note: 'Viewer, editor, admin and owner, with access set for each campaign.',
          link: '/docs/users-roles',
        },
      },
      {
        key: 'two_factor',
        label: 'Two-factor sign-in',
        own: { support: 'yes', note: 'You can require it for everyone. Passkeys work too.', link: '/security' },
      },
      {
        key: 'sso',
        label: 'Single sign-on',
        own: { support: 'no', note: 'Not on the Free, Grassroots or Movement plans.' },
      },
      {
        key: 'audit_log',
        label: 'Log of staff changes',
        own: {
          support: 'yes',
          note: 'Administrators see who changed what in the last 90 days.',
          link: '/docs/activity-log',
        },
      },
      {
        key: 'staff_mobile_app',
        label: 'iPhone and Android app for staff',
        own: { support: 'no', note: 'Staff use pplCRM in a browser.' },
      },
      {
        key: 'api',
        label: 'API',
        own: {
          support: 'yes',
          note: 'Covers people, tags, forms and sign-ups, with webhooks.',
          gate: 'api',
          link: '/docs/forms',
        },
      },
      {
        key: 'zapier',
        label: 'Zapier',
        own: {
          support: 'partial',
          note: 'You can connect it with an API key and webhooks. There is no app in Zapier’s directory yet.',
          gate: 'api',
          link: '/docs/forms',
        },
      },
      {
        key: 'app_marketplace',
        label: 'Directory of add-on apps',
        own: { support: 'no', note: 'Gmail, Microsoft and Stripe are built in.' },
      },
      {
        key: 'data_location',
        label: 'Records stored in Canada',
        own: {
          support: 'yes',
          note: 'Workspace data is hosted in Canada. Some providers process data elsewhere.',
          link: '/security',
        },
      },
      {
        key: 'phone_support',
        label: 'Phone support',
        own: { support: 'no', note: 'Support is by email on paid plans.' },
      },
    ],
  },
] as const satisfies readonly CompareGroup[];

export type FeatureKey = (typeof COMPARE_GROUPS)[number]['features'][number]['key'];
