import type { ToolComparison } from '../compare-types';

const PRICING = 'https://www.ecanvasser.com/pricing';
const HELPDESK = 'https://www.ecanvasser.com/feature/helpdesk';
const LISTS = 'https://www.ecanvasser.com/feature/contact-database-filters';

/** From Ecanvasser’s own pages. See `verifiedOn` for the date they were read. */
export const ECANVASSER: ToolComparison = {
  verifiedOn: '31 December 2026',
  chooseThem: [
    'You knock on doors all year and don’t need newsletters or donations in the same place.',
    'You want an app from the App Store or Google Play in one of 13 languages.',
    'You want to see where canvassers are while they work.',
    'You need teams in several countries or sales territories.',
  ],
  chooseUs: [
    'You also send newsletters, take donations or run events, and want them on the same record.',
    'You answer email as a team.',
    'You only canvass for part of the year and want to keep the rest of your CRM.',
    'You want your records stored in Canada.',
  ],
  readingNote:
    'Ecanvasser is made for door-to-door teams. We read its product and pricing pages, and couldn’t open its support site.',
  answers: {
    free_plan: { support: 'no', note: 'There is a 7-day free trial.', source: PRICING },
    contact_billing: {
      support: 'partial',
      note: 'Core holds up to 50,000 contacts and Pro up to 1,000,000. The price goes up with contacts or houses, whichever is more. Users are unlimited.',
      plan: 'Enterprise',
      source: PRICING,
    },
    households: {
      support: 'partial',
      note: 'Houses are counted apart from contacts. We couldn’t confirm how it shows the people at one address.',
      source: PRICING,
    },
    organizations: { support: 'unlisted', note: 'We found no company records.' },
    custom_fields: { support: 'yes', note: 'Text, ratings and attachments.', source: PRICING },
    tags: { support: 'unlisted', note: 'It has star ratings and statuses. We found no tags.' },
    smart_lists: { support: 'yes', note: 'Saved filters become lists that update with new data.', source: LISTS },
    duplicates: { support: 'yes', note: 'Duplicates can be cleaned up and merged.', source: PRICING },
    import_export: { support: 'yes', note: 'Imports CSV and Excel files, and exports your data.', source: PRICING },
    timeline: {
      support: 'partial',
      note: 'Conversations at the door and requests are on the contact. We found no gifts, newsletters or events there.',
      source: HELPDESK,
    },
    newsletters: {
      support: 'integration',
      note: 'Contacts can sync to Mailchimp, which sends the email.',
      plan: 'Needs a Mailchimp account',
      source: 'https://www.ecanvasser.com/integrations/mailchimp',
    },
    resend_nonopeners: { support: 'unlisted', note: 'We found no newsletters of its own.' },
    email_automation: {
      support: 'integration',
      note: 'Zapier can start steps in other apps.',
      plan: 'Needs Zapier',
      source: 'https://www.ecanvasser.com/integrations/zapier',
    },
    shared_inbox: {
      support: 'unlisted',
      note: 'Helpdesk holds requests from the door, calls and email. We found no way to connect a mailbox.',
    },
    tasks: {
      support: 'partial',
      note: 'Requests in Helpdesk have an owner, priority and status. We found no tasks apart from those.',
      source: HELPDESK,
    },
    casework: {
      support: 'yes',
      note: 'Helpdesk assigns each request, tracks its status and links it to the contact.',
      source: HELPDESK,
    },
    response_targets: { support: 'unlisted', note: 'It reports how long requests take. We found no targets.' },
    donation_pages: { support: 'unlisted', note: 'We found no donation pages.' },
    recurring_gifts: { support: 'unlisted', note: 'We found no donations.' },
    donor_self_service: { support: 'unlisted', note: 'We found no donations.' },
    cra_receipts: { support: 'unlisted', note: 'We found no tax receipts.' },
    giving_statements: { support: 'unlisted', note: 'We found no giving statements.' },
    offline_gifts: { support: 'unlisted', note: 'We found no gift records.' },
    accounting_export: { support: 'unlisted', note: 'We found no accounting export.' },
    event_registration: {
      support: 'no',
      note: 'Events are for team members only and aren’t public.',
      source: PRICING,
    },
    event_checkin: { support: 'unlisted', note: 'We found no check-in.' },
    volunteer_shifts: { support: 'unlisted', note: 'It has events for the team. We found no public shift sign-up.' },
    volunteer_teams: {
      support: 'yes',
      note: 'Unlimited teams, with areas and lists assigned to each.',
      source: PRICING,
    },
    turf_cutting: {
      support: 'yes',
      note: 'Draw areas on a map, or split a list evenly between people.',
      source: 'https://www.ecanvasser.com/feature/territory-mapping',
    },
    electoral_districts: {
      support: 'unlisted',
      note: 'Contacts can be filtered by elections data. We found no matching of addresses to districts.',
    },
    walk_sheets: { support: 'yes', note: 'Walk lists can be printed.', source: PRICING },
    canvass_app: { support: 'yes', note: 'An iOS and Android app for unlimited users.', source: PRICING },
    offline_canvassing: {
      support: 'yes',
      note: 'Visits, notes and photos are kept on the phone and sync later.',
      source: 'https://www.ecanvasser.com/feature/offline-canvassing',
    },
    sign_deliveries: {
      support: 'partial',
      note: 'You can list contacts who asked for a lawn sign and split them for delivery. We found no delivery records.',
      source: LISTS,
    },
    web_forms: { support: 'unlisted', note: 'Canvassers fill in surveys at the door. We found no public forms.' },
    petitions: { support: 'unlisted', note: 'Canvassers can collect signatures. We found no online petitions.' },
    website_builder: { support: 'unlisted', note: 'We found no website builder.' },
    roles: { support: 'yes', note: 'Roles and permissions for users and teams.', source: PRICING },
    two_factor: { support: 'yes', note: 'Included on every plan.', source: PRICING },
    audit_log: { support: 'unlisted', note: 'We found no log of staff changes.' },
    api: {
      support: 'addon',
      note: '$99 a month more on Pro, and included for 1,000,000 contacts. Core doesn’t offer it.',
      plan: 'Pro or Enterprise',
      source: PRICING,
    },
    zapier: {
      support: 'yes',
      note: 'Has an app in Zapier.',
      source: 'https://www.ecanvasser.com/integrations/zapier',
    },
    data_location: {
      support: 'no',
      note: 'Data is kept in California or Dublin, depending on where you are.',
      source: PRICING,
    },
  },
};
