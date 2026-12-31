import type { ToolComparison } from '../compare-types';

const PRICING = 'https://www.helpscout.com/pricing/';
const PAID = 'Standard and above';
const doc = (article: string): string => `https://docs.helpscout.com/article/${article}`;

/** From Help Scout’s own pages. See `verifiedOn` for the date they were read. */
export const HELP_SCOUT: ToolComparison = {
  verifiedOn: '31 December 2026',
  chooseThem: [
    'Answering messages is the whole job, and you have a CRM already.',
    'You want live chat, WhatsApp, Instagram or Messenger in the same inbox.',
    'You want a help centre where people can find answers themselves.',
    'You want an AI assistant that answers for you.',
  ],
  chooseUs: [
    'You want each message on the same record as the person’s household, gifts, events and shifts.',
    'You send newsletters to the people you help.',
    'You want to give tasks with due dates to your team.',
    'You want your records stored in Canada.',
  ],
  readingNote: 'Help Scout is made for customer support, so many features on this list are outside what it does.',
  answers: {
    free_plan: {
      support: 'yes',
      note: '5 users and one inbox, for replies to 25 people a month.',
      source: PRICING,
    },
    contact_billing: { support: 'yes', note: 'The price depends on the number of users.', plan: PAID, source: PRICING },
    households: { support: 'unlisted', note: 'We found no household or family records.' },
    organizations: {
      support: 'yes',
      note: 'A company page shows its contacts and conversations.',
      plan: 'Plus or Pro',
      source: PRICING,
    },
    custom_fields: {
      support: 'yes',
      note: 'Up to 50 for contacts and 50 for companies.',
      plan: PAID,
      source: doc('1385-customer-properties'),
    },
    tags: { support: 'partial', note: 'Tags are for conversations. We found none for people.', source: PRICING },
    smart_lists: { support: 'unlisted', note: 'Views sort conversations. We found no lists of people.' },
    duplicates: {
      support: 'partial',
      note: 'You can merge two contacts or companies. We found no search for duplicates.',
      source: doc('66-merge-duplicate-customer-profiles'),
    },
    import_export: {
      support: 'partial',
      note: 'Reports can be exported. For contacts you ask support for a file of names and email addresses, or use the API.',
      source: doc('466-data-export-options'),
    },
    timeline: {
      support: 'partial',
      note: 'Shows a contact’s earlier conversations. We found no gifts, events or visits.',
      source: PRICING,
    },
    newsletters: {
      support: 'integration',
      note: 'Staff can add a contact to a Mailchimp list from the inbox.',
      plan: 'Needs a Mailchimp account',
      source: doc('272-connect-help-scout-and-mailchimp-see-list-subscriptions-in-the-sidebar'),
    },
    resend_nonopeners: { support: 'unlisted', note: 'We found no newsletters of its own.' },
    email_automation: {
      support: 'partial',
      note: 'Workflows sort, assign and answer conversations. We found no email series.',
      plan: PAID,
      source: PRICING,
    },
    shared_inbox: {
      support: 'yes',
      note: 'Email on every plan. Paid plans add live chat, WhatsApp, Instagram and Messenger.',
      source: PRICING,
    },
    tasks: { support: 'unlisted', note: 'Conversations can be assigned and snoozed. We found no separate tasks.' },
    casework: {
      support: 'yes',
      note: 'Each conversation has an owner, notes and a history.',
      source: doc('842-assign-conversations'),
    },
    response_targets: {
      support: 'yes',
      note: 'Targets for the first reply and more. Standard has one policy, for every conversation.',
      plan: PAID,
      source: doc('1751-create-and-manage-service-level-agreements-slas'),
    },
    donation_pages: { support: 'unlisted', note: 'We found no donation pages.' },
    recurring_gifts: { support: 'unlisted', note: 'We found no donations.' },
    donor_self_service: { support: 'unlisted', note: 'We found no donations.' },
    cra_receipts: { support: 'unlisted', note: 'We found no tax receipts.' },
    giving_statements: { support: 'unlisted', note: 'We found no giving statements.' },
    offline_gifts: { support: 'unlisted', note: 'We found no gift records.' },
    accounting_export: { support: 'unlisted', note: 'We found no accounting export.' },
    event_registration: { support: 'unlisted', note: 'We found no event registration.' },
    event_checkin: { support: 'unlisted', note: 'We found no check-in.' },
    volunteer_shifts: { support: 'unlisted', note: 'We found no volunteer shifts.' },
    volunteer_teams: { support: 'unlisted', note: 'Its teams are for assigning conversations to staff.' },
    turf_cutting: { support: 'unlisted', note: 'We found no canvassing.' },
    electoral_districts: { support: 'unlisted', note: 'We found no matching of addresses to districts.' },
    walk_sheets: { support: 'unlisted', note: 'We found no canvassing.' },
    canvass_app: { support: 'unlisted', note: 'Its mobile app is for answering messages.' },
    offline_canvassing: { support: 'unlisted', note: 'We found no canvassing.' },
    sign_deliveries: { support: 'unlisted', note: 'We found no deliveries.' },
    web_forms: {
      support: 'partial',
      note: 'A contact form for your website sends messages to the inbox. We found no forms with your own questions.',
      source: PRICING,
    },
    petitions: { support: 'unlisted', note: 'We found no petitions.' },
    website_builder: {
      support: 'partial',
      note: 'Docs makes a help centre with articles, not a full website.',
      source: PRICING,
    },
    roles: {
      support: 'yes',
      note: 'Owner, administrator and user. Changing what a role may do needs Plus or Pro.',
      source: doc('15-user-roles-and-permissions'),
    },
    two_factor: {
      support: 'yes',
      note: 'With an authenticator app, a security key or a text message.',
      source: doc('907-set-up-two-factor-authentication'),
    },
    audit_log: { support: 'unlisted', note: 'We found no log of staff changes.' },
    api: { support: 'yes', note: 'Covers contacts and conversations, with webhooks.', plan: PAID, source: PRICING },
    zapier: {
      support: 'yes',
      note: 'Has an app in Zapier. The free plan allows one integration.',
      source: 'https://www.helpscout.com/help-desk-integration/',
    },
    data_location: { support: 'unlisted', note: 'It runs on Amazon’s servers. We found no Canadian option.' },
  },
};
