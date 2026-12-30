import type { ToolComparison } from '../compare-types';

/** From HubSpot’s own pages. See `VERIFIED_ON` for the date they were read. */
export const HUBSPOT: ToolComparison = {
  chooseThem: [
    'You have a sales team, or several departments sharing one system.',
    'You need your own fields on every record.',
    'You want your website, social posts and ads run from the same place.',
    'You need numbered tickets, a help desk or phone support.',
  ],
  chooseUs: [
    'You keep track of households as well as people.',
    'You issue Canadian donation receipts.',
    'Volunteers knock on doors or deliver signs for you.',
    'You want public shift sign-ups, and attendance and hours on each volunteer’s record.',
  ],
  readingNote:
    'HubSpot sells its features in separate Hubs, such as Marketing Hub and Service Hub, each with its own Starter, Professional and Enterprise editions. We name the one you’d need under each answer.',
  answers: {
    free_plan: {
      support: 'yes',
      note: 'Free edition for up to two users, 1,000 contacts, and 2,000 marketing emails a month with HubSpot branding.',
      plan: 'HubSpot free tools',
      source: 'https://legal.hubspot.com/hubspot-product-and-services-catalog/free-tools',
    },
    contact_billing: {
      support: 'partial',
      note: 'You pay only for the contacts you market to, but storage is limited: 1,000 contacts on the free edition and 15 million on paid ones.',
      source: 'https://knowledge.hubspot.com/account/understand-marketing-contacts-billing',
    },
    households: {
      support: 'partial',
      note: 'No household record. Contacts can be associated with other contacts. Custom relationship labels need Professional; a custom household object needs Enterprise.',
      plan: 'Labels need Professional; custom objects need Enterprise',
      source: 'https://knowledge.hubspot.com/records/associate-records',
    },
    organizations: {
      support: 'yes',
      note: 'Company records can be associated with contacts, and one contact can be associated with several companies.',
      source: 'https://knowledge.hubspot.com/records/associate-records',
    },
    custom_fields: {
      support: 'yes',
      note: 'Staff can create custom properties on contacts and other records. The free edition allows 10 custom properties.',
      source: 'https://knowledge.hubspot.com/properties/create-and-edit-properties',
    },
    tags: {
      support: 'partial',
      note: 'Object tags cover deals, tickets and other listed objects, not contacts. A custom property can hold labels on contacts.',
      plan: 'Sales Hub or Service Hub Starter and above; Smart CRM Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/object-settings/color-coded-object-tags',
    },
    smart_lists: {
      support: 'yes',
      note: 'Active segments, previously called lists, update their members from rules. The free edition allows 10 active segments.',
      source: 'https://knowledge.hubspot.com/segments/create-active-or-static-lists',
    },
    duplicates: {
      support: 'yes',
      note: 'A duplicates manager finds possible duplicate contacts and companies. Merging two records by hand is available in all plans.',
      plan: 'Duplicates manager: Professional or Enterprise; bulk management: Data Hub Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/records/manage-duplicate-records',
    },
    import_export: {
      support: 'yes',
      note: 'Contacts can be imported from and exported to files. The catalogue lists daily import and export limits.',
      source: 'https://legal.hubspot.com/hubspot-product-and-services-catalog/free-tools',
    },
    timeline: {
      support: 'yes',
      note: 'Each record has an activity timeline with emails, calls, notes, tasks, meetings and form submissions.',
      source: 'https://knowledge.hubspot.com/records/filter-activities-on-a-record-timeline',
    },
    newsletters: {
      support: 'yes',
      note: 'Bulk marketing email with a drag-and-drop editor and scheduling. The free edition sends 2,000 emails a month with HubSpot branding.',
      source: 'https://legal.hubspot.com/hubspot-product-and-services-catalog/free-tools',
    },
    ab_testing: {
      support: 'yes',
      note: 'A/B tests of email send the best-performing version to the remaining recipients.',
      plan: 'Marketing Hub Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/marketing-email/run-a-b-tests-on-marketing-email-subject-lines',
    },
    resend_nonopeners: {
      support: 'partial',
      note: 'The send-to-more feature skips original recipients. HubSpot recommends cloning the email and sending the clone to a chosen segment.',
      source: 'https://knowledge.hubspot.com/marketing-email/send-marketing-emails-to-more-contacts',
    },
    email_automation: {
      support: 'yes',
      note: 'Workflows send automated emails after events such as a form submission.',
      plan: 'Marketing Hub Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/marketing-email/create-automated-emails-to-use-in-workflows',
    },
    shared_inbox: {
      support: 'yes',
      note: 'Team email from Gmail or Office 365 arrives in a shared inbox where conversations can be assigned. Free edition: one inbox.',
      plan: 'All plans; automatic routing needs a Sales Seat or Service Seat',
      source: 'https://knowledge.hubspot.com/inbox/connect-channels-to-the-conversations-inbox',
    },
    bulk_sms: {
      support: 'addon',
      note: 'Bulk text messages need an SMS add-on and contact opt-in. Messages go only from US-based numbers to +1 numbers.',
      plan: 'Marketing Hub Professional or Enterprise, plus an SMS add-on',
      source: 'https://legal.hubspot.com/hubspot-product-and-services-catalog/add-ons',
    },
    tasks: {
      support: 'yes',
      note: 'Tasks have an assignee, a due date and reminders, and can be linked to contacts.',
      source: 'https://knowledge.hubspot.com/tasks/create-tasks',
    },
    casework: {
      support: 'yes',
      note: 'Tickets track requests through a pipeline and can be assigned to staff. The help desk workspace needs Service Hub Professional.',
      plan: 'Tickets: all plans; help desk: Service Hub Professional or Enterprise',
      source: 'https://legal.hubspot.com/hubspot-product-and-services-catalog/free-tools',
    },
    response_targets: {
      support: 'yes',
      note: 'Service level goals cover first reply, next reply and closing time, with due soon and overdue status on tickets.',
      plan: 'Service Hub Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/help-desk/set-sla-goals-in-help-desk',
    },
    donation_pages: {
      support: 'yes',
      note: 'Payment links collect one-time and recurring donations through a checkout page. HubSpot says its payment tools are not designed for political contributions.',
      plan: 'Every plan with Stripe; HubSpot payments needs a paid plan',
      source: 'https://knowledge.hubspot.com/payment-links/create-and-share-a-products-payment-link',
    },
    recurring_gifts: {
      support: 'yes',
      note: 'A payment link with a recurring line item starts a subscription that charges the donor automatically.',
      plan: 'Every plan with Stripe; HubSpot payments needs a paid plan',
      source: 'https://knowledge.hubspot.com/payment-links/create-and-share-a-products-payment-link',
    },
    donor_self_service: {
      support: 'partial',
      note: 'A billing portal lets people manage subscriptions, invoices and payment methods. HubSpot does not describe a donor giving history in it.',
      plan: 'Revenue Hub Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/payment-processing/set-up-a-billing-portal',
    },
    cra_receipts: {
      support: 'unlisted',
      note: 'HubSpot sends payment receipts by email. We found no mention of numbered official Canadian donation receipts.',
    },
    giving_statements: {
      support: 'partial',
      note: 'A HubSpot blog says document automation generates year-end tax receipts. We found no help article on yearly giving statements.',
      source: 'https://blog.hubspot.com/marketing/best-crm-for-nonprofits',
    },
    offline_gifts: {
      support: 'yes',
      note: 'Staff can create payment records by hand for payments received outside HubSpot, such as cheques and bank transfers.',
      source: 'https://knowledge.hubspot.com/payments/understand-how-to-collect-payments-in-hubspot',
    },
    accounting_export: {
      support: 'integration',
      note: 'Syncs contacts, invoices and payments with QuickBooks Online or Xero. The QuickBooks connection supports only U.S. QuickBooks accounts.',
      plan: 'All plans; some sync features need a higher subscription',
      source: 'https://knowledge.hubspot.com/integrations/connect-hubspot-and-quickbooks-online',
    },
    event_registration: {
      support: 'partial',
      note: 'A HubSpot form on a page can register contacts to a marketing event through a workflow. Eventbrite registrations can also sync.',
      plan: 'Forms and pages: all plans; workflow registration: Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/integrations/use-marketing-events',
    },
    paid_tickets: {
      support: 'partial',
      note: 'An event registration form can send people to a payment link. HubSpot does not describe issuing tickets; marketplace apps do.',
      plan: 'Every plan with Stripe; HubSpot payments needs a paid plan',
      source: 'https://knowledge.hubspot.com/forms/redirect-a-form-to-a-payment-link',
    },
    event_checkin: {
      support: 'integration',
      note: 'Third-party HubSpot Marketplace apps such as hapily check guests in with QR codes. HubSpot itself records attendance by import or workflow.',
      plan: 'Third-party app from the HubSpot Marketplace',
      source: 'https://ecosystem.hubspot.com/marketplace/listing/hapily-event-management-for-hubspot-3974203',
    },
    child_checkin: {
      support: 'unlisted',
      note: 'We found no mention of children’s check-in, guardian matching or check-in labels.',
    },
    volunteer_shifts: {
      support: 'partial',
      note: 'Volunteers are tracked as contacts with logged hours. HubSpot says it works better for coordination than as a standalone scheduling tool.',
      source: 'https://www.hubspot.com/nonprofits',
    },
    volunteer_teams: {
      support: 'partial',
      note: 'Volunteers are contacts and can be grouped with segments. HubSpot’s Teams feature is for account users, not volunteers.',
      plan: 'Segments: all plans; user teams: Professional or Enterprise',
      source: 'https://www.hubspot.com/nonprofits',
    },
    voter_data: {
      support: 'no',
      note: 'HubSpot says it is not a voter-file management system and does not replace one.',
      source: 'https://blog.hubspot.com/marketing/crm-for-political-campaigns',
    },
    turf_cutting: {
      support: 'unlisted',
      note: 'We found no mention of dividing households into canvassing areas. Third-party sales territory apps are in the HubSpot Marketplace.',
    },
    electoral_districts: {
      support: 'unlisted',
      note: 'We found no mention of matching an address to an electoral district, riding or ward.',
    },
    walk_sheets: { support: 'unlisted', note: 'We found no mention of printable walk sheets.' },
    canvass_app: {
      support: 'partial',
      note: 'The mobile app can log notes, meetings and calls on a contact. We found no door-to-door canvassing tool.',
      source: 'https://knowledge.hubspot.com/records/work-with-records-in-the-hubspot-mobile-app',
    },
    offline_canvassing: {
      support: 'partial',
      note: 'Offline mode shows the 50 most recently viewed contacts, logs activities and syncs later. It has no canvassing tool.',
      plan: 'Any Starter, Professional or Enterprise Hub; Smart CRM or Revenue Hub Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/records/access-records-offline-in-the-hubspot-mobile-app',
    },
    phone_banking: {
      support: 'yes',
      note: 'The sales power dialer queues selected contacts, and callers record an outcome and notes after each call.',
      plan: 'Sales Hub Enterprise; single calls from the browser: Sales Hub or Service Hub Starter and above',
      source: 'https://knowledge.hubspot.com/calling/use-the-sales-power',
    },
    sign_deliveries: {
      support: 'unlisted',
      note: 'We found no mention of yard sign or lawn sign requests or deliveries.',
    },
    web_forms: {
      support: 'yes',
      note: 'Public forms create or update contact records. Forms in the free edition carry HubSpot branding.',
      source: 'https://knowledge.hubspot.com/forms/create-and-edit-forms',
    },
    petitions: {
      support: 'integration',
      note: 'We found no petition tool in HubSpot. The third-party New/Mode app offers online petitions and sends contacts to HubSpot.',
      plan: 'Third-party New/Mode V2 Impact app and a New/Mode subscription',
      source: 'https://ecosystem.hubspot.com/marketplace/listing/newmode-37746',
    },
    website_builder: {
      support: 'yes',
      note: 'Hosted website and landing pages with a drag-and-drop editor. The free edition allows 30 of each with HubSpot branding.',
      plan: 'All plans; Content Hub Starter and above removes HubSpot branding',
      source: 'https://knowledge.hubspot.com/website-and-landing-pages/create-and-customize-pages',
    },
    social_media: {
      support: 'yes',
      note: 'Staff can publish and schedule posts and monitor mentions for networks such as Facebook, Instagram, LinkedIn, X and YouTube.',
      plan: 'Marketing Hub Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/social/create-and-publish-social-posts',
    },
    roles: {
      support: 'yes',
      note: 'Admins set what each user can view, create, edit or delete.',
      source: 'https://knowledge.hubspot.com/user-management/hubspot-user-permissions-guide',
    },
    two_factor: {
      support: 'yes',
      note: 'Required for password sign-in in paid accounts. In free accounts it is optional and can be made required.',
      source: 'https://knowledge.hubspot.com/account-security/set-up-two-factor-authentication-for-your-hubspot-login',
    },
    sso: {
      support: 'yes',
      note: 'SAML single sign-on can be set up and made mandatory for users.',
      plan: 'Professional or Enterprise edition of any Hub',
      source: 'https://knowledge.hubspot.com/account-security/set-up-single-sign-on-sso',
    },
    audit_log: {
      support: 'yes',
      note: 'Logs user actions. Starter covers logins, security and content activity. Changes to contacts and other records are listed for Professional and Enterprise.',
      plan: 'Starter, Professional or Enterprise; the free edition is not listed',
      source: 'https://knowledge.hubspot.com/account-management/view-and-export-account-activity-history',
    },
    staff_mobile_app: {
      support: 'yes',
      note: 'The HubSpot mobile app runs on iOS and Android and lets staff view and edit records.',
      source: 'https://knowledge.hubspot.com/account-mangagement/how-to-install-the-hubspot-mobile-application',
    },
    api: {
      support: 'yes',
      note: 'HubSpot publishes API reference documentation for developers.',
      source: 'https://developers.hubspot.com/docs/api-reference/latest/overview',
    },
    zapier: {
      support: 'yes',
      note: 'A Zapier app is in the HubSpot Marketplace and needs a Zapier account.',
      source: 'https://knowledge.hubspot.com/integrations/how-to-use-zapier-and-hubspot',
    },
    app_marketplace: {
      support: 'yes',
      note: 'The HubSpot Marketplace lists third-party apps, agents and templates. Its page showed more than 2,800 results when checked.',
      source: 'https://knowledge.hubspot.com/marketplace/install-apps-in-the-hubspot-marketplace',
    },
    data_location: {
      support: 'yes',
      note: 'Data centers are in the US, Canada (Montreal), Germany and Australia. Paid accounts can migrate; free accounts are assigned the US.',
      plan: 'Starter, Professional or Enterprise to change location',
      source:
        'https://knowledge.hubspot.com/account-security/hubspot-cloud-infrastructure-and-data-hosting-frequently-asked-questions',
    },
    phone_support: {
      support: 'yes',
      note: 'Phone support is included with Professional and Enterprise and is offered in English only. Starter has chat and email support.',
      plan: 'Professional or Enterprise',
      source: 'https://knowledge.hubspot.com/help-and-resources/get-help-with-hubspot',
    },
  },
};
