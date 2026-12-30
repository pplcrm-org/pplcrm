import type { ToolComparison } from '../compare-types';

/** From Mailchimp’s own pages. See `VERIFIED_ON` for the date they were read. */
export const MAILCHIMP: ToolComparison = {
  chooseThem: [
    'Email marketing is the main thing you need.',
    'You want A/B tests, ads, social posts and online store connections.',
    'You already have a donor database and need a newsletter tool beside it.',
    'You want to text your list, and you aren’t a political campaign.',
  ],
  chooseUs: [
    'You keep families, gifts, events and volunteers in the same place as your email list.',
    'You answer incoming mail as a team and assign it to someone.',
    'You collect donations and send receipts.',
    'You don’t want stored contacts to raise your price.',
  ],
  readingNote:
    'Mailchimp describes itself as a marketing platform and says to keep donor records in a separate donor database. Several answers below follow from that.',
  answers: {
    free_plan: {
      support: 'yes',
      note: 'Free plan: up to 250 contacts, 500 sends a month (250 a day), 1 audience, 1 user.',
      plan: 'Free',
      source: 'https://mailchimp.com/help/about-mailchimp-pricing-plans/',
    },
    contact_billing: {
      support: 'no',
      note: 'The plan limit and price depend on stored contacts, including people who unsubscribed. Archived, cleaned and deleted contacts don’t count.',
      source: 'https://mailchimp.com/help/about-mailchimp-pricing-plans/',
    },
    households: {
      support: 'unlisted',
      note: 'We found no household or family record. Contacts are individual audience members.',
    },
    organizations: {
      support: 'partial',
      note: 'Contacts can carry a company text field. We found no separate company record linked to several people.',
      source: 'https://mailchimp.com/help/about-contact-profile-pages/',
    },
    custom_fields: {
      support: 'yes',
      note: 'Staff add audience fields of several types. Limit is 30 per audience, or 80 on Premium.',
      plan: 'All plans; more fields on Premium',
      source: 'https://mailchimp.com/help/manage-audience-signup-form-fields/',
    },
    tags: {
      support: 'yes',
      note: 'Staff create tags and apply them to contacts one at a time, in bulk or by automation.',
      source: 'https://mailchimp.com/help/create-add-remove-tags/',
    },
    smart_lists: {
      support: 'yes',
      note: 'Saved segments update as contacts meet the rules. Free and Essentials allow 10 conditions; Standard and Premium allow nested conditions.',
      plan: 'All plans; advanced segments need Standard or Premium',
      source: 'https://mailchimp.com/help/save-and-manage-segments/',
    },
    duplicates: {
      support: 'partial',
      note: 'Blocks repeated email addresses within one audience. We found no tool to merge two records of one person with different emails.',
      source: 'https://mailchimp.com/help/remove-duplicates-and-bounces-with-excel/',
    },
    import_export: {
      support: 'yes',
      note: 'Imports contacts from CSV or TXT files and exports audiences to CSV.',
      source: 'https://mailchimp.com/help/import-contacts-mailchimp/',
    },
    timeline: {
      support: 'yes',
      note: 'Contact profile feed shows sends, opens, clicks, purchases, notes, inbox messages and API events. Gifts appear only through connected systems.',
      source: 'https://mailchimp.com/help/about-contact-profile-pages/',
    },
    newsletters: {
      support: 'yes',
      note: 'Drag-and-drop email builder with templates. Scheduling a send needs Essentials or higher.',
      plan: 'All plans; scheduling needs Essentials or higher',
      source: 'https://mailchimp.com/help/design-an-email-new-builder/',
    },
    ab_testing: {
      support: 'yes',
      note: 'Tests subject line, from name, content or send time. Multivariate tests need Standard or Premium.',
      plan: 'Essentials, Standard or Premium',
      source: 'https://mailchimp.com/help/about-ab-tests/',
    },
    resend_nonopeners: {
      support: 'yes',
      note: 'Scheduled resend to non-openers needs Standard or higher. Other plans can copy the email and send to a segment.',
      plan: 'Standard or Premium; manual method on all plans',
      source: 'https://mailchimp.com/help/resend-an-unopened-campaign/',
    },
    email_automation: {
      support: 'yes',
      note: 'Automation flows start from triggers. Essentials allows 4 steps per flow; Standard and Premium allow up to 200 flows with branching.',
      plan: 'Essentials, Standard or Premium',
      source: 'https://mailchimp.com/pricing/marketing/compare-plans/',
    },
    shared_inbox: {
      support: 'partial',
      note: 'Team inbox for replies and forwarded mail, with comments, labels and To Do/Done status. We found no assignment or Gmail/Microsoft mailbox sync.',
      plan: 'All plans can reply; new conversations need a paid plan',
      source: 'https://mailchimp.com/help/set-up-your-mailchimp-inbox/',
    },
    bulk_sms: {
      support: 'addon',
      note: 'SMS needs paid credits and an approved application; available in Canada and US. Mailchimp says carriers prohibit political campaign messages.',
      plan: 'SMS Marketing add-on on Essentials, Standard or Premium',
      source: 'https://mailchimp.com/help/about-sms-marketing/',
    },
    tasks: {
      support: 'partial',
      note: 'Campaign Manager has marketing tasks with start date, end date and status. We found no assignee or link to a contact.',
      plan: 'Standard or Premium',
      source: 'https://mailchimp.com/help/about-campaign-manager/',
    },
    casework: {
      support: 'partial',
      note: 'Inbox conversations can be marked To Do or Done and labelled. We found no case, ticket or follow-up pipeline record.',
      source: 'https://mailchimp.com/help/view-and-manage-inbox-messages/',
    },
    response_targets: {
      support: 'unlisted',
      note: 'We found no response-time targets or overdue alerts in inbox or task articles.',
    },
    donation_pages: {
      support: 'no',
      note: 'Mailchimp says it is not a payment processor. Emails and landing pages can link to a separate donation platform.',
      source: 'https://mailchimp.com/resources/email-marketing-for-nonprofits/',
    },
    recurring_gifts: {
      support: 'no',
      note: 'Mailchimp says a separate donation platform handles payments and recurring pledges.',
      source: 'https://mailchimp.com/resources/email-marketing-for-nonprofits/',
    },
    donor_self_service: {
      support: 'no',
      note: 'Mailchimp says it is not a donor-management system; giving history and pledges belong in a separate donor database.',
      source: 'https://mailchimp.com/resources/email-marketing-for-nonprofits/',
    },
    cra_receipts: {
      support: 'no',
      note: 'Mailchimp says tax receipts belong in a dedicated donor database.',
      source: 'https://mailchimp.com/resources/email-marketing-for-nonprofits/',
    },
    giving_statements: {
      support: 'unlisted',
      note: 'Mailchimp says gift histories and tax receipts belong in a separate donor database.',
    },
    offline_gifts: { support: 'unlisted', note: 'Mailchimp says gift histories belong in a separate donor database.' },
    accounting_export: {
      support: 'partial',
      note: 'QuickBooks Online integration brings customers, invoices and purchases into Mailchimp. We found no export of gifts to accounting.',
      plan: 'Needs a QuickBooks Online account',
      source: 'https://mailchimp.com/help/connect-disconnect-quickbooks-online/',
    },
    event_registration: {
      support: 'integration',
      note: 'Event registration comes from connected services such as Lil Regie or Eventbrite. Mailchimp landing pages with signup forms can collect names.',
      plan: 'Needs an account with the event service',
      source: 'https://mailchimp.com/integrations/lil-regie/',
    },
    paid_tickets: {
      support: 'integration',
      note: 'Tickets are sold in services such as Humanitix or Eventbrite; attendee and order data syncs to Mailchimp.',
      plan: 'Needs an account with the ticketing service',
      source: 'https://mailchimp.com/integrations/humanitix/',
    },
    event_checkin: {
      support: 'integration',
      note: 'Check-in happens in Eventbrite; a Mailchimp automation flow can start when a contact checks in.',
      plan: 'Needs Eventbrite',
      source: 'https://mailchimp.com/help/all-the-starting-points/',
    },
    child_checkin: {
      support: 'unlisted',
      note: 'We found nothing in its help centre, feature, pricing or developer pages.',
    },
    volunteer_shifts: {
      support: 'unlisted',
      note: 'We found no shift scheduling or sign-up feature. Articles mention texting volunteers shift reminders only.',
    },
    volunteer_teams: {
      support: 'unlisted',
      note: 'We found no volunteer team feature. Tags or audience groups can label contacts as volunteers.',
    },
    voter_data: {
      support: 'unlisted',
      note: 'We found nothing in its help centre, feature, pricing or developer pages.',
    },
    turf_cutting: {
      support: 'unlisted',
      note: 'We found nothing in its help centre, feature, pricing or developer pages.',
    },
    electoral_districts: {
      support: 'unlisted',
      note: 'We found no matching of addresses to electoral districts, ridings or wards.',
    },
    walk_sheets: {
      support: 'unlisted',
      note: 'We found nothing in its help centre, feature, pricing or developer pages.',
    },
    canvass_app: {
      support: 'integration',
      note: 'The directory lists Ecanvasser, a separate canvassing app that sends contacts to Mailchimp. The listing was last updated in November 2019.',
      plan: 'Needs an Ecanvasser account',
      source: 'https://mailchimp.com/integrations/ecanvasser/',
    },
    offline_canvassing: {
      support: 'unlisted',
      note: 'We found nothing in its help centre, feature, pricing or developer pages.',
    },
    phone_banking: { support: 'unlisted', note: 'We found no call lists or recorded call results.' },
    sign_deliveries: {
      support: 'unlisted',
      note: 'We found nothing in its help centre, feature, pricing or developer pages.',
    },
    web_forms: {
      support: 'yes',
      note: 'Hosted, embedded, popup and landing page forms add contacts to the audience.',
      source: 'https://mailchimp.com/help/about-signup-form-options/',
    },
    petitions: {
      support: 'partial',
      note: 'Mailchimp suggests landing pages for petition sign-ups. We found no petition feature such as a signature count or decision-maker delivery.',
      source: 'https://mailchimp.com/resources/email-marketing-for-nonprofits/',
    },
    website_builder: {
      support: 'yes',
      note: 'Website builder and landing pages for all users. A custom domain on a website needs a paid Websites plan.',
      plan: 'All plans; custom domain needs paid Websites plan',
      source: 'https://mailchimp.com/help/about-your-website/',
    },
    social_media: {
      support: 'yes',
      note: 'Publishes posts to Facebook, Instagram and X. Scheduling posts needs Standard or higher. We found no monitoring of mentions.',
      plan: 'All plans; scheduling needs Standard or Premium',
      source: 'https://mailchimp.com/features/social-media/',
    },
    roles: {
      support: 'yes',
      note: 'Owner, Admin, Manager, Author and Viewer levels. Which levels are available depends on the plan.',
      plan: 'Essentials (2 roles), Standard (4), Premium (5)',
      source: 'https://mailchimp.com/help/manage-user-levels-in-your-account/',
    },
    two_factor: {
      support: 'yes',
      note: 'Authenticator app or text message code. When an Owner or Admin enables it, other users must set it up.',
      source: 'https://mailchimp.com/help/set-up-a-two-factor-authentication-app-at-login/',
    },
    sso: {
      support: 'yes',
      note: 'Enterprise SSO through an identity provider using OpenID Connect. Mailchimp says no other protocol is supported.',
      plan: 'Premium',
      source: 'https://mailchimp.com/help/mailchimp-enterprise-sso-user-guide/',
    },
    audit_log: {
      support: 'unlisted',
      note: 'We found no log of staff changes. Contact profiles record contact activity, and account owners get emails about some security changes.',
    },
    staff_mobile_app: {
      support: 'yes',
      note: 'Mailchimp app for iOS and Android covers contacts, campaigns, inbox and reports. Full access for Owner, Admin and Manager users.',
      source: 'https://mailchimp.com/help/about-mailchimp-for-ios/',
    },
    api: {
      support: 'yes',
      note: 'Public REST Marketing API with webhooks and OAuth.',
      source: 'https://mailchimp.com/developer/marketing/',
    },
    zapier: {
      support: 'yes',
      note: 'Zapier connection listed in the Mailchimp integrations directory.',
      source: 'https://mailchimp.com/integrations/zapier/',
    },
    app_marketplace: {
      support: 'yes',
      note: 'Searchable integrations directory with more than 300 listed integrations.',
      source: 'https://mailchimp.com/pricing/marketing/compare-plans/',
    },
    data_location: {
      support: 'no',
      note: 'Mailchimp says its servers are in the United States. We found no choice of location or Canadian storage option.',
      source: 'https://mailchimp.com/about/security/',
    },
    phone_support: {
      support: 'yes',
      note: 'Phone support is included with Premium, in English only. Essentials and Standard have email and chat.',
      plan: 'Premium',
      source: 'https://mailchimp.com/help/mailchimp-support-options/',
    },
  },
};
