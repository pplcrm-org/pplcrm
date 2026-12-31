import { ADDRESSES, type Feature } from '../home/audience-content';
import type { Limit } from '../districts/districts-content';

/**
 * Copy and mock data for the /deliveries page — yard-sign and flyer requests, and the
 * delivery outings that carry them (the driving-route system retired in the 2026-09
 * turfs-absorb-deliveries consolidation; delivery work goes out as delivery-mode turfs).
 *
 * Everything here is a factual claim about what the product does, so it is governed by the
 * `pplcrm-website-claims` registry. The sources of truth:
 *
 *  - requests live on the Requests tab of the Canvassing page; one open request per
 *    household per kind (yard sign / flyer), enforced by a partial unique index →
 *    `apps/backend/src/app/modules/deliveries` (repo + controller)
 *  - cutting an outing CLAIMS its requests (the stored `delivery_requests.turf_id`
 *    pointer, taken with a race-safe `WHERE turf_id IS NULL` update), so two outings can
 *    never be sent to the same lawn; retiring an outing returns undelivered requests to
 *    the pool → same module + `modules/canvassing/controller.ts`
 *  - the driving order is computed deterministically on our servers from distances
 *    between houses (nearest-neighbour + 2-opt in `lib/routing/plan-routes.ts`); no
 *    third-party routing service ever sees addresses — Navigate/Google-Maps links are
 *    built on the volunteer's own phone
 *  - the volunteer app is the same offline canvassing companion (`apps/companion`):
 *    Delivered / Couldn't deliver (reason) / Undo per door, per-stop Navigate, a
 *    next-stops Google Maps chain, the queue synced when signal returns
 *  - what a volunteer sees: residents' names, the address, and door history — never
 *    emails, phone numbers or donation history (`CompanionTurfPayload`)
 *  - assignment sending the personal link by email and text; re-assigning rotating it →
 *    `modules/canvassing/controller.ts` (assignTurf) + `lib/mail/volunteer-link-notify.ts`
 *  - "Add from list" bulk intake (approved request per eligible household; DNC skipped) →
 *    `addRequestsFromList` in the deliveries controller
 *  - the yard-sign standing card on household and person pages → experiences/households +
 *    experiences/persons
 *  - plan gating (deliveries and companions need the Campaign add-on; a demo workspace has it) → `libs/common/src/lib/billing/plans.ts`
 *
 * If any of those change, this file changes in the same commit. Do not add a number here
 * that is not read off the code.
 */

/** The life of a request, told in the pipeline strip. "Out for delivery" is a claim, not a checkbox. */
export interface RequestStage {
  readonly n: string;
  readonly title: string;
  readonly body: string;
}

export const REQUEST_STAGES: readonly RequestStage[] = [
  {
    n: '1',
    title: 'Requested',
    body: 'Collect requests from a canvasser, a web form or a staff member.',
  },
  {
    n: '2',
    title: 'Approved',
    body: 'Review each request and check that the address appears on the map.',
  },
  {
    n: '3',
    title: 'Assigned',
    body: 'Each outing reserves its requests until you retire it. Other outings can’t pick up those same requests.',
  },
  {
    n: '4',
    title: 'Delivered',
    body: 'Volunteers and staff can both mark a request delivered.',
  },
];

/** One door pin on the outing-map mock, in the mock's 320×220 viewBox. */
export interface RouteStop {
  readonly n: number;
  readonly x: number;
  readonly y: number;
  readonly delivered?: true;
}

export const ROUTE_STOPS: readonly RouteStop[] = [
  { n: 1, x: 84, y: 64, delivered: true },
  { n: 2, x: 148, y: 52, delivered: true },
  { n: 3, x: 214, y: 70 },
  { n: 4, x: 268, y: 58 },
  { n: 5, x: 288, y: 118 },
  { n: 6, x: 232, y: 158 },
];

/** The cut panel beside the map mock: proposed outings plus the leftovers, named. */
export interface PanelRoute {
  readonly name: string;
  readonly detail: string;
  readonly muted?: true;
}

