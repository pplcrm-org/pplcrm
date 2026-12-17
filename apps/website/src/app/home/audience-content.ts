import type { OrgMode } from '@common';

/** Only copy specific to the four /for/ pages belongs here. The root has no organization mode. */
export type Audience = OrgMode;

export interface Hero {
  readonly h1: string;
  readonly sub: string;
  /** The URL shown in the browser-frame chrome. */
  readonly url: string;
  /** Product screenshot. Required: there is no mock fallback, so a missing shot is a build error. */
  readonly img: string;
  readonly alt: string;
  /**
   * Set when `img` is a borrowed shot standing in for one that has not been taken yet, so the
   * build can name it instead of the placeholder passing silently. The asset guard only checks
   * that a file exists — it cannot tell a real hero from a reused one.
   */
  readonly imgIsPlaceholder?: true;
}

export interface Step {
  readonly n: string;
  readonly title: string;
  readonly body: string;
}

export interface Feature {
  readonly icon: string;
  readonly title: string;
  readonly body: string;
}

export interface Door {
  readonly addr: string;
  readonly who: string;
  readonly chip: string;
  readonly chipClass: string;
}

/** Illustrative field view shared with the canvassing page. */
export interface FieldPreview {
  readonly context: string;
  readonly place: string;
  readonly meta: string;
  /** Tailwind width class for the progress bar (kept as a literal so Tailwind can see it). */
  readonly progressClass: string;
  readonly progressNote: string;
  readonly conversations: string;
  readonly doors: readonly Door[];
}

export interface Closing {
  readonly h2: string;
  readonly body: string;
}

export interface AudienceCopy {
  readonly hero: Hero;
  readonly workflow: string;
  readonly steps: readonly Step[];
  readonly features: readonly (Feature & { readonly href: string })[];
  readonly closing: Closing;
  readonly jsonLdDescription: string;
}

const CHIP_SUPPORTIVE = 'bg-success/20 text-success-content';
const CHIP_FOLLOW_UP = 'bg-info/15 text-[#0e4e6e]';
const CHIP_NOT_HOME = 'bg-warning/40 text-warning-content';
const CHIP_REMAINING = 'bg-base-300/60 text-base-content/60';

/**
 * The five household names recur across the site's mock data — keep them identical everywhere.
 * Exported because the /districts page shows the same five households in a grid mock; two
 * copies of the cast would let the phone mock and the grid mock drift apart.
 */
export const ADDRESSES = ['214 Alder St', '218 Alder St', '222 Alder St', '226 Alder St', '230 Alder St'] as const;
export const RESIDENTS = [
  'Elena & Marco Ramos',
  'Wei & Lily Chen',
  'Denise Cole',
  'Priya Natarajan',
  'Marcus Lee',
] as const;

/**
 * Door rows differ only by the first two chips — the outcome vocabulary of each vertical.
 * Exported because the /canvassing page's phone mock shows the same five doors; a second
 * hand-built list would let the two mocks drift apart.
 */
export function doorsWith(first: string, second: string): readonly Door[] {
  return [
    { addr: ADDRESSES[0], who: RESIDENTS[0], chip: first, chipClass: CHIP_SUPPORTIVE },
    { addr: ADDRESSES[1], who: RESIDENTS[1], chip: second, chipClass: CHIP_FOLLOW_UP },
    { addr: ADDRESSES[2], who: RESIDENTS[2], chip: 'Not home', chipClass: CHIP_NOT_HOME },
    { addr: ADDRESSES[3], who: RESIDENTS[3], chip: 'Remaining', chipClass: CHIP_REMAINING },
    { addr: ADDRESSES[4], who: RESIDENTS[4], chip: 'Remaining', chipClass: CHIP_REMAINING },
  ];
}

