import { ADDRESSES, RESIDENTS, type Feature, type FieldPreview, doorsWith } from '../home/audience-content';
import type { Limit } from '../districts/districts-content';

/**
 * Copy and mock data for the /canvassing page — turf cutting, walk sheets and the companion.
 *
 * Everything here is a factual claim about what the product does, so it is governed by the
 * `pplcrm-website-claims` registry. The sources of truth:
 *
 *  - turfs never crossing a boundary, the finest-subdivision → seat-map → unbounded fallback,
 *    the snake walk order and the doors-per-turf presets → the cutting engine
 *    (`apps/backend/src/app/modules/canvassing/lib/cutting-engine.ts`, `turf-boundary.ts`)
 *    and `DOORS_PER_TURF_PRESETS` in libs/common
 *  - turf status being derived from knock records, never stored → the canvassing module's
 *    status computation (stored status is only draft/active/retired)
 *  - the printable walk sheet (grayscale map, numbered dots, dashed route, blank result
 *    columns, QR code, schematic fallback) →
 *    `apps/frontend/src/app/experiences/canvassing/ui/turf-print-page.ts`
 *  - the walking order shared by phone, CRM and paper → `libs/common/src/lib/geo/walk-order.ts`
 *  - companion behavior (no account, one street at a time, 30-day "somebody was already
 *    here", offline queue with a visible blocked list, survey side-effects) → `apps/companion`
 *  - the volunteer trust model (one-time code, one admin approval per volunteer, QR join
 *    codes, approve-by-text, revoke-all-devices) → `modules/companion-access`
 *  - plan gating (canvassing, companions and geocoding need the Campaign add-on; a demo workspace
 *    has it) → `libs/common/src/lib/billing/plans.ts`
 *
 * If any of those change, this file changes in the same commit. Do not add a number here
 * that is not read off the code.
 */

/** The doors-per-turf presets the cutter offers. Mirrors `DOORS_PER_TURF_PRESETS`. */
export interface DoorPreset {
  readonly doors: string;
  readonly recommended?: true;
}

export const DOOR_PRESETS: readonly DoorPreset[] = [
  { doors: '30' },
  { doors: '40', recommended: true },
  { doors: '50' },
  { doors: '60' },
];

/**
 * The badges a turf wears, in lifecycle order. Labels must match the app verbatim — every
 * one is computed from the actual knock records at read time, never flipped by hand.
 */
export interface TurfStatus {
  readonly label: string;
  readonly body: string;
}

export const TURF_STATUSES: readonly TurfStatus[] = [
  {
    label: 'Needs canvassers',
    body: 'Assign one or more volunteers to the turf.',
  },
  {
    label: 'Links sent',
    body: 'The roster is in place. No one has recorded a knock yet.',
  },
  {
    label: 'Knocking now',
    body: 'Someone recorded a knock in the last six hours.',
  },
  {
    label: 'Every door knocked',
    body: 'Canvassers have tried every door at least once.',
  },
];

/** One door dot on the turf-map mock, in the mock's 320×220 viewBox. */
export interface TurfDoor {
  readonly x: number;
  readonly y: number;
  /** Knocked doors render filled; remaining doors render hollow. */
  readonly knocked?: true;
}

/**
 * The turf-map mock: two turfs cut on either side of one boundary line. The line is the
 * argument — the cutter treats it as a wall, so no volunteer is sent across the river or
 * the arterial road the line follows in real life.
 */
export interface TurfShape {
  readonly name: string;
  readonly meta: string;
  readonly hull: string;
  readonly doors: readonly TurfDoor[];
}

/** The boundary the two turfs respect, drawn as one polyline through the viewBox. */
export const BOUNDARY_LINE = '158,0 152,58 162,118 154,168 160,220';

export const TURF_A: TurfShape = {
  name: 'Turf 3',
  meta: '42 doors · PD 412',
  hull: '20,30 132,22 138,102 124,152 18,144',
  doors: [
    { x: 38, y: 48, knocked: true },
    { x: 64, y: 42, knocked: true },
    { x: 92, y: 46, knocked: true },
    { x: 116, y: 52, knocked: true },
    { x: 40, y: 76, knocked: true },
    { x: 70, y: 80, knocked: true },
    { x: 100, y: 78 },
    { x: 122, y: 88 },
    { x: 44, y: 108 },
    { x: 74, y: 112 },
    { x: 102, y: 116 },
    { x: 52, y: 134 },
    { x: 86, y: 136 },
  ],
};

export const TURF_B: TurfShape = {
  name: 'Turf 4',
  meta: '38 doors · PD 415',
  hull: '176,38 300,30 296,148 180,156',
  doors: [
    { x: 196, y: 56, knocked: true },
    { x: 224, y: 52 },
    { x: 252, y: 56 },
    { x: 280, y: 52 },
    { x: 198, y: 86 },
    { x: 228, y: 90 },
    { x: 258, y: 86 },
    { x: 284, y: 92 },
    { x: 204, y: 120 },
    { x: 236, y: 124 },
    { x: 266, y: 122 },
  ],
};