export const PANEL_ROUTES: readonly PanelRoute[] = [
  { name: 'Outing 1 · signs & flyers', detail: '12 doors · by car' },
  { name: 'Outing 2 · signs & flyers', detail: '9 doors · by car' },
  { name: 'Not placed yet', detail: '2 addresses still locating', muted: true },
];

/** What cutting promises, stated as three cards under the outing-map mock. */
export const PLANNING_CARDS: readonly Feature[] = [
  {
    icon: 'map',
    title: 'Group requests',
    body: 'Choose signs, flyers or both, then set a target number of stops per outing.',
  },
  {
    icon: 'clock',
    title: 'Order the stops',
    body: 'pplCRM calculates a driving order on its servers using the distance between addresses.',
  },
  {
    icon: 'arrow-top-right-on-square',
    title: 'Directions',
    body: 'Drivers can open a stop or the next group of stops in Google Maps. This shares those destinations with Google.',
  },
];

/** The volunteer's delivery outing, from apps/companion (the same app canvassers use). */
export const VOLUNTEER_POINTS: readonly Feature[] = [
  {
    icon: 'phone',
    title: 'Personal links',
    body: 'Assign a driver to send a link by email or text. New volunteers verify their contact details and need administrator approval.',
  },
  {
    icon: 'queue-list',
    title: 'Delivery results',
    body: 'Mark a stop Delivered or choose Couldn’t deliver and record a reason for staff.',
  },
  {
    icon: 'cloud-arrow-up',
    title: 'Offline updates',
    body: 'Open the assignment online. You can reopen it offline for up to 24 hours after the last sync. Delivery results sync when you reconnect. Use Undo to correct a mistake.',
  },
  {
    icon: 'lock-closed',
    title: 'Volunteer access',
    body: 'Drivers can see residents’ names, addresses and door history. The stop list omits emails, phone numbers and donation records.',
  },
  {
    icon: 'arrow-path',
    title: 'Retries',
    body: 'Failed stops stay on the outing for another attempt. Retiring the outing releases undelivered requests for reassignment.',
  },
];

/** Standing that shows up outside the Requests tab. */
export const STANDING_CARDS: readonly Feature[] = [
  {
    icon: 'yard-sign',
    title: 'Household history',
    body: 'Check a sign request on the household record or a resident’s campaign card. See who asked and which outing is handling it.',
  },
  {
    icon: 'hand-thumb-up',
    title: 'Delivery during a canvass',
    body: 'A canvasser who hands over a sign can mark it delivered. Once synced, the update also appears on the assigned outing.',
  },
];

/**
 * The volunteer's phone mock. It must obey the same payload rule the real app does:
 * residents' names and addresses, nothing else.
 */
export interface DriverStop {
  readonly addr: string;
  readonly who: string;
}

export const DRIVER_MOCK = {
  context: 'Example · Signs & flyers',
  progress: 'Stop 3 of 6',
  delivered: '2 delivered',
  current: { addr: ADDRESSES[2], who: 'Denise Tran' } satisfies DriverStop,
  next: [
    { addr: ADDRESSES[3], who: 'Priya Patel' },
    { addr: ADDRESSES[4], who: 'Marcus Webb' },
  ] satisfies readonly DriverStop[],
} as const;

/** A limit we state before anyone has to ask. Same shape and register as /districts. */
export const LIMITS: readonly Limit[] = [
  {
    icon: 'map-pin',
    title: 'Address lookups',
    body: 'Outings require mapped addresses. Lookups run within a daily budget. Check the request for address errors.',
  },
  {
    icon: 'paper-airplane',
    title: 'Driving estimates',
    body: 'Stop order doesn’t account for one-way streets or bridges. Use navigation for road directions.',
  },
  {
    icon: 'banknotes',
    title: 'Campaign add-on',
    body: 'You need the Campaign add-on to manage requests and send volunteers out with your own data. It works with Grassroots or Movement.',
  },
];