export const AUDIENCE_CONTENT: Record<Audience, AudienceCopy> = {
  office: {
    hero: {
      h1: 'Keep track of every constituent case',
      sub: 'Use pplCRM to assign requests, check correspondence and see which residents are waiting for a reply from your office.',
      url: 'app.pplcrm.com/inbox',
      img: 'assets/site-shots/01-shot.webp',
      alt: 'Sample inbox showing an assigned email, an overdue first response and the sender’s contact details.',
    },
    features: [
      {
        icon: 'inbox',
        title: 'Shared inbox',
        body: 'On Grassroots and above, connect Gmail or Microsoft Outlook. Assign each conversation to a caseworker and see when the first reply is due.',
        href: '/features/casework',
      },
      {
        icon: 'clipboard-document-list',
        title: 'Casework and deadlines',
        body: 'Track each request as a task with an owner and a due date. Review outstanding cases together on the task board.',
        href: '/docs/tasks',
      },
      {
        icon: 'phone',
        title: 'Staff handovers',
        body: 'When a colleague covers the front desk, they can check previous emails and logged calls on the resident’s record.',
        href: '/docs/person-profile',
      },
      {
        icon: 'calendar',
        title: 'Clinics and town halls',
        body: 'Publish a registration page for a tax clinic. Staff can check who registered and record who attended.',
        href: '/features/events',
      },
      {
        icon: 'map',
        title: 'Constituency boundaries',
        body: 'Check which riding covers an address using a boundary map and a geocoded household. Address lookups require Movement.',
        href: '/districts',
      },
      {
        icon: 'lock-closed',
        title: 'Access to constituent records',
        body: 'Review staff roles before recording sensitive details. Use a separate workspace for election work because campaigns in one workspace share contacts.',
        href: '/docs/users-roles',
      },
    ],
    workflow: 'Following up on a delayed application',
    steps: [
      {
        n: '1',
        title: 'A resident calls about a delay',
        body: 'Find their record, log the call and assign a task to check the status of their application.',
      },
      {
        n: '2',
        title: 'The department asks for a document',
        body: 'Record what’s missing and set a reminder to call the resident on Friday.',
      },
      {
        n: '3',
        title: 'A colleague takes over',
        body: 'They can review the last update, make the call and record the outcome before closing the task.',
      },
    ],
    closing: {
      h2: 'Try the sample inbox',
      body: 'Assign a message and check its deadline before connecting your office mailbox.',
    },
    jsonLdDescription:
      'Constituency case management software for tracking requests, correspondence, staff assignments and follow-up deadlines.',
  },
  campaign: {
    hero: {
      h1: 'Run your campaign from one place',
      sub: 'Plan canvassing routes from your voter list, assign volunteers and track results by electoral district. Manage donations and yard sign requests in the same campaign workspace.',
      url: 'app.pplcrm.com/canvassing',
      img: 'assets/site-shots/02-shot.webp',
      alt: 'Sample canvassing dashboard with an Ottawa map, turf assignments and counts of doors knocked and conversations.',
    },
    features: [
      {
        icon: 'map',
        title: 'Turf creation',
        body: 'On Movement, create walking routes that follow the electoral boundaries on your map. Review addresses that couldn’t be placed before sending teams out.',
        href: '/canvassing',
      },
      {
        icon: 'users',
        title: 'Voter records',
        body: 'Import your own voter list by CSV. Group people at one address and record support separately for each voter.',
        href: '/docs/import',
      },
      {
        icon: 'map-pin',
        title: 'Electoral maps',
        body: 'Choose an included map, such as Canadian federal ridings or US congressional districts. For municipal wards, upload or draw the boundaries.',
        href: '/districts',
      },
      {
        icon: 'user-group',
        title: 'Canvassing volunteers',
        body: 'Give volunteers personal links to their assignments. The mobile app queues results offline for syncing when they reconnect. You can also print walk sheets.',
        href: '/docs/volunteer-access',
      },
      {
        icon: 'route',
        title: 'Yard signs',
        body: 'Record sign requests at the door to add them to the delivery list. Assign delivery outings to drivers and check which signs are still outstanding.',
        href: '/deliveries',
      },
      {
        icon: 'currency-dollar',
        title: 'Campaign contributions',
        body: 'On Grassroots and above, record contributions and connect Stripe for online donations. Check which receipts pplCRM supports for your jurisdiction.',
        href: '/docs/donation-receipts',
      },
    ],
    workflow: 'A Saturday canvass',
    steps: [
      {
        n: '1',
        title: 'Plan Saturday’s canvass',
        body: 'Choose a list and set the target number of doors per turf. Check the estimated walking time before assigning volunteers.',
      },
      {
        n: '2',
        title: 'Record each visit',
        body: 'Canvassers can select “Not home” or record a conversation with an individual voter.',
      },
      {
        n: '3',
        title: 'Review the field report',
        body: 'Compare coverage by area and see where to send the next shift.',
      },
    ],
    closing: {
      h2: 'Try canvassing with sample voters',
      body: 'Explore the field report in the demo. Canvassing, deliveries and the volunteer app require Movement for live work.',
    },
    jsonLdDescription:
      'Campaign CRM and canvassing software with electoral maps, voter records, offline walk lists, yard sign deliveries and field reports.',
  },
  nonprofit: {
    hero: {
      h1: 'Spend less time managing spreadsheets',
      sub: 'See donations and volunteer hours on each supporter’s record. Use pplCRM to run your next fundraiser, from the first invitation to year-end receipts.',
      url: 'app.pplcrm.com/people/eleanor-vance',
      img: 'assets/site-shots/03-shot.webp',
      alt: 'Sample donor profile showing two monthly gifts, the payment method and receipt status.',
    },
    features: [
      {
        icon: 'users',
        title: 'Donor records',
        body: 'Find a donor’s previous gifts and check which events they attended before you call to thank them.',
        href: '/docs/person-profile',
      },
      {
        icon: 'currency-dollar',
        title: 'Fundraising and monthly gifts',
        body: 'Connect Stripe to collect one-time and recurring donations online. You can also record gifts received by cheque.',
        href: '/features/fundraising',
      },
      {
        icon: 'document-check',
        title: 'Donation receipts',
        body: 'Prepare year-end giving summaries. Registered Canadian charities can configure official receipts for eligible donations.',
        href: '/docs/donation-receipts',
      },
      {
        icon: 'calendar',
        title: 'Events and volunteers',
        body: 'Publish an event page for guests and separate shifts for volunteers. See who signed up and track hours worked.',
        href: '/features/events',
      },
      {
        icon: 'megaphone',
        title: 'Donor communications',
        body: 'Send a newsletter to subscribers or set up a thank-you email that goes out after a gift.',
        href: '/features/email',
      },
      {
        icon: 'route',
        title: 'Neighbourhood outreach',
        body: 'On Movement, plan flyer drops for a neighbourhood food drive. Volunteers can report missed stops from their phones.',
        href: '/deliveries',
      },
    ],
    workflow: 'Running a food drive',
    steps: [
      {
        n: '1',
        title: 'Launch a food drive',
        body: 'Share a fundraising page where supporters can give once or set up monthly donations.',
      },
      { n: '2', title: 'Fill packing shifts', body: 'Post separate signup links for the morning and afternoon crews.' },
      {
        n: '3',
        title: 'Report back',
        body: 'Check the donation ledger and volunteer hours, then share the results with newsletter subscribers.',
      },
    ],
    closing: {
      h2: 'Explore a sample donor record',
      body: 'Try the demo before importing your list. Fundraising and volunteer management with your own data start on Grassroots.',
    },
    jsonLdDescription:
      'Donor management software for non-profits with recurring donations, receipts, event registration and volunteer shifts.',
  },
  church: {
    hero: {
      h1: 'More time for your congregation',
      sub: 'Keep your member directory up to date, follow up with visitors and coordinate ministry teams. Track giving and prepare year-end receipts in pplCRM.',
      url: 'app.pplcrm.com/households',
      img: 'assets/site-shots/04-shot.webp',
      alt: 'Sample directory showing household members, shared addresses and the date of last contact.',
    },
    features: [
      {
        icon: 'house-modern',
        title: 'Members and families',
        body: 'Group family members who live together at one address. Each person keeps their own contact details and history.',
        href: '/features/contacts',
      },
      {
        icon: 'currency-dollar',
        title: 'Giving and tax receipts',
        body: 'Record gifts and accept monthly donations through Stripe. Registered Canadian charities can issue official receipts for eligible gifts.',
        href: '/docs/donation-receipts',
      },
      {
        icon: 'user-group',
        title: 'Ministry teams',
        body: 'Keep a roster for each ministry, from the welcome team to the choir. Look up who serves on a team when you need a substitute.',
        href: '/docs/teams',
      },
      {
        icon: 'calendar',
        title: 'Events and volunteers',
        body: 'Invite families to register for a retreat. Share shift signups with volunteers helping with meals or setup.',
        href: '/features/events',
      },
      {
        icon: 'map-pin',
        title: 'Visitation and drop-offs',
        body: 'On Movement, enable Visitation for home visits or Drop-offs to deliver flyers about your next community event.',
        href: '/docs/settings',
      },
      {
        icon: 'lock-closed',
        title: 'Confidential information',
        body: 'Review who has access to your directory. Keep private pastoral conversations out of shared household notes.',
        href: '/docs/users-roles',
      },
    ],
    workflow: 'Following up with a first-time visitor',
    steps: [
      {
        n: '1',
        title: 'Welcome a visitor',
        body: 'If someone asks to hear more about a ministry, add their preferred contact details.',
      },
      { n: '2', title: 'Arrange a call', body: 'Assign a follow-up task to a staff member with a date for the call.' },
      {
        n: '3',
        title: 'Record the next step',
        body: 'If the visitor wants to attend the next gathering, send them the registration link.',
      },
    ],
    closing: {
      h2: 'Explore a sample church directory',
      body: 'Look up a household or review a volunteer’s shifts. Giving and volunteer management start on Grassroots.',
    },
    jsonLdDescription:
      'Church management software for family directories, giving, visitor follow-up, volunteer scheduling and visitation.',
  },
};
