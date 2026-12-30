---
name: pplcrm-companion-access
description: The volunteer access layer gating the companion app (canvass/delivery turfs at /t/:token; the old deliveries /r/:token links are retired and resolve dead) — verify-a-code + once-per-volunteer admin approval + hashed device sessions, the requireSession() guard, QR join codes (/j/:code), and approve-by-text (/a/:token). USE WHEN touching modules/companion-access, companion_volunteers / companion_sessions / companion_ops / campaign_join_codes / companion_approval_tokens, the /api/companion endpoints, the pc-companion-gate component, Twilio SMS, X-Companion-Session handling, or the /volunteer-access admin page. EXAMPLES 'why does the volunteer see a verify screen', 'add a volunteer who is not in the CRM', 'the approve-by-text link is dead', 'the code SMS never arrives'.
---

# Companion access layer (COMPANION-APPS-PLAN.md §2/§4)

A companion capability link is not enough on its own. Two credentials ride every
companion data request:

- the **capability token** (in the URL: `/t/:token` turf; the old `/r/:token` route
  kind retired with the driving-route system and resolves dead) says
  **WHAT** may be touched — one turf; it also resolves the tenant;
- the **device session** (`X-Companion-Session` header) says **WHO** is touching it —
  a volunteer who verified a one-time code sent to their email/SMS on file AND has
  been approved once by an admin.

## Data model

The companion tables live in the squashed baseline (`_migrations/schema.sql`), not in a
dated migration — the old `2026-07-12-companion-apps.ts` no longer exists. New columns
need a new dated file (see `pplcrm-migrations`).

| Table                        | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `companion_volunteers`       | One row per (tenant, person) ever sent a link. `status`: `invited` → `verified` (code confirmed, awaiting admin) → `approved` \| `revoked`. Carries the hashed verify code + attempt count.                                                                                                                                                                                                                                                              |
| `companion_sessions`         | A verified device. Only `sha256(token)` stored (`lib/token-hash.ts`); raw token returned once; 30-day expiry; `revoked_at` set for all rows on volunteer revoke.                                                                                                                                                                                                                                                                                         |
| `companion_ops`              | Idempotency ledger for the companion apps: PK `(tenant_id, op_id)`, `scope` 'canvass'/'deliveries'/'stall'/'checkin' (the check constraint was widened by `2026-12-26-stall-sign-up.ts` and `2026-12-26-z-event-checkin-links.ts`). Insert `ON CONFLICT DO NOTHING`; a conflict means "already applied". Plus `result` jsonb (2026-08-01) — what the op RETURNED, so a retry can be answered with it. See "Retrying an op that already succeeded" below. |
| `campaign_join_codes`        | A shareable QR/typeable code that puts a **stranger** into this gate. `code` is 8 Crockford-ish chars (no 0/O/1/I) and UNIQUE **globally** — a scan has no tenant context, so the code resolves it. `turf_id` set = everyone who scans lands on that turf; null = they land on the turf picker. `status`/`expires_at`/`max_uses`/`use_count` bound it. Migration `2026-07-28-zz-companion-join-codes.ts`.                                                |
| `companion_approval_tokens`  | One-tap "approve this volunteer" links, minted **per admin** so `approved_by` records who actually tapped. sha256 only, 72-hour TTL, single use (`markUsedForVolunteer` burns every outstanding row for that volunteer once anyone decides).                                                                                                                                                                                                             |
| `companion_organizer_tokens` | The credential behind `/o/:token`, the organizer's launch page. sha256 only, 12-hour TTL, **multi-use but scoped to ONE `join_code_id`** — it can approve the people who scanned that poster and nothing else in the workspace. `revoked_at` set by `revokeForJoinCode` whenever the code is rotated or revoked. Migration `2026-07-28-zzz-street-claims-organizer.ts`.                                                                                  |

The nightly `prune_retention` job deletes `companion_sessions`, `companion_approval_tokens`,
`companion_organizer_tokens` and `turf_segment_claims` 90 days after their `expires_at`
(`VOLUNTEER_ACCESS_GRACE_DAYS` in `jobs/handlers/maintenance.handlers.ts`). It must stay longer than
`STALL_GRACE_DAYS`: a stall tablet whose access ended is still recognised by its session row.

