import type { ToolComparison } from '../compare-types';

/** From Tithely (Breeze, LLC)’s own pages. See `VERIFIED_ON` for the date they were read. */
export const BREEZE: ToolComparison = {
  chooseThem: [
    'You check children in and need name tags with security codes.',
    'You text your whole church.',
    'You want a church app and website from the same company.',
    'You want phone support.',
  ],
  chooseUs: [
    'You visit people at home and want volunteers to record visits on their phones.',
    'You need a shared inbox for Gmail or Microsoft mail.',
    'You want your records stored in Canada.',
    'You want to start on a free plan that includes newsletters.',
  ],
  readingNote:
    'Breeze is now sold as Tithely Church Management. We couldn’t open Tithely’s help centre, so these answers come from its product pages, articles and API documentation.',
  answers: {
    free_plan: {
      support: 'partial',
      note: 'Church Management has a 30-day trial only. A separate free Giving account includes basic people records and donation processing.',
      source: 'https://get.tithe.ly/product/people',
    },
    contact_billing: {
      support: 'yes',
      note: 'One price, however many people you store.',
      source: 'https://get.tithe.ly/product/church-management-software',
    },
    households: {
      support: 'yes',
      note: 'People profiles can be linked as a family. A person belongs to one family at a time.',
      plan: 'Church Management or All Access',
      source: 'https://app.breezechms.com/api',
    },
    organizations: {
      support: 'partial',
      note: 'Gifts can be recorded under a business. We didn’t find a company record linked to several people.',
      source: 'https://get.tithe.ly/blog/check-scanning-in-tithely',
    },
    custom_fields: {
      support: 'yes',
      note: 'Staff choose which fields appear on people profiles.',
      plan: 'Church Management or All Access',
      source: 'https://www.breezechms.com/lp/learn-more',
    },
    tags: {
      support: 'yes',
      note: 'Tags group people and can be organized in folders.',
      plan: 'Church Management or All Access',
      source: 'https://www.breezechms.com/university/content/tags',
    },
    smart_lists: {
      support: 'yes',
      note: 'Smart tags or smart groups organize people automatically from criteria such as age or role.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/product/people',
    },
    duplicates: {
      support: 'yes',
      note: 'Duplicate profiles can be merged.',
      source: 'https://get.tithe.ly/blog/giving-statements',
    },
    import_export: {
      support: 'yes',
      note: 'Imports from CSV and Excel. Data can be exported to CSV at any time.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/product/church-management-software',
    },
    timeline: {
      support: 'partial',
      note: 'Profiles hold giving, attendance, check-ins and events. We didn’t find one combined history that also includes emails and notes.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/product/groups',
    },
    newsletters: {
      support: 'yes',
      note: 'Drag-and-drop email editor, templates, unlimited sends and scheduling.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/product/church-text-messaging-and-email',
    },
    resend_nonopeners: {
      support: 'unlisted',
      note: 'Opens are tracked. We found no built-in resend to people who did not open.',
    },
    email_automation: {
      support: 'partial',
      note: 'Automations send birthday emails and create follow-up tasks. We didn’t find a general multi-step email series builder.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/product/church-management-software',
    },
    shared_inbox: {
      support: 'partial',
      note: 'Tithely Messaging has an inbox for email and text replies. We found no way to connect a Gmail or Microsoft mailbox, or to assign messages.',
      plan: 'Tithely Messaging',
      source: 'https://get.tithe.ly/messaging-launch',
    },
    tasks: {
      support: 'yes',
      note: 'Follow-ups can be assigned to staff or volunteers. We couldn’t confirm whether they have due dates.',
      plan: 'Church Management or All Access',
      source: 'https://app.breezechms.com/features/video/follow-ups',
    },
    casework: {
      support: 'partial',
      note: 'Follow-up progressions chain tasks for a person, one after another. We didn’t find a way to assign the person’s message or link it to those tasks.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/blog/church-follow-up-automations-tithely',
    },
    response_targets: { support: 'unlisted', note: 'We found no response-time targets for requests or follow-ups.' },
    donation_pages: {
      support: 'yes',
      note: 'Online giving form takes cards, bank transfers, Apple Pay and Google Pay. Included with every plan, including free Giving.',
      source: 'https://get.tithe.ly/pricing',
    },
    recurring_gifts: {
      support: 'yes',
      note: 'Donors can give weekly, every two weeks, monthly or on a custom schedule.',
      source: 'https://get.tithe.ly/pricing',
    },
    donor_self_service: {
      support: 'yes',
      note: 'Donors see their giving history and change or stop recurring gifts in their giver account or the giving app.',
      source: 'https://get.tithe.ly/pricing',
    },
    cra_receipts: {
      support: 'partial',
      note: 'Tithely says its statements are designed to meet CRA standards. We couldn’t confirm whether receipts are numbered.',
      source: 'https://get.tithe.ly/blog/tax-season-prep-with-tithely',
    },
    giving_statements: {
      support: 'yes',
      note: 'Annual or custom date range statements per donor or household, by email or print.',
      source: 'https://get.tithe.ly/blog/giving-statements',
    },
    offline_gifts: {
      support: 'yes',
      note: 'Cash and cheque gifts can be entered by hand. Cheque scanning needs a compatible scanner.',
      source: 'https://get.tithe.ly/pricing',
    },
    accounting_export: {
      support: 'yes',
      note: 'Syncs gifts to QuickBooks Online. CSV export is available for other accounting software.',
      source: 'https://get.tithe.ly/pricing',
    },
    event_registration: {
      support: 'yes',
      note: 'Public forms and event registration connect to the people database.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/pricing',
    },
    event_checkin: {
      support: 'yes',
      note: 'Staffed check-in, self check-in kiosks and a check-in app, with attendance recorded.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/product/events',
    },
    volunteer_shifts: {
      support: 'yes',
      note: 'Volunteers are assigned to roles, accept or decline requests, set blockout dates and get reminders.',
      plan: 'Church Management or All Access',
      source: 'https://get.tithe.ly/blog/church-volunteer-management',
    },
    volunteer_teams: {
      support: 'yes',
      note: 'Volunteer teams and roles can be customized. Groups can also hold ministry teams.',
      plan: 'Church Management or All Access',
      source: 'https://www.breezechms.com/lp/children-church-check-in',
    },
    turf_cutting: { support: 'unlisted', note: 'We found no tool for dividing households into canvassing areas.' },
    electoral_districts: { support: 'unlisted', note: 'We found no matching of addresses to electoral districts.' },
    walk_sheets: { support: 'unlisted', note: 'We found no printable walk sheets. Printed directories are available.' },
    canvass_app: { support: 'unlisted', note: 'We found no door-to-door canvassing app.' },
    offline_canvassing: { support: 'unlisted', note: 'We found no canvassing app, online or offline.' },
    sign_deliveries: { support: 'unlisted', note: 'We found no yard sign request or delivery feature.' },
    web_forms: {
      support: 'yes',
      note: 'Public forms need no login. Responses can update contact records and add tags.',
      plan: 'Church Management or All Access',
      source: 'https://www.breezechms.com/product/forms',
    },
    petitions: { support: 'unlisted', note: 'We found no online petition feature.' },
    website_builder: {
      support: 'addon',
      note: 'Church Website builder with hosting is a separate Tithely product, and is included in All Access.',
      plan: 'All Access, or the separate Church Website product',
      source: 'https://get.tithe.ly/pricing',
    },
    roles: {
      support: 'yes',
      note: 'Each user account can have its own permissions.',
      plan: 'Church Management or All Access',
      source: 'https://www.breezechms.com/security',
    },
    two_factor: {
      support: 'yes',
      note: 'Authenticator app or text code. Being turned on in stages since November 2026, so some churches may not have it yet.',
      source: 'https://get.tithe.ly/blog/tithely-multi-factor-authentication-church-security',
    },
    audit_log: {
      support: 'yes',
      note: 'Account log records actions by user and date, such as people updated, merged or deleted.',
      plan: 'Church Management or All Access',
      source: 'https://app.breezechms.com/api',
    },
    api: {
      support: 'yes',
      note: 'Published Breeze API covers people, tags, events, forms, volunteers, families and the account log.',
      plan: 'Church Management or All Access',
      source: 'https://app.breezechms.com/api',
    },
    zapier: { support: 'unlisted', note: 'We found no Zapier connection on the integrations page or in searches.' },
    data_location: {
      support: 'unlisted',
      note: 'Tithely says it has servers in the US, Europe and Australia. We found no Canadian option.',
    },
  },
};