/** One row of the walk-sheet print mock. Uses the site's shared five-household cast. */
export interface WalkSheetRow {
  readonly n: number;
  readonly addr: string;
  readonly who: string;
  /** Doors already knocked print with their result, so a paper round never retreads them. */
  readonly done?: string;
}

export const WALK_SHEET_ROWS: readonly WalkSheetRow[] = [
  { n: 1, addr: ADDRESSES[0], who: RESIDENTS[0], done: 'Supporter' },
  { n: 2, addr: ADDRESSES[1], who: RESIDENTS[1], done: 'Not home' },
  { n: 3, addr: ADDRESSES[2], who: RESIDENTS[2] },
  { n: 4, addr: ADDRESSES[3], who: RESIDENTS[3] },
  { n: 5, addr: ADDRESSES[4], who: RESIDENTS[4] },
];

/** What the cutting engine promises, stated as three cards under the turf-map mock. */
export const CUTTING_CARDS: readonly Feature[] = [
  {
    icon: 'map',
    title: 'Electoral boundaries',
    body: 'pplCRM groups doors by polling division or precinct when available, then by seat if there’s no finer map. Without either, it uses proximity and labels the turf unbounded.',
  },
  {
    icon: 'route',
    title: 'Walking order',
    body: 'Walk up one side of a street and back down the other. The phone and printed sheet use the same order.',
  },
  {
    icon: 'funnel',
    title: 'Missing coordinates',
    body: 'The preview lists households it couldn’t place. Check their addresses before assigning the turf.',
  },
];

/** The companion-band bullet list. Every behavior is shipped, in apps/companion. */
export const COMPANION_POINTS: readonly Feature[] = [
  {
    icon: 'phone',
    title: 'Personal links',
    body: 'Volunteers open their assignment in a phone browser without installing an app or creating a staff account.',
  },
  {
    icon: 'queue-list',
    title: 'Streets and apartments',
    body: 'Start with the nearest street if you share your location. Tap an apartment building to see its units.',
  },
  {
    icon: 'hand-thumb-up',
    title: 'Recent visits',
    body: 'Check recorded support and see whether anyone in this campaign knocked at the address in the past 30 days.',
  },
  {
    icon: 'cloud-arrow-up',
    title: 'Offline canvassing',
    body: 'Open the turf while connected. You can reopen it offline for up to 24 hours after the last sync. Visits sync when you reconnect. Review blocked results and retry them in the app.',
  },
  {
    icon: 'clipboard-document-list',
    title: 'Follow-up requests',
    body: 'Once synced, survey answers can create a sign request, flag a prospective volunteer or record a do-not-contact request.',
  },
];

/** The volunteer trust model, from modules/companion-access. */
export const TRUST_CARDS: readonly Feature[] = [
  {
    icon: 'identification',
    title: 'Verify a device',
    body: 'Volunteers enter a one-time code sent to the email address on file, or to a mobile number in Canada or the US.',
  },
  {
    icon: 'check-circle',
    title: 'Approve new volunteers',
    body: 'An administrator approves each new volunteer. Returning volunteers can open new assignments without another approval.',
  },
  {
    icon: 'user-plus',
    title: 'Walk-in volunteers',
    body: 'A volunteer can scan a join code, enter their details and request access at the launch.',
  },
  {
    icon: 'lock-closed',
    title: 'Remove access',
    body: 'Remove someone from a roster to invalidate their link. Revoking access blocks the server at once. A phone with no signal can open its copy of the turf until it reconnects, for up to 24 hours after its last sync.',
  },
];

/** A limit we state before anyone has to ask. Same shape and register as /districts. */
export const LIMITS: readonly Limit[] = [
  {
    icon: 'map-pin',
    title: 'Address lookups',
    body: 'Cutting turf requires coordinates. The Campaign add-on includes 10,000 address lookups a month. A district name alone won’t locate a door.',
  },
  {
    icon: 'banknotes',
    title: 'Campaign add-on',
    body: 'You need the Campaign add-on for field reports, walk sheets and mobile canvassing with your own data. It works with Grassroots or Movement.',
  },
  {
    icon: 'shield-exclamation',
    title: 'Voter data',
    body: 'Supply your own voter file or campaign contacts. The included boundary maps contain no voter records.',
  },
];

/** The companion phone mock, wearing the shared five-door cast. */
export const CANVASS_FIELD: FieldPreview = {
  context: 'Illustration · Turf 3',
  place: 'Alder Street',
  meta: '14 doors · 21 voters',
  progressClass: 'w-[43%]',
  progressNote: '6 of 14 doors attempted',
  conversations: '5 conversations',
  doors: doorsWith('Supporter', 'Mixed'),
};