`companion_volunteers` also carries the QR-join handshake: `join_claim_hash` +
`join_claim_expires_at` (30 min, one live claim per person — a second scan replaces the
first) and `join_code_id` (provenance, kept after the claim is burned).

### Retrying an op that already succeeded (`companion_ops.result`)

A conflict on the ledger means "already applied", but a bare `duplicate` ack is not enough
for every op type. `person_create` returns the real person id, and the device needs it to
swap out its `tmp-…` placeholder; when the first response is lost in transit — the exact
case the offline queue exists for — the re-send used to come back empty and every queued
survey for that person became unsendable forever, jamming the whole queue.

So the apply path writes what the op returned into `companion_ops.result` (jsonb, shape
`CompanionOpResultObj` in `canvassing.schema.ts`) inside the op's own transaction, and the
duplicate path reads it back. Three things to keep true:

- **The claim cannot return it.** `onConflict(...).doNothing().returning('op_id')` yields
  `undefined` on a conflict, so the duplicate branch needs its own tenant-scoped SELECT
  (`CanvassingController.duplicateAck`). There is no way to fold it into the one statement.
- **Generic on purpose.** It is "what this op returned", not `result_person_id`, so the next
  op type that hands something back is a change to the Zod shape, not another migration.
- **A missing/odd value parses to "returned nothing"**, never a throw — rows written before
  the column existed are real. The companion has its own recovery for that case
  (`CanvassStore.quarantineUnresolvable`), which is what un-wedges phones already in the field.

Assignments carry the volunteer identity: `turf_assignments.volunteer_person_id`
(+ `expires_at`) and `delivery_routes.volunteer_person_id`. An assignment without a
person yields the gate's `unassigned` state — staff must (re)assign.

**Assignment auto-sends the link**: both `assignTurf` (canvassing) and
`assignVolunteer` (deliveries) enqueue the volunteer's personal `/t/` / `/r/` URL
by email and/or SMS via `lib/mail/volunteer-link-notify.ts` inside the assignment
transaction (URL base `env.companionUrl` / `COMPANION_URL`; prod
`https://go.pplcrm.com`), returning `sent: { email, sms }` so the UI can warn when
the person has no contacts on file.

## Backend (`apps/backend/src/app/modules/companion-access/`)

Public REST at `/api/companion` (`routes/companion-public.route.ts`, per-IP limited):

- `GET /access?kind=turf|route|join|session[&token=…]` (+ optional session header) →
  `{ state, … }` where state ∈
  `dead | unassigned | need_identity | need_verification | pending_approval | ready`
  (`CompanionAccessPayload` in `libs/common/.../companion-access.schema.ts`). Errors
  return a uniform `{state:'dead'}` — never leak why a link failed. Contacts are only
  ever masked (`maskEmail`/`maskPhone` in `lib/sms/phone.ts`).
- `POST /verify/start {kind, token, channel}` — 6-digit code, hashed at rest, 10-min
  TTL, 3 sends/15 min/token (`checkRateLimit`), delivered via the transactional
  outbox: `enqueueMail` or `enqueueSms` inside the same transaction as the code write.
- `POST /verify/confirm {kind, token, code}` — 5 wrong attempts kills the code;
  success mints the session (raw token returned once) and, on first verification,
  emails every tenant admin/owner. The session is minted even while
  `pending_approval` — it is simply unusable until approval, so the gate just polls
  `GET /access` until `ready`; the volunteer never re-enters a code.
- `POST /session/end` (+ session header) → `{ok:true}` — "End shift on this device".
  Revokes **that one session row** (`endSession` → `CompanionSessionsRepo.revokeById`,
  tenant-scoped after the bearer lookup), never the volunteer's other devices, and never
  the volunteer's approval. Authenticated by the session it revokes and nothing else, so
  there is no id to guess. Answers 200 for a missing/expired/unknown token as well —
  it must not double as a "is this token live?" probe. Both companions call it via
  `CompanionSessionService.endSession()`, which clears the localStorage key afterwards
  **whether or not the request succeeded**. `clearSession()` still exists and is the
  right call when the server has already said the session is dead (a 401/403 on data).
  Before 2026-08-01 both apps only did the local half, so a token stayed valid for its
  full 30 days after a volunteer "ended" their shift.
