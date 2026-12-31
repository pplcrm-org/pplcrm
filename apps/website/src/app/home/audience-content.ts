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

export interface AudienceCopy {
  readonly hero: Hero;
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
      h1: 'Pick up where the last call left off',
      sub: 'When a resident calls back, anyone in the office can open their record and see the emails, the task and who’s following up, without searching a colleague’s mailbox.',
      url: 'app.pplcrm.com/inbox',
      img: 'assets/site-shots/01-shot.webp',
      alt: 'Sample inbox showing an assigned email, when the first response is due and the sender’s contact details.',
    },
    jsonLdDescription:
      'Constituency case management software for tracking requests, correspondence, staff assignments and follow-up deadlines.',
  },
  campaign: {
    hero: {
      h1: 'Plan your canvass, door by door',
      sub: 'Cut your voter list into turfs and send volunteers out with a phone or a walk sheet. Each answer goes on the voter’s record, which your sign requests, donations and newsletters use too.',
      url: 'app.pplcrm.com/canvassing',
      img: 'assets/site-shots/02-shot.webp',
      alt: 'Sample canvassing field report with doors knocked, conversations, coverage by ward and what voters said.',
    },
    jsonLdDescription:
      'Campaign CRM and canvassing software with electoral maps, voter records, offline walk lists, yard sign deliveries and field reports.',
  },
  nonprofit: {
    hero: {
      h1: 'Know who gave and who showed up',
      sub: 'A supporter’s gifts, shifts, event registrations and newsletters are on one record, so you can thank them for all of it. Take monthly gifts online and prepare year-end receipts.',
      url: 'app.pplcrm.com/people/eleanor-vance',
      img: 'assets/site-shots/03-shot.webp',
      alt: 'Sample donor profile showing two monthly gifts, the payment method and receipt numbers.',
    },
    jsonLdDescription:
      'Donor management software for non-profits with recurring donations, receipts, event registration and volunteer shifts.',
  },
  church: {
    hero: {
      h1: 'Keep up with every family in your church',
      sub: 'Each family has one household record with everyone at that address, their giving and the shifts they’ve taken. Use it to follow up with a visitor or prepare year-end receipts.',
      url: 'app.pplcrm.com/households',
      img: 'assets/site-shots/04-shot.webp',
      alt: 'Sample directory showing household members, shared addresses and the date of last contact.',
    },
    jsonLdDescription:
      'Church management software for family directories, giving, visitor follow-up, volunteer scheduling and visitation.',
  },
};
