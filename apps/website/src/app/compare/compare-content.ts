interface Comparison {
  readonly question: string;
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
    question: 'Can it keep track of families?',
    name: 'Spreadsheets',
    alternative: 'You can add any column you like. If your list is small, a row for each family may be all you need.',
    crm: 'Yes. Everyone at an address is in one household, and each person has their own email preferences and history. Free holds up to 10,000 people, and paid plans have no limit.',
    path: '/docs/households',
    link: 'How households work',
  },
  {
    question: 'Do I pay for people who unsubscribed?',
    name: 'Mailchimp',
    source: 'https://mailchimp.com/help/about-your-contacts/',
    alternative:
      'Yes. Subscribed, unsubscribed and non-subscribed contacts all count towards your monthly limit. Archived and cleaned contacts don’t. Older plans may work differently.',
    crm: 'No. You pay for people who are subscribed to your newsletters, each counted once. People who unsubscribed, contacts who never subscribed, suppressed addresses and people marked “Do not contact” don’t count.',
    path: '/pricing',
    link: 'Calculate your price',
  },
  {
    question: 'What happens to my bill when my list grows?',
    name: 'HubSpot',
    source: 'https://knowledge.hubspot.com/account/understand-marketing-contacts-billing',
    alternative:
      'On Marketing Hub plans with marketing contacts, you choose which people to market to. The others don’t count towards your tier.',
    crm: 'We count the subscribers in your whole workspace. If a paid plan moves up a bracket, you may be charged right away for the rest of the billing period. If it moves down, the lower price starts when you renew.',
    path: '/docs/settings',
    link: 'Billing and changes',
  },
  {
    question: 'How do I split up the doors?',
    name: 'NationBuilder',
    source: 'https://support.nationbuilder.com/en/articles/2306507-how-to-use-map-view-and-turf-cut',
    alternative:
      'You draw an area on the map and save the people inside it to a list. You can also start from a cluster on the map.',
    crm: 'Choose a list and how many doors you want in each area. With the Campaign add-on, pplCRM divides up the mapped households, following electoral boundaries where we have them. Volunteers can use their phone offline or take a printed sheet.',
    path: '/canvassing',
    link: 'See canvassing',
  },
  {
    question: 'How do I follow up with a new family?',
    name: 'Planning Center People',
    source: 'https://www.planningcenter.com/people',
    alternative:
      'Members can update their own profiles and find each other in the directory. Staff can set up a workflow for visitors who want to join a ministry.',
    crm: 'On Free, you can keep a family directory and assign someone to call. Grassroots adds volunteer shifts and giving. The Campaign add-on adds home visits and flyer drop-offs.',
    path: '/for/churches',
    link: 'See pplCRM for churches',
  },
];

/** The tools we have a moving guide for. */
export const MOVING_FROM = [
  { name: 'Breeze', path: '/switch/breeze' },
  { name: 'Planning Center', path: '/switch/planning-center' },
  { name: 'NationBuilder', path: '/switch/nationbuilder' },
  { name: 'Mailchimp', path: '/switch/mailchimp' },
] as const;