- `POST /join/start {code, first_name, last_name?, email? | mobile?}` → `{masked,
channel, claim}` — the QR path. See below.
- `POST /join/attach {code}` (+ session header) → `{turf_id | null}` — an
  **already-approved** volunteer opened a join link: places them on the turf a
  turf-scoped code names (idempotent, roam policy not consulted — the code is the
  organizer's authorization) and answers which turf the app should open. Does not
  bump `use_count` (that counts sign-ups). `JoinPage` calls it once the gate is
  ready and hands off to `/canvass?turf=…`.
- `GET|POST /approve/:token` — approve-by-text. GET says who is asking; POST carries
  `{decision: 'approve'|'decline'}` and delegates to the same `approveVolunteer` /
  `revokeVolunteer` the CRM calls, so logging, session revocation and the join-code
  turf placement never fork.

**Two of the four `kind`s are not capability links.** `join` names an ORGANIZATION, not
a person, so it grants nothing on its own; `session` carries no token at all (the
device session is the whole credential) and is what the companion's `/canvass` route
uses. `COMPANION_LINK_KINDS` still means just `turf|route`; the wider set is
`COMPANION_ACCESS_KINDS`, and `COMPANION_VERIFY_KINDS` (`turf|route|join`) is what can
send + confirm a code.

### The QR join path (`/j/:code`)

The only public endpoint that writes into `persons`. `joinStart`, in one transaction:
per-IP burst limit -> durable per-code daily ceiling -> `bumpUseCount` **first** (the
`max_uses` guard is in the UPDATE's own WHERE, so two simultaneous scans of the last
slot cannot both win) -> match an existing person by normalized email or by
raw-or-E.164 mobile -> else create them in `tenants.placeholder_household_id` with
`volunteer_status='prospective'` -> `ensureForPerson` -> `setVerifyCode` ->
`setJoinClaim` -> enqueue the code.

Every refusal — unknown code, revoked, expired, exhausted, suspended tenant,
previously-revoked volunteer — answers with the **single** `JOIN_REFUSAL` message.
Distinguishing them would make this an oracle for which codes exist and who is already
in the database. (Response _shape_ is identical whether or not the person existed; the
amount of work differs by one INSERT, an accepted timing residual documented in the
controller.)

`verifyStart`/`verifyConfirm` with `kind='join'` take the **claim**, not the code —
`resolveVerifySubject` is the seam. Confirming burns the claim so a screenshotted QR
cannot be replayed. A turf-scoped code places a **stranger** on its turf at
**approval** time (`placeOnJoinCodeTurf` inside `approveVolunteer`), never at scan
time — a declined stranger must never have held an assignment. An
**already-approved** volunteer never passes through approval again, so their
placement moment is `attachJoinCode` (`POST /join/attach`) when they open the link;
both paths share `ensureTurfAssignment`, so "being placed" can never mean two
different things.

**The guard**: `CompanionAccessController.requireSession(sessionToken, {tenant_id,
volunteer_person_id})` — call it from any companion data endpoint after resolving the
capability token (see canvassing `getCompanionTurf` / deliveries `getPublicRoute`).
Throws `UnauthorizedError` (no/invalid/mismatched session → gate re-verifies) or
`ForbiddenError` (valid but unapproved). Let those status codes (401/403) reach the
client — the gate needs them to render the right state; keep uniform 404 for dead
tokens.

**The other direction**: `resolveSession(sessionToken)` answers "who is this?" with no
capability link at all, returning
`{ tenant_id, volunteer_id, person_id, can_roam, join_campaign_id }` (the last one is the
campaign their join code named, provenance a roaming volunteer with no assignment yet is
scoped to — see `pplcrm-canvassing` → `roamableCampaigns()`).
It exists because turf tokens are hashed and can never be handed back out, so a
volunteer switching turfs has no link to present — the session is the credential, and
an active `turf_assignments` row is the per-turf authorization on top of it. Same
refusals as the guard (`UnauthorizedError` for a dead session, `ForbiddenError` for
unapproved). **Add surfaces alongside `requireSession`, never by loosening it** — every
existing `/t/:token` caller depends on its link-first check.

`companion_volunteers.can_roam` (boolean, nullable) overrides the workspace
`app.canvass_volunteer_roam` setting for one person; null inherits. See
`pplcrm-canvassing` → "Session-first access, and roaming".

**Archived campaign**: `accessForJoin` answers `need_identity` with `closed: true`, and `JoinService`
refuses everyone but an approved volunteer (`JOIN_CLOSED`). `createJoinCode` refuses a new link for it
or for one of its turfs; the links it already has can still be renamed, rotated and turned off.

### The organizer's launch page (`/o/:token`)

At a real launch the organizer is standing next to the people signing up, so texting an
approval link per person is a worse version of a list they could look at. `/o/:token` is
that list: the join QR (full-screenable), the typeable code, and everyone who scanned it
with **Approve** inline. It polls at the gate's 20 s cadence.

Minted by `joinCodes.sendToMyPhone` (admin/owner), which texts **the caller's own
`profiles.mobile`** — never a typed destination, because this credential can approve
volunteers. No mobile on file returns `{status:'no_mobile'}` rather than throwing; the
panel narrates "add one to your profile" (§3, guide don't error).

`profiles.mobile` is set by the user themselves on the **Profile page** (`experiences/profile`,
the `mobile` key on `UpdateAuthUserObj` → `AuthController.syncProfile`). It is stored
E.164-normalized and `updateUser` refuses a number `normalizeE164` can't reach — so anything
in that column is textable, and the two SMS senders never have to re-validate it.

Containment, all three deliberate: scoped to one `join_code_id` (`decideOnOrganizerPage`
refuses a `volunteer_id` whose `join_code_id` doesn't match — guessing ids widens
nothing), 12-hour TTL, and `resolveOrganizerToken` refuses once the code is no longer
`active`, so **rotating the poster kills the phone link with it**. Decisions delegate to
the same `approveVolunteer`/`revokeVolunteer` every other surface calls, acting as the
admin who minted the link.

Admin tRPC (`joinCodes` router): `getForCampaign`, `qr` (returns `{code, url, matrix}`
— a module matrix, **never** a rendered image) as `authProcedure`; `create` for everyone but
Viewers + `planFeatureGate('companions')` (owner decision 2026-12-24: an editor may create a link,
always in their own campaign, because an admin still approves every volunteer); `update`,
`raiseLimit`, `rotate`, `revoke`, `sendToMyPhone` as admin/owner + the same plan gate.
Rotating kills whatever is printed on the poster, which is why the UI confirms first.

Admin tRPC (`companionAccess` router): `getAll`, `pendingCount`, `approve(id)`,
`revoke(id)`, `setRoam(id, can_roam)` (admin/owner only; revoke cascades to every session). Mutations are
plan-gated via `planFeatureGate('companions')` — Movement-only, matching the two
companion surfaces (turf assignments and delivery routes are both Movement-gated, so
approvals below Movement would be a dead end); reads stay open. Staff-side volunteer
management (teams, volunteer-events) is a separate `volunteers` gate at Grassroots.

### Sign-up sheet mode (`/s/:code`, 2026-12-26)

A stall link is a row in `stall_links` that **owns an ordinary join code**, so the tablet page
(`apps/companion/src/app/stall/stall-page.ts`) renders `<pc-companion-gate kind="join" [token]="code">`
unchanged: an approved volunteer verifies and is in, a stranger verifies and waits for one admin
approval. `JoinCodesRepo.getForCampaign` leaves these codes out of the join-link lists; they are
managed on the form's **Sign-up sheet** tab. Revoking the stall link revokes its join code and
organizer tokens. The module is `apps/backend/src/app/modules/stall/` (see `pplcrm-forms` for the
submission side). It reaches the repositories of this module only through the interfaces in
`modules/stall/ports.ts`, supplied by `modules/stall.wiring.ts`.

- **REST, session-guarded, no tRPC**: `GET /api/stall/:code` (the form, kept on the tablet) and
  `POST /api/stall/:code/entries` (upload). `StallDeviceService.resolveDevice` is its own guard and
  not `requireSession()`, because it must **recognise an ended session**: for `STALL_GRACE_DAYS` (7)
  after a volunteer is revoked or a session expires, the upload is still accepted, and every entry
  goes to `stall_review_entries` (`access_ended`) instead of becoming a response. Admins get the
  bell notification `stall_entries_held` when the first such entry of a link arrives. After the 7
  days the answer is 401 and the tablet keeps the entries.
- **Idempotency**: each entry carries an `op_id` made on the tablet; `StallRepo.claimOp` inserts
  `companion_ops` (scope `'stall'`) inside the same transaction as the submission, so a retried
  upload answers `duplicate` and writes nothing.
- **Limits of their own** (the anonymous public-form limits and the bot check do not apply; the
  device session is the credential): 25 entries a request, 40 requests an hour per device session,
  400 a day per link, 120 a minute per IP, 512 KiB body.
- **The tablet** (`stall-store.ts`, `stall-storage.ts`): localStorage `pc-stall-queue` (entries with
  the session token that took them) and `pc-stall-state` (code, form, PIN). An entry is deleted only
  for the acks `accepted`, `duplicate`, `review`. A 401/403 sets the batch's entries aside
  (`refused`) and shows "signed out"; `begin()` after a new pass through the gate offers them again
  under the new session. `waiting` is reported with every upload into `stall_devices`, which is what
  the revoke confirmations in the CRM show.
- **Kiosk rules** (`stall-page.ts`): a new `<form>` and new field names for each person, autofill
  off, Back re-shows an empty form, a half-filled form empties after 90 s, the screen wake lock is
  held, and the volunteer screen and leaving need a 4-digit PIN chosen on the tablet (stored as
  typed: it keeps a passer-by out, it is not a secret from the device owner). The volunteer screen
  shows the waiting count only.
- A person merge re-points `form_submissions.volunteer_person_id` and
  `stall_review_entries.volunteer_person_id` (`persons-merge.repo.ts`).

### Event check-in links (`/c/:code`, 2026-12-26)

A door check-in link is a `campaign_join_codes` row with **`event_id` set** (`campaign_id` = the
event's campaign, `turf_id` null). It reuses the whole gate: `/c/:code` wraps
`<pc-companion-gate kind="join">`, so a volunteer who is already approved goes straight in and a
stranger signs up, verifies a code and waits for the usual one-time approval. Migration
`2026-12-26-z-event-checkin-links.ts`; shared types in `libs/common/src/lib/schemas/event-checkin.schema.ts`.

- **One event, and it ends by itself.** The row stores no expiry: `JoinCodesRepo.selectWithEventEnd`
  left-joins `events` and `toResolved` derives `expires_at = checkinLinkEndsAt(end_time)` (12 hours
  after the end), so `joinCodeLive` works unchanged and moving the event's end moves the link's end.
  One active link per event (`uq_campaign_join_codes_active_event`); deleting the event deletes the row.
- **Kept apart from ordinary join codes.** `getForCampaign` leaves event codes out of the Volunteer
  access list, and `JoinCodesService.requireJoinCode` refuses them, so rotate / update / raise limit /
  qr / revoke-by-id cannot touch one. They are managed only through `joinCodes.eventCheckinLink`
  (read, `authProcedure`) and `createEventCheckinLink` / `revokeEventCheckinLink` (non-Viewer +
  `planFeatureGate('companions')`), implemented in `services/event-checkin-links.service.ts`. The
  desktop panel is `apps/frontend/src/app/experiences/events/ui/event-checkin-link.ts`.
- **Data endpoints live in the events module**, because of `local/no-new-cross-module-import`:
  `modules/events/routes/checkin-public.route.ts` (`GET /api/checkin/:code`,
  `POST /api/checkin/:code/results`) and `services/event-checkin.service.ts` receive a
  `ResolveCheckinAccess` function. `app/routes.ts` passes
  `CompanionAccessController.resolveEventCheckinAccess`, which answers 404 for an unknown, non-event
  or revoked code, then calls `resolveSession` (401 dead session, 403 unapproved).
- **Timing.** Reads are refused once the link has ended. Writes are accepted for
  `CHECKIN_LATE_SYNC_DAYS` (7) more days, only for changes whose `recorded_at` is before the link's
  end. A revoked link refuses everything at once.
- **Retry safety** is the `companion_ops` ledger with scope `'checkin'` (the check constraint now
  allows `canvass`, `deliveries`, `stall`, `checkin`). The claim is inside each change's own
  transaction and the stored `result` is returned on a duplicate, so a walk-in sent twice returns the
  same `registration_id`.
- **Same writes as the desktop.** A check-in goes through `EventsController.changeRegistrationIn`
  and `logRegistration` under the link creator's user id with
  `metadata.via = "via Check-in Companion (<name>)"`. `event_registrations.checked_in_by_name` /
  `checked_in_by_volunteer_id` record the volunteer; a volunteer can undo only their own check-in.
- **Payload minimization.** `EventCheckinRepo.findGuests` selects names, ticket type, status and
  check-in columns only. Never add a contact column to it.
- **No turfs through this door.** A volunteer who first signed up through an event code gets
  `joined_for_event: true` from `resolveSession`, and `roamableCampaigns()` returns nothing for them.
  An already-verified volunteer who opens an event code keeps their own `join_code_id`.
  `attachJoinCode` answers `{turf_id: null, checkin: true}` for an event code, and `JoinPage` sends
  `/j/:code` on to `/c/:code`.
- **On the phone** (`apps/companion/src/app/checkin/`): `CheckinStore` keeps the queue
  (`pc-checkin-queue`), refused changes (`pc-checkin-held`) and one copy of the guest list
  (`pc-checkin-copy`, bound to the session that loaded it). The copy is deleted when the link ends by
  the phone's clock, on a 401/403/404 from the data endpoints, when the gate's `refused` output fires
  (the server said the link is dead), and on "End check-in on this phone". Unsent changes are never
  deleted by any of those.

## SMS (`apps/backend/src/app/lib/sms/`)

`SmsService` mirrors `TransactionalEmailService`: plain HTTP to Twilio, a
`[TWILIO DEV MOCK]` log line when `TWILIO_ACCOUNT_SID`/`TWILIO_AUTH_TOKEN`/
`TWILIO_FROM_NUMBER` are unset (dev and tests never need an account), and
`enqueueSms()` → `background_jobs` type `send-sms` for the outbox. `normalizeE164()`
is the gatekeeper — a mobile that can't be normalized simply isn't offered as a
verification channel. It lives in `@common` (`libs/common/src/lib/phone.ts`) and is
re-exported from `lib/sms/phone` for every backend caller, so the Profile page's mobile
field rejects an un-textable number with the exact rule the sender applies.

**Approve-by-text** rides on `notifyAdminsOfPendingVolunteer`, which fires from
`verifyConfirm` for BOTH front doors (assignment link and QR join) — extending it once
is why approve-by-text needed no second code path. It mints a token per admin/owner,
then texts **only the inviter** (`link.organizer_id`: the assignment's or the join
code's `createdby_id`), and only when `companion_approval_sms` is on (opt-out, like every
other preference) and `profiles.mobile` normalizes. That key is the only SMS preference
and has no `_in_app` twin — see `pplcrm-notifications`. An inviter who isn't an admin gets
no token and no text, which is correct: they couldn't approve anyway.

## Frontend

- **Gate component** (`apps/companion/src/app/gate/companion-gate.ts`): wrap any
  companion surface in `<pc-companion-gate kind="…" [token]="…">…</pc-companion-gate>`;
  content projects only when `ready`. `CompanionSessionService` (companion-api.ts)
  stores the session in localStorage (`pc-companion-session`) and `headers()` builds
  the `X-Companion-Session` header for data fetches. The gate owns the whole
  who-are-you state machine including the QR-join identity form — **do not fork it**;
  `JoinPage` (`/j/:code`) is a ~30-line wrapper for exactly that reason. `token` is
  optional (absent for `kind='session'`), and `verifyToken` is the internal swap that
  puts the join claim in the credential slot.
- **Companion routes** (`app.routes.ts`): `/` (`HomePage` — type-your-join-code),
  `/t/:token`, `/r/:token` (a "link has moved" notice since Phase 4), `/j/:code` (QR join), `/c/:code` (event check-in at the door), `/a/:token` (`ApprovePage` —
  approve-by-text, deliberately in the companion app so an SMS opens a thumb-sized page
  with no sign-in), and `/canvass` (session-first; no URL credential at all).
  `/canvass` exists because turf tokens are hashed: once someone joins by QR there is
  no `/t/:token` to hand them. The **root must stay a real page**: the CRM's join card
  prints "Can't scan? Enter this code at `<host>`", so letting `/` fall through to the
  `**` dead-link catch-all makes the app call its own printed instructions dead.
  `HomePage` normalizes to `JOIN_CODE_ALPHABET`, pre-checks the code with
  `getAccess('join', code)` so a typo stays an inline correction, then routes to
  `/j/:code`.
- **Admin page** `/volunteer-access`
  (`apps/frontend/src/app/experiences/volunteer-access/`), a pc-table with
  Approve/Revoke; sidebar ADMIN entry with a pendingCount badge (loaded in
  `layout/sidebar/sidebar.ts` like the other badges).

## Traps

- The intentionally un-tenant-scoped queries here are
  `CompanionSessionsRepo.findByTokenHash`, `JoinCodesRepo.resolveByCode`,
  `ApprovalTokensRepo.resolveByToken` and
  `CompanionVolunteersRepo.findByJoinClaim` — in every case the token/code IS the
  credential and is what resolves the tenant. Same pattern as
  `delivery_routes.findByTokenHash`; listed in `pplcrm-tenant-safety`.
- Verification codes and sessions store **hashes only**; if you ever need to show a
  token again, you can't — mint a new one.
- The limits per address and per phone are in-process (SECURITY-REVIEW §4.1 caveat applies) and do not
  count refused requests, because phones keep asking: 300 a minute per address on `/api/companion`, 600
  per address and 120 per device session on the canvassing routes. Sending and guessing codes have their
  own limits per link and per volunteer in Postgres; never loosen those for a busy address.
- `resolveLink`'s route branch enforces the delivery link's 30-day expiry only
  while the Workspace → App policy allows (`app.volunteer_links_expire`, default
  ON — `lib/volunteer-link-policy.ts`); keep it in lockstep with
  `DeliveriesController.isTokenUsable` or the gate and the data endpoint will
  disagree about whether a link is dead. Turf `expires_at` is unaffected
  (per-assignment, staff-set).
- **Merging two people can take companion access away.** `PersonsRepo.mergePersons`
  re-points `companion_volunteers.person_id` from the source person to the target.
  When BOTH people already have a volunteer row, `UNIQUE (tenant_id, person_id)`
  makes a plain update impossible, so the **target's row wins and the source's row
  is deleted**, along with its `companion_sessions` and `companion_approval_tokens`.
  That direction is deliberate: keeping the more permissive row would let a merge
  grant access an admin had explicitly revoked. The cost is that merging an
  approved, actively-canvassing volunteer into a target that was only ever
  `invited` revokes access, and that volunteer must verify a code again on the
  surviving record. If someone reports "my volunteer suddenly sees the verify
  screen again", check whether their person record was merged.
- Tests: fabricate an approved volunteer + session directly (see
  `mintApprovedSession` in `canvassing/controller.spec.ts`) instead of driving the
  whole verify journey; that journey is covered once in
  `companion-access/controller.spec.ts`.
