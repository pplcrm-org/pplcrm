---
name: pplcrm-deliveries
description: Deliveries (§14, post-absorption 2026-09) — yard-sign/flyer requests on the Canvassing page's Requests tab, the stored delivery_requests.turf_id out-for-delivery pointer, delivery-mode turfs (outings) in the shared companion app, add-from-list bulk intake, and the retired driving-route system (tables kept as history). USE WHEN touching modules/deliveries, experiences/deliveries, the delivery_* tables, delivery-mode turfs, the Requests tab, or the yard-sign standing control. EXAMPLES: 'why is a request showing as out with an outing', 'add a request source', 'what happened to routes and /r/:token'.
---

# Deliveries (§14) — absorbed into Canvassing (2026-09, Phase 4 of turfs-absorb-deliveries)

Yard-sign/flyer requests → approve on the **Requests tab of /canvassing** → cut into
**delivery outings** (turfs with `mode='delivery'`) → volunteers deliver in the same
companion app canvassers use. The old driving-route system (plan pages, `/r/:token`
driver page, route/stop write paths) is RETIRED — see "The route system is gone" below.

## The data model

- **`delivery_requests`** — one per household need. `status: new | approved | declined |
delivered`; `purpose: yard_sign | flyer` (CHECK); partial unique index
  `uq_delivery_requests_open_per_household_purpose` = ONE OPEN request per household PER
  KIND, tenant-wide. `web_form_id` uuid. `skip_reason` carries the volunteer's
  couldn't-deliver reason. `source: web_form | manual | canvass | donor_portal` (CHECK
  `chk_delivery_requests_source`, kept in step with `DELIVERY_SOURCES` in
  `libs/common/src/lib/schemas/deliveries.schema.ts`; the label for each is in
  `experiences/deliveries/ui/request-source-label.ts`).
- **`delivery_requests.delivered_at` / `delivered_by_person_id`** (migration
  `2026-12-23-r12-j-delivery-delivered-by.ts`) — when it was handed over (the phone's
  clock for a result sent later) and by which volunteer; NULL person = staff recorded it.
  Passed in as a `Handover`. They decide who may undo a delivery (see below). A request
  that leaves `delivered` loses both (`NOT_DELIVERED` in the repo).
