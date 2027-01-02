import type { OrgMode } from '@common';

export type UseCaseSlug =
  'federal-campaign' | 'provincial-campaign' | 'municipal-campaign' | 'constituency-office' | 'advocacy' | 'nonprofit';

export interface RelatedLink {
  readonly label: string;
  readonly path: string;
}

/** One chronological phase of the work, with the pages that carry it. */
export interface UseCaseStage {
  readonly n: string;
  readonly title: string;
  readonly body: string;
  readonly link: RelatedLink;
}

export interface UseCaseLimit {
  readonly title: string;
  readonly body: string;
}

export interface UseCase {
  readonly slug: UseCaseSlug;
  /** Hub card title and the short name cross-links use. */
  readonly name: string;
  /** Eyebrow on the detail page. */
  readonly kicker: string;
  /** One-liner on the hub card. */
  readonly hubLine: string;
  readonly h1: string;
  readonly heroSub: string;
  readonly stages: readonly UseCaseStage[];
  /** Always present. A use-case page with no stated limits is advertising, not advice. */
  readonly limits: readonly UseCaseLimit[];
  readonly mode?: OrgMode;
}

const CANVASSING_LINK: RelatedLink = { label: 'Canvassing and turfs', path: '/canvassing' };
const DELIVERIES_LINK: RelatedLink = { label: 'Delivery outings', path: '/deliveries' };
const DISTRICTS_LINK: RelatedLink = { label: 'Ridings, wards and districts', path: '/districts' };
const PRICING_LINK: RelatedLink = { label: 'Pricing and fees', path: '/pricing' };
const IMPORT_LINK: RelatedLink = { label: 'Importing contacts', path: '/docs/import' };
const RECEIPTS_LINK: RelatedLink = { label: 'Donation receipts', path: '/docs/donation-receipts' };
const PROFILE_LINK: RelatedLink = { label: 'Person profiles', path: '/docs/person-profile' };
const INBOX_LINK: RelatedLink = { label: 'Shared inbox', path: '/docs/inbox' };
const TASKS_LINK: RelatedLink = { label: 'Tasks', path: '/docs/tasks' };
const ACTIVITY_LINK: RelatedLink = { label: 'Logging interactions', path: '/docs/activity-log' };
const FORMS_LINK: RelatedLink = { label: 'Web forms', path: '/docs/forms' };
const EVENTS_LINK: RelatedLink = { label: 'Events and volunteer shifts', path: '/docs/events-shifts' };
const NEWSLETTER_LINK: RelatedLink = { label: 'Newsletters', path: '/docs/newsletters' };

