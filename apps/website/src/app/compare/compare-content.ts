interface Comparison {
  readonly job: string;
  readonly name: string;
  readonly source?: string;
  readonly alternative: string;
  readonly crm: string;
  readonly path: string;
  readonly link: string;
}

/** Recheck each vendor link and update the date whenever the comparison changes. */
export const VERIFIED_ON = '17 December 2026';

export const COMPARISONS: readonly Comparison[] = [
  {
    job: 'Tracking households',
    name: 'Spreadsheets',
    alternative:
      'A spreadsheet lets you choose your own columns and formulas. For a small directory, a row per family may be enough.',
    crm: 'Households link individual records to an address. Two adults can share an address and still have separate email preferences and histories. Contacts and households are unlimited on Free.',
    path: '/docs/households',
    link: 'How households work',
  },
  {
    job: 'Email contact limits',
    name: 'Mailchimp',
    source: 'https://mailchimp.com/help/about-your-contacts/',
    alternative:
      'Mailchimp counts subscribed, unsubscribed and non-subscribed contacts towards monthly marketing contact limits. Archived and cleaned contacts are excluded. Legacy plans may differ.',
    crm: 'We count contacts with a primary email address, excluding suppressed addresses, people who unsubscribed from all your emails and anyone marked “Do not contact”. Even people who haven’t opted in can count.',
    path: '/pricing',
    link: 'Calculate your plan',
  },
  {
    job: 'Managing billing as your list grows',
    name: 'HubSpot',
    source: 'https://knowledge.hubspot.com/account/understand-marketing-contacts-billing',
    alternative:
      'On Marketing Hub subscriptions with marketing contacts, you choose which records to designate for marketing. Non-marketing contacts don’t count towards that tier.',
    crm: 'pplCRM counts eligible email records across the workspace. On paid plans, moving up a subscriber bracket can trigger an immediate prorated charge. A decrease takes effect at renewal.',
    path: '/docs/settings',
    link: 'Billing and changes',
  },
  {
    job: 'Planning a canvass',
    name: 'NationBuilder',
    source: 'https://support.nationbuilder.com/en/articles/2306507-how-to-use-map-view-and-turf-cut',
    alternative:
      'Draw a turf in map view and save the people inside it to a list. You can also use a cluster on the map to create a list quickly.',
    crm: 'Choose a list and a target number of doors. On Movement, pplCRM groups mapped households into turfs using available electoral boundaries. Volunteers can work offline on a phone or take a printed walk sheet.',
    path: '/canvassing',
    link: 'See how turfs are created',
  },
  {
    job: 'Church directories and follow-up',
    name: 'Planning Center People',
    source: 'https://www.planningcenter.com/people',
    alternative:
      'Members can update their profiles and find one another in the church directory. Staff can create workflows for visitors who want to join a ministry.',
    crm: 'Staff can maintain a household directory and assign follow-up tasks on Free. Grassroots adds volunteer shifts and giving. Movement adds home visits and flyer drop-offs.',
    path: '/for/churches',
    link: 'Explore church management',
  },
];