- **`delivery_requests.turf_id`** (bigint, FK → turfs ON DELETE SET NULL, partial index
  `(tenant_id, turf_id) WHERE turf_id IS NOT NULL`) — **the stored out-for-delivery
  pointer**: "the delivery outing currently carrying this request". A request is out for
  delivery iff the column is set. Claims are race-safe (`UPDATE … SET turf_id=$new WHERE
turf_id IS NULL` in `DeliveryRequestsRepo.claimForTurf`, which also clears a
  `skip_reason` left by an earlier outing), so two concurrent cuts cannot take one house.
  The pointer is cleared by delivery-turf retire (`releaseTurfPointers`, open statuses
  only), by request decline/reopen to `new` (`setStatusForIds`; `doSetRequestStatus` also
  removes the door from the turf) and by the archive sweep (`declineAndClearTurf`). A
  request set back to `approved` (by staff, or by a volunteer's undo) keeps its turf only
  while that turf is unretired and still has the door (`TURF_STILL_DELIVERING`); otherwise
  the pointer is cleared too, because an approved request pointing at a retired turf would
  be in no pool and on no outing. **Terminal (delivered) rows KEEP the pointer as
  provenance** — the pool query (`getPoolHouseholdIds`) is `status = 'approved' AND
turf_id IS NULL`, for households not marked do-not-contact.
- **`households.do_not_contact`** (migration `2026-12-23-r12-f-household-do-not-contact.ts`)
  — no door visits and no deliveries until staff clear it: `addRequest` refuses such a
  household, the pool and `claimForTurf` leave it out, `getReadyCount` does not count it,
  and the grid row carries `household_do_not_contact` so the Requests tab can say why.
- **`turfs.delivery_purpose`** (`yard_sign | flyer | both`, NULL on non-delivery turfs) —
  what the outing carries; `refreshFromPool` and the cut read it.
- **`delivery_routes` / `delivery_route_stops`** — RETIRED but the tables stay: terminal
  rows are history the dashboard's `signsDelivered7d` still reads
  (`countSignsDeliveredByStop` / `countSignsDeliveredDirectly` in
  `modules/dashboard/repositories/dashboard.repo.ts`). No feature writes them anymore
  (only the demo seed, `modules/demo/demo-seed.ts`, still inserts sample rows). The
  `2026-09-08-retire-delivery-routes.ts` migration converted every live route into a
  draft drive delivery turf (stops → doors in seq order, open requests claimed by the
  pointer, stops skipped, routes canceled; volunteers deliberately NOT re-attached —
  staff re-assign, which sends new links).

## Backend — `apps/backend/src/app/modules/deliveries/`

`controller.ts`, a requests-only tRPC router (every procedure behind
`planFeatureGate('deliveries')`), `services/delivery-requests.service.ts` and two repos:
`repositories/delivery-requests.repo.ts` and `repositories/delivery-related-records.repo.ts`
(this module's reads and writes of households, persons, tenants and turfs).

**Other modules import `DeliveryRequestsService`, never the controller.** It holds the
pool/pointer methods, the door taps, the archive sweep, `triggerSignDeliveredWorkflows`
and `logRequestStanding`; canvassing (`CanvassingDeps.deliveries`) and campaigns
(`closeCampaignDeliveries` on archive) call it, and `DeliveriesController` delegates its
methods of the same names to it. The staff request operations (`addRequest`,
`addRequestsFromList`, `setRequestStatus`, `getSignStatus`) stay in the controller.

Key methods:

- Pool/pointer: `getPoolHouseholdIds` (approved + purpose-matched + unclaimed, household
  not marked do-not-contact; ungeocoded included for honest previews),
  `claimRequestsForTurf`, `releaseTurfPointers`, `findHouseholdsWithOpenCarried`,
  `turfDeliveryStates` (per-door pending/delivered/undeliverable for the companion
  payload; a declined request gives no state), `householdsDeliveredBy` (the doors where
  this volunteer delivered, for the payload's `delivered_by_you`),
  `deliverTurfCarriedRequests` / `undoTurfCarriedDelivery` /
  `markTurfCarriedUndeliverable` (the delivery outing's door taps, called from the
  canvassing op transaction; knock rows outcome `delivered`/`undeliverable`/`cleared`
  give delivery turfs progress). `deliverTurfCarriedRequests` answers `'none'` when the
  turf carries nothing at the door any more (the office declined it mid-shift); the
  canvassing op is then rejected instead of acknowledged.
- `addRequest` (refuses a household marked do-not-contact; pre-check + 23505→409 via
  `isOpenHouseholdConflict`), `setRequestStatus` (refuses the whole batch when one id
  belongs to another campaign than the caller's, `assertWithinPin`; an archived campaign
  allows only `declined`; decline/reopen clears the pointer AND removes the door, unless
  the turf still carries another request there — it takes `lockDoorAssignment` first so
  two concurrent declines at one door cannot both keep it; manual `delivered` keeps
  both), `addRequestsFromList` (bulk targeting intake: one APPROVED request per eligible
  household; on people lists the lowest-id member who is neither DNC nor deceased is the
  requester; skipped: households marked do-not-contact, households whose listed members
  (people list) or living residents (household list) are all DNC, and the placeholder
  household; ADD_FROM_LIST_CAP 5000; ONE workspace activity entry, not per-household
  logs).
- `deliverHouseholdSign` / `undoHouseholdSignDelivery` — the canvasser doorstep handover,
  now DIRECT request flips (no stop transitions). Creates the request if none
  ('other_campaign' when another campaign holds the slot); `already_delivered` = retried
  op. `logRequestStanding` honest attribution (via 'staff' | companion).
- **A volunteer undoes only their own delivery** (`takeBackDeliveries`, shared by
  `undoTurfCarriedDelivery` and `undoHouseholdSignDelivery`). The outcome is
  `DeliveryUndoOutcome`: `undone` | `nothing_to_undo` | `not_theirs` (staff or a colleague
  recorded it; a delivery with no recorded person counts as theirs) | `requested_again`
  (the household has an open request of the same kind). A delivery made after the undo's
  `undone_at` also stays. Only `undone` changes anything: the request goes back to
  `approved` and the activity log says "delivery undone". The canvassing module turns
  the other outcomes into an ack `warning` for the volunteer.
- `closeCampaignDeliveries` (campaign archive): retires the campaign's delivery turfs
  (revoke links + release pointers) then declines its open requests.
- `sign_delivered` automation: `triggerSignDeliveredWorkflows` emits the `sign.delivered`
  domain event (`lib/domain-events.ts`; `modules/event-subscribers.ts` starts the
  workflows) on every genuine transition to delivered — for yard signs only (a flyer
  fires nothing), and only when the request has a requester (`person_id`).

## Frontend

- **Requests tab**: `experiences/deliveries/ui/deliveries-requests.ts` is an EMBEDDED
  component rendered inside `canvassing-page` (tab id 'requests', gated by the
  `deliveries` org-mode module toggle, badge = `getReadyCount`). Its "Cut into outings ·
  N ready" emits `cutRequested`; the canvassing page opens the cut wizard with the
  delivery card pre-chosen (`CutTurfsDialog.initialMode`). "Add from list" opens
  `add-from-list-dialog.ts`. Kind column shows purpose. "Out with" column reads the
  pointer (unretired turfs only; delivered rows show the outing muted as provenance).
- `/deliveries*` URLs are REDIRECTS to `/canvassing?tab=requests` (dashboard.routes.ts);
  the sidebar has no Deliveries entry (its ready badge moved onto Canvassing; the module
  toggle lives in Workspace → Modules; sidebar-items.spec allows tab-hosted modules).
- **Standing**: `yard-sign-standing.ts` on household/person pages — "Out with: <outing>"
  from `getSignStatus` (turf join, retired turfs excluded). Specs mounting those views
  must stub `CampaignContextService` AND `DeliveriesRequestsService`.
- Grid row DTO types must be **`type` aliases, not `interface`** (AbstractAPIService
  assignability).

## Companion (apps/companion)

Delivery outings use the canvass pages: `delivery-household.ts` door screen (Delivered /
required-reason Couldn't-deliver / Undo / Navigate + the campaign's `delivery_script`
notes), list-row quick actions shared via `canvass-quick-actions.ts`, per-door
`delivery_status` in the turf payload, offline ops `yard_sign` (mode-branched
server-side) and `delivery_result`. Undo is offered unless the payload says the delivery
was somebody else's (`delivered_by_you === false`, on the door and on `yard_sign`). `/r/:token` renders `route-moved-page.ts` ("this
link has moved"); the companion-access gate resolves kind 'route' to null.

## Intake outside the Requests tab

- **Web form**: `PublicSubmissionService.maybeCreateYardSignRequest`
  (`modules/web-forms/services/public-submission.service.ts`) inside the submit
  transaction (yard_sign checkbox; skips placeholder household, existing open request,
  plans without deliveries). `source = 'web_form'`.
- **Door**: a survey's "Wants a yard sign" inserts a `source = 'canvass'` request
  (`CompanionSideEffectsService.applySurveySideEffects`; see `pplcrm-canvassing`).
- **Donor portal**: `DonorPortalRepo.insertYardSignRequest`
  (`modules/donor-portal/repositories/donor-portal.repo.ts`), `source = 'donor_portal'`.

All three insert status `new`, purpose `yard_sign`, and let the open-per-household index
decide a race (`ON CONFLICT DO NOTHING`).

## Campaigns (§15)

`delivery_requests.campaign_id` NOT NULL; delivery turfs are cut FOR a campaign and the
pool is campaign-scoped.
