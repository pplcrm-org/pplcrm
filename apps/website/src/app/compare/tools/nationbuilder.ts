import type { ToolComparison } from '../compare-types';

/** From NationBuilder’s own pages. See `VERIFIED_ON` for the date they were read. */
export const NATIONBUILDER: ToolComparison = {
  chooseThem: [
    'You want your website and your database in one product.',
    'You text supporters or run phone banks.',
    'You sell event tickets.',
    'You campaign in the US and want the voter file supplied.',
  ],
  chooseUs: [
    'You want an app for canvassing on phones, even offline, from the same company as your database.',
    'You deliver lawn signs.',
    'You store many people but email only some of them.',
    'You want to start on a free plan.',
  ],
  answers: {
    free_plan: {
      support: 'no',
      note: 'The pricing page lists three paid plans, Starter, Pro and Enterprise, with a 14-day free trial of Starter or Pro.',
      source: 'https://nationbuilder.com/pricing',
    },
    contact_billing: {
      support: 'no',
      note: 'The price depends on people with an opted-in email or phone number. There is also a cap on all the people you store.',
      source: 'https://nationbuilder.com/pricing',
    },
    households: {
      support: 'yes',
      note: 'Groups people who share a primary address into households automatically; more than twenty people at one address are listed separately.',
      source: 'https://support.nationbuilder.com/en/articles/2306159-how-to-use-householding',
    },
    organizations: {
      support: 'yes',
      note: 'Organization profiles, linked to people through relationships such as employee, member or board member.',
      source: 'https://support.nationbuilder.com/en/articles/2291151-organization-profiles',
    },
    custom_fields: {
      support: 'yes',
      note: 'Custom fields on people and donations. Pro includes 5, with more as an add-on; Enterprise includes 100; Starter includes none.',
      plan: 'Pro or Enterprise',
      source: 'https://nationbuilder.com/pricing',
    },
    tags: {
      support: 'yes',
      note: 'Tags on profiles, added by staff, by website actions, or automatically by a saved filter.',
      source: 'https://support.nationbuilder.com/en/articles/2305680-how-to-use-tags',
    },
    smart_lists: {
      support: 'yes',
      note: 'Saved filters update as people match the rules. Lists are static and do not change after creation.',
      source: 'https://support.nationbuilder.com/en/articles/2305593-filters-vs-lists-vs-tags',
    },
    duplicates: {
      support: 'yes',
      note: 'Suggests possible duplicates once a day; staff confirm each merge or merge two profiles manually.',
      source: 'https://support.nationbuilder.com/en/articles/2309006-merge-duplicate-profiles',
    },
    import_export: {
      support: 'yes',
      note: 'CSV import of people, voters, donations and memberships; CSV export of people and other records.',
      source: 'https://support.nationbuilder.com/en/articles/2308695-how-to-export',
    },
    timeline: {
      support: 'yes',
      note: 'Each profile has an activity stream of the person’s interactions, plus logged contacts, notes and email sent or received.',
      source: 'https://support.nationbuilder.com/en/articles/2887313-understand-the-elements-of-a-person-s-profile',
    },
    newsletters: {
      support: 'yes',
      note: 'Drag-and-drop editor with scheduling. The Starter and Pro plans have an email cap.',
      source: 'https://support.nationbuilder.com/en/articles/8077751-create-an-email-blast',
    },
    ab_testing: {
      support: 'yes',
      note: 'Tests the email sender or the subject line, one variable at a time.',
      plan: 'Pro or Enterprise',
      source: 'https://support.nationbuilder.com/en/articles/2344147-a-b-test-your-email-blasts',
    },
    resend_nonopeners: {
      support: 'partial',
      note: 'Staff build and save a filter of people who have not opened the email, then create another email blast to them.',
      source: 'https://support.nationbuilder.com/en/articles/2363138-sending-a-targeted-email',
    },
    email_automation: {
      support: 'yes',
      note: 'Emails sent in order after an action on your website, a filter or a list. Starter and Pro include one series.',
      source: 'https://support.nationbuilder.com/en/articles/6680735-create-an-automation',
    },
    shared_inbox: {
      support: 'partial',
      note: 'Incoming email arrives at a NationBuilder address or by forwarding. Gmail, Yahoo and AOL addresses can’t be connected.',
      source: 'https://support.nationbuilder.com/en/articles/2343575-connect-an-email-address-to-a-broadcaster',
    },
    bulk_sms: {
      support: 'yes',
      note: 'Text blasts to opted-in people in the US and Canada. Messages beyond the plan allowance cost extra.',
      plan: 'Pro or Enterprise; add-on for Starter',
      source: 'https://support.nationbuilder.com/en/articles/2344046-text-messaging-with-nationbuilder',
    },
    tasks: {
      support: 'partial',
      note: 'Steps on a person’s path can have an assignee and due date. We found no separate task list.',
      source: 'https://support.nationbuilder.com/en/articles/2291117-create-a-path',
    },
    casework: {
      support: 'yes',
      note: 'Uses “paths”. NationBuilder describes one for a constituent’s request, from received to closed.',
      source: 'https://support.nationbuilder.com/en/articles/5017591-what-paths-should-i-set-up-in-my-nation',
    },
    response_targets: {
      support: 'partial',
      note: 'Path steps have due dates, and a filter finds overdue steps. We found no automatic overdue alert.',
      source: 'https://support.nationbuilder.com/en/articles/5802625-people-filters-listed-by-category',
    },
    donation_pages: {
      support: 'yes',
      note: 'Donation pages take card payments on the hosted website through NationBuilder Payments.',
      source: 'https://support.nationbuilder.com/en/articles/2319624-create-a-donation-page',
    },
    recurring_gifts: {
      support: 'yes',
      note: 'Donors can give monthly or annually. A page can offer one-time gifts, recurring gifts, or both.',
      source: 'https://support.nationbuilder.com/en/articles/2319624-create-a-donation-page',
    },
    donor_self_service: {
      support: 'yes',
      note: 'Supporter portal shows payment history and lets donors update cards, cancel, and change amounts if staff allow it. Needs NationBuilder Payments.',
      source: 'https://support.nationbuilder.com/en/articles/6512100-setting-up-the-supporter-portal',
    },
    cra_receipts: {
      support: 'integration',
      note: 'Third-party app Free Charity Receipts issues numbered CRA receipts from NationBuilder donations. Built-in receipts are not described as CRA receipts.',
      plan: 'Free Charity Receipts (third-party app)',
      source: 'https://nationbuilder.com/issue_cra_compliant_donation_and_tax_receipts_straight_from_nationbuilder',
    },
    giving_statements: {
      support: 'integration',
      note: 'Third-party app Facturly Receipts lists year-end receipts for monthly donors. We found no built-in yearly statement.',
      plan: 'Facturly Receipts (third-party app)',
      source: 'https://nationbuilder.com/facturly',
    },
    offline_gifts: {
      support: 'yes',
      note: 'Staff record a gift on a person’s profile or in Finances and choose cash or cheque as the payment type.',
      source: 'https://support.nationbuilder.com/en/articles/2344242-create-or-record-an-individual-donation',
    },
    accounting_export: {
      support: 'integration',
      note: 'QuickBooks connection is documented through Zapier. Donation and payout data can also be exported as CSV.',
      plan: 'Zapier (third-party service)',
      source: 'https://nationbuilder.com/zapier_templates',
    },
    event_registration: {
      support: 'yes',
      note: 'Public event pages accept RSVPs and can have a maximum capacity.',
      source: 'https://support.nationbuilder.com/en/articles/2319673-setting-up-an-event',
    },
    paid_tickets: {
      support: 'yes',
      note: 'Event pages sell tickets at several price levels, using a linked donation page for payment.',
      source: 'https://support.nationbuilder.com/en/articles/9981557-sell-tickets-to-an-event-using-nationbuilder',
    },
    event_checkin: {
      support: 'yes',
      note: 'Staff tick attendees in the control panel or on a printed list. QR check-in is through the third-party HandyNation app.',
      source: 'https://nationbuilder.com/stop_chasing_rsvps',
    },
    child_checkin: {
      support: 'unlisted',
      note: 'We found no mention of children’s check-in, labels or guardian matching in the help centre or on the website.',
    },
    volunteer_shifts: {
      support: 'yes',
      note: 'Event pages can offer shifts with a start time, duration and sign-up goal. Volunteer options don’t show on ticketed event pages.',
      source: 'https://support.nationbuilder.com/en/articles/2319673-setting-up-an-event',
    },
    volunteer_teams: {
      support: 'partial',
      note: 'Volunteers choose roles, which add tags. Groups assign staff users to some of the people, on Enterprise and Network only.',
      plan: 'Enterprise or Network for Groups',
      source: 'https://support.nationbuilder.com/en/articles/5587516-how-to-use-groups',
    },
    voter_data: {
      support: 'yes',
      note: 'NationBuilder says it provides the voter file from the state government. Pro and Enterprise can also import voter data and election history.',
      source: 'https://support.nationbuilder.com/en/articles/2290973-guide-build-your-campaign',
    },
    turf_cutting: {
      support: 'yes',
      note: 'Staff draw turf on a map and save the people inside it as a list.',
      plan: 'Pro or Enterprise',
      source: 'https://support.nationbuilder.com/en/articles/2306507-how-to-use-map-view-and-turf-cut',
    },
    electoral_districts: {
      support: 'yes',
      note: 'Assigns districts from addresses in 15 countries, including Canadian federal ridings, provincial constituencies and some municipal wards.',
      plan: 'Pro or Enterprise',
      source: 'https://nationbuilder.com/pricing',
    },
    walk_sheets: {
      support: 'yes',
      note: 'Prints walk sheets from a list, including versions split by odd and even house numbers.',
      plan: 'Pro or Enterprise',
      source: 'https://nationbuilder.com/pricing',
    },
    canvass_app: {
      support: 'integration',
      note: 'Uses apps made by other companies, including HandyNation, Ecanvasser and Qomon, which sync with NationBuilder.',
      plan: 'HandyNation, Ecanvasser or Qomon (third-party apps)',
      source: 'https://nationbuilder.com/handynation',
    },
    offline_canvassing: {
      support: 'integration',
      note: 'Third-party app HandyNation stores door visits without signal and syncs when back online.',
      plan: 'HandyNation (third-party app)',
      source: 'https://nationbuilder.com/handynation',
    },
    phone_banking: {
      support: 'yes',
      note: 'Volunteers call through a list in call view and record results on profiles. Printed call sheets need Pro or Enterprise.',
      source: 'https://support.nationbuilder.com/en/articles/2306427-set-up-a-phone-bank',
    },
    sign_deliveries: {
      support: 'partial',
      note: 'NationBuilder gives an example of tracking yard sign requests on a path. We found no delivery feature.',
      source: 'https://support.nationbuilder.com/en/articles/2291694-how-to-use-permission-sets-with-paths',
    },
    web_forms: {
      support: 'yes',
      note: 'Signup and other action pages collect details and add new information to the person’s profile.',
      source: 'https://support.nationbuilder.com/en/articles/2319649-create-a-signup-page',
    },
    petitions: {
      support: 'yes',
      note: 'Petition pages collect signatures and can show progress toward a goal.',
      source: 'https://support.nationbuilder.com/en/articles/2327303-create-a-petition',
    },
    website_builder: {
      support: 'yes',
      note: 'Hosted website with themes, custom domain and more than 30 page types. Starter and Pro include one website.',
      source: 'https://nationbuilder.com/pricing',
    },
    social_media: {
      support: 'unlisted',
      note: 'Staff can connect a Facebook page to record people’s interactions with it. We couldn’t confirm that NationBuilder publishes posts.',
    },
    roles: {
      support: 'yes',
      note: 'Permission sets control what each staff user can see and do. The number of sets depends on the plan.',
      source: 'https://support.nationbuilder.com/en/articles/2362659-create-edit-or-delete-a-permission-set',
    },
    two_factor: {
      support: 'yes',
      note: 'Multi-factor authentication for every login. It can’t be fully turned off.',
      source:
        'https://support.nationbuilder.com/en/articles/9789620-configure-multi-factor-authentication-mfa-for-your-nation',
    },
    sso: {
      support: 'yes',
      note: 'Single sign-on with SAML, OIDC, Okta, Microsoft Entra ID and Google Workspace.',
      plan: 'Enterprise or Network',
      source: 'https://support.nationbuilder.com/en/articles/10732604-integrate-single-sign-on-sso',
    },
    audit_log: {
      support: 'partial',
      note: 'Logs permanent deletions, personal data downloads and digital will changes, which staff read from a snapshot. We found no general log of staff changes.',
      source: 'https://support.nationbuilder.com/en/articles/2309057-remove-a-profile',
    },
    staff_mobile_app: {
      support: 'integration',
      note: 'Its directory lists HandyNation, made by another company. We found no app made by NationBuilder.',
      plan: 'HandyNation (third-party app)',
      source: 'https://nationbuilder.com/handynation',
    },
    api: {
      support: 'yes',
      note: 'Documented public web API, version 2. The pricing page lists developer API access on Enterprise only.',
      plan: 'Enterprise',
      source: 'https://nationbuilder.com/pricing',
    },
    zapier: {
      support: 'yes',
      note: 'NationBuilder has its own Zapier integration, with documented triggers and actions.',
      source: 'https://support.nationbuilder.com/en/articles/10128896-connecting-zapier-to-nationbuilder',
    },
    app_marketplace: {
      support: 'yes',
      note: 'Public directory of third-party apps and integrations.',
      source: 'https://nationbuilder.com/apps_integrations_directory',
    },
    data_location: {
      support: 'unlisted',
      note: 'Terms allow storage in the United States or other countries. We found no customer choice of location and no Canadian option.',
    },
    phone_support: {
      support: 'no',
      note: 'General support phone line ended in 2022; support is by chat and email. Enterprise account managers take scheduled calls.',
      source: 'https://nationbuilder.com/the_next_evolution_of_support',
    },
  },
};