export const USE_CASES: readonly UseCase[] = [
  {
    slug: 'federal-campaign',
    mode: 'campaign',
    name: 'Federal campaigns',
    kicker: 'Federal elections',
    hubLine: 'Canvass with a federal riding map and coordinate yard sign deliveries.',
    h1: 'Plan a federal riding campaign',
    heroSub:
      'Set up a campaign workspace with your riding boundaries and voter list. Keep constituency records in a separate workspace.',
    stages: [
      {
        n: '1',
        title: 'Select your riding',
        body: 'Set the campaign’s jurisdiction to Canadian federal. Add the Elections Canada riding map. For turfs within polling divisions, supply those boundaries separately.',
        link: DISTRICTS_LINK,
      },
      {
        n: '2',
        title: 'Import voter records',
        body: 'Upload a CSV you’re authorized to use. Map the riding and polling division columns, then check how many households have coordinates.',
        link: IMPORT_LINK,
      },
      {
        n: '3',
        title: 'Assign walking routes',
        body: 'Choose a target number of doors per turf. Use the polling division map if available or the riding boundary otherwise. Volunteers can use their phones or printed walk sheets.',
        link: CANVASSING_LINK,
      },
      {
        n: '4',
        title: 'Deliver signs',
        body: 'When a voter requests a yard sign during a canvass, add it to the delivery queue. Assign a group of stops to a driver and monitor outstanding requests.',
        link: DELIVERIES_LINK,
      },
      {
        n: '5',
        title: 'Contact supporters',
        body: 'Send newsletters to subscribers from a verified domain. For contributions, Grassroots and Movement support Stripe and numbered federal receipts for eligible gifts.',
        link: RECEIPTS_LINK,
      },
    ],
    limits: [
      {
        title: 'Voter data',
        body: 'The included map supplies boundaries only. You provide the voter list.',
      },
      {
        title: 'Field access',
        body: 'Canvassing and deliveries need the Campaign add-on, which works with Grassroots or Movement. It includes boundary maps and 10,000 address lookups a month.',
      },
      {
        title: 'Financial reporting',
        body: 'Your team prepares and files its Elections Canada return separately.',
      },
    ],
  },
  {
    slug: 'provincial-campaign',
    mode: 'campaign',
    name: 'Provincial campaigns',
    kicker: 'Provincial elections',
    hubLine: 'Check map coverage and plan volunteer assignments by provincial district.',
    h1: 'Organize a provincial canvass',
    heroSub:
      'pplCRM has provincial riding maps for Ontario and Alberta. In other provinces you can supply district names or add your own boundaries.',
    stages: [
      {
        n: '1',
        title: 'Set the province',
        body: 'Choosing Alberta sets the label to constituency. In Quebec it’s circonscription. Override the wording if your team uses a different term.',
        link: DISTRICTS_LINK,
      },
      {
        n: '2',
        title: 'Add district information',
        body: 'Import a district column to filter voter records by district. For map boundaries, select an included map, upload GeoJSON or draw the areas.',
        link: IMPORT_LINK,
      },
      {
        n: '3',
        title: 'Compare coverage by area',
        body: 'Assign turfs to volunteers, then open the field report to compare how many doors each team has visited and where work remains.',
        link: CANVASSING_LINK,
      },
      {
        n: '4',
        title: 'Review contributions',
        body: 'Select the applicable receipt settings. pplCRM supports provincial receipts for eligible contributions in Alberta, British Columbia and Ontario, with exceptions below.',
        link: RECEIPTS_LINK,
      },
    ],
    limits: [
      {
        title: 'Ontario candidates',
        body: 'pplCRM doesn’t issue Ontario candidate receipts. It lists Elections Ontario as the issuer.',
      },
      {
        title: 'Quebec contributions',
        body: 'You can record a contribution in pplCRM. The receipt settings list Élections Québec as the issuer.',
      },
      {
        title: 'Plan requirements',
        body: 'Donations start on Grassroots. Field reports and canvassing need the Campaign add-on. Boundary maps need Movement or the add-on. Only mapped households can be placed in turfs.',
      },
    ],
  },
  {
    slug: 'municipal-campaign',
    mode: 'campaign',
    name: 'Municipal campaigns',
    kicker: 'Municipal elections',
    hubLine: 'Use ward data to plan a council canvass and track sign requests.',
    h1: 'Canvass within your ward',
    heroSub:
      'No municipal ward maps are included. If you have only a spreadsheet, start with its ward column and add a map when you need walking routes.',
    stages: [
      {
        n: '1',
        title: 'Check the ward names',
        body: 'Set the municipality and seat. Import the ward column to filter your list and count households by ward.',
        link: IMPORT_LINK,
      },
      {
        n: '2',
        title: 'Add boundaries',
        body: 'Upload a GeoJSON file or draw wards over geocoded addresses. Review homes outside the lines before assigning volunteers.',
        link: DISTRICTS_LINK,
      },
      {
        n: '3',
        title: 'Plan the walk',
        body: 'Divide the ward into turfs. Print numbered walk sheets or send volunteers a link to their assigned streets.',
        link: CANVASSING_LINK,
      },
      {
        n: '4',
        title: 'Track sign requests',
        body: 'Canvassers carrying signs can mark a delivery at the door. Group the remaining requests into delivery outings.',
        link: DELIVERIES_LINK,
      },
    ],
    limits: [
      {
        title: 'Map accuracy',
        body: 'Use hand-drawn lines for planning. Check an official source to confirm a boundary.',
      },
      {
        title: 'Field access',
        body: 'The Campaign add-on includes boundary maps, canvassing, deliveries and 10,000 address lookups a month. Add it for the election and remove it afterwards.',
      },
      {
        title: 'Municipal receipts',
        body: 'pplCRM doesn’t issue municipal tax receipts. Your team handles any required paperwork.',
      },
    ],
  },
  {
    slug: 'constituency-office',
    mode: 'office',
    name: 'Constituency offices',
    kicker: 'Constituent service',
    hubLine: 'Handle a clinic request when the original caseworker is away.',
    h1: 'Follow up after a constituency clinic',
    heroSub:
      'A resident calls about an application they discussed at last week’s clinic. Here’s how a colleague can pick up the case.',
    stages: [
      {
        n: '1',
        title: 'Check the resident’s record',
        body: 'Confirm the caller’s identity using your office procedures. Review the resident’s event registration and any logged calls.',
        link: PROFILE_LINK,
      },
      {
        n: '2',
        title: 'Review the last reply',
        body: 'Open the email conversation to see what the office requested. Assign the conversation to the staff member covering the file.',
        link: INBOX_LINK,
      },
      {
        n: '3',
        title: 'Set a deadline',
        body: 'Create a task to check for the missing document on Friday. Assign it to the caseworker and mark it as waiting.',
        link: TASKS_LINK,
      },
      {
        n: '4',
        title: 'Record the outcome',
        body: 'Log the follow-up call and mark the task done. If the resident still needs help, set the next due date.',
        link: ACTIVITY_LINK,
      },
    ],
    limits: [
      {
        title: 'Confidentiality',
        body: 'Review staff roles and limit shared notes to the information the office needs.',
      },
      {
        title: 'Separate workspaces',
        body: 'Use a separate workspace for election work. Campaigns within one workspace share contacts and households.',
      },
      {
        title: 'Mailbox access',
        body: 'Tasks are available on Free. Connecting the office’s Gmail or Outlook mailbox requires Movement.',
      },
      {
        title: 'Ridings and wards',
        body: 'Open a household and Movement looks up its address and shows its riding, for up to 500 new addresses a month. To filter everyone by riding, import the riding column. Add a ward map if we don’t include yours.',
      },
    ],
  },
  {
    slug: 'advocacy',
    name: 'Advocacy groups',
    kicker: 'Community advocacy',
    hubLine: 'Collect petition signatures and invite subscribers to a public meeting.',
    h1: 'Organize a neighbourhood petition',
    heroSub:
      'Suppose your group wants a safer crossing outside a school. Collect responses online and at the door, then invite interested residents to a meeting.',
    stages: [
      {
        n: '1',
        title: 'Publish the petition',
        body: 'Use a form to collect signatures and ask separately whether residents want email updates.',
        link: FORMS_LINK,
      },
      {
        n: '2',
        title: 'Recruit volunteers',
        body: 'Share a signup link for a Saturday outreach shift. Check who’s available before assigning streets.',
        link: EVENTS_LINK,
      },
      {
        n: '3',
        title: 'Visit nearby households',
        body: 'Use a short survey to record responses. Volunteers working offline can sync their results when they reconnect.',
        link: CANVASSING_LINK,
      },
      {
        n: '4',
        title: 'Invite residents to a meeting',
        body: 'Send subscribers a newsletter from your verified domain with a link to the registration page. Review attendance afterwards.',
        link: NEWSLETTER_LINK,
      },
    ],
    limits: [
      {
        title: 'Email permission',
        body: 'A signature alone doesn’t grant newsletter permission. Check consent before you send.',
      },
      {
        title: 'Contact lists',
        body: 'You supply or collect your own contacts. Boundary maps contain no resident lists.',
      },
      {
        title: 'Plan requirements',
        body: 'Forms and volunteer shifts start on Grassroots. Door-to-door assignments need the Campaign add-on.',
      },
    ],
  },
  {
    slug: 'nonprofit',
    mode: 'nonprofit',
    name: 'Non-profits',
    kicker: 'Community fundraising',
    hubLine: 'Collect donations and coordinate volunteers for a food hamper drive.',
    h1: 'Run a food hamper drive',
    heroSub:
      'A food bank can use the same workspace to raise funds and schedule volunteers for packing day. Volunteers can also distribute flyers to let neighbours know where to donate.',
    stages: [
      {
        n: '1',
        title: 'Collect gifts',
        body: 'Connect Stripe and publish a fundraising page for one-time and monthly gifts. Stripe processing fees and a platform fee apply.',
        link: PRICING_LINK,
      },
      {
        n: '2',
        title: 'Schedule the packing team',
        body: 'Set a time and location for each shift and share signup links. Track volunteer hours on each person’s record.',
        link: EVENTS_LINK,
      },
      {
        n: '3',
        title: 'Distribute flyers',
        body: 'Choose the households you want to reach and create a flyer drop for each volunteer. Check which stops they couldn’t complete.',
        link: DELIVERIES_LINK,
      },
      {
        n: '4',
        title: 'Prepare year-end receipts',
        body: 'Check each donor’s giving history. Registered Canadian charities can configure official receipts for eligible gifts and cancel and replace receipts that need correction.',
        link: RECEIPTS_LINK,
      },
    ],
    limits: [
      {
        title: 'Plan requirements',
        body: 'Donations and volunteer shifts start on Grassroots. Delivery outings need the Campaign add-on.',
      },
      {
        title: 'Demo restrictions',
        body: 'Use the sample ledger to explore donations. Connect Stripe only after leaving demo mode and selecting a paid plan.',
      },
      {
        title: 'Tax receipts',
        body: 'A payment confirmation or giving summary isn’t an official tax receipt. US tax receipts aren’t supported.',
      },
    ],
  },
];
export function useCaseBySlug(slug: string): UseCase {
  const useCase = USE_CASES.find((u) => u.slug === slug) ?? USE_CASES.at(0);
  if (!useCase) throw new Error('USE_CASES is empty');
  return useCase;
}
