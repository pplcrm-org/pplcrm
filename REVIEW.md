# Review of pplCRM for P1 and P2 problems — 2026-12-29

Read-only review of commit `d77b0130f` on `main`. No code was changed. This file replaces the earlier
backend review that was stored under the same name (last changed 2026-12-17; it is in git history).

How the review was done: seven parallel read-only passes, one per risk area, each told to disprove its own
candidates. Every finding below was then checked a second time against the source lines. Two claims were
reproduced with small scripts that touch no database and no network (marked "reproduced"). No backend test was
run, because other sessions share the test database. "Confirmed" therefore means "fully traced in code" unless
it says "reproduced".

Not reported again: the 28 open findings in `docs/audits/17-remediation-backlog.md` and the recorded owner
decisions.

**Repair status, 2026-12-29:** all findings below were repaired in the working tree on the same day, each with
a test, together with two more faults found during the repairs (the same unsafe storage key for files attached
to an outgoing email, and a second forms delete route without the draft-only checks). The repairs for Q3 and Q4
are not yet tried against the Stripe sandbox, and P1-1's provider step is not yet tried with a real mailbox.

Result: **1 P1, 8 P2, 15 quick fixes.** Six of the nine P1 and P2 findings are in code added since 2026-12-24
or in code that those additions rely on (event check-in, sign-up sheet mode, staff limit on a smaller plan).

## Summary

| ID   | Severity | Title                                                                                                   | Location                                                                 | Effort | Confidence                                   |
| ---- | -------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------ | -------------------------------------------- |
| P1-1 | P1       | The name of a received email attachment can overwrite or delete stored files outside its own key        | `modules/emails/services/email-ingester.service.ts:446`                  | S      | Confirmed in code and reproduced; see detail |
| P2-1 | P2       | Deleting an event gives its door check-in volunteers the turfs of every active campaign                 | `modules/companion-access/services/companion-session.service.ts:137-149` | S      | Confirmed                                    |
| P2-2 | P2       | A campaign-limited Editor can read and change another campaign's gifts through a donor page link        | `modules/donor-portal/trpc.router.ts:45-68`                              | S      | Confirmed                                    |
| P2-3 | P2       | The bounce and spam-complaint pause divides by the whole audience, so a send in progress is paused late | `modules/newsletters/send-guards.ts:181-190, 563-606`                    | S      | Confirmed                                    |
| P2-4 | P2       | The staff seat limit, and the check on a move to a smaller plan, are bypassed by a scheduled deletion   | `modules/billing/staff-seats.ts:22-29`                                   | S      | Confirmed                                    |
| P2-5 | P2       | One over-long answer on a sign-up sheet tablet stops every later upload from that tablet                | `modules/stall/routes/stall-public.route.ts:70-76`                       | S      | Confirmed                                    |
| P2-6 | P2       | Sign-up sheet upload limits count requests, and an online tablet sends one request per entry            | `modules/stall/services/stall-device.service.ts:158-169`                 | S      | Confirmed                                    |
| P2-7 | P2       | Unsubscribe requests share 30 per minute per sender address, counted before the token is checked        | `modules/newsletters/routes/unsubscribe.route.ts:171, 189`               | S      | Likely                                       |
| P2-8 | P2       | An email attachment download holds the whole file in memory several times, with no size limit           | `modules/emails/routes/emails-api.route.ts:1324, 1385`                   | M      | Likely                                       |

Paths in the table are under `apps/backend/src/app/`.

---

## P1-1 — The name of a received email attachment can overwrite or delete stored files outside its own key

**What is wrong.** `storeAttachmentPayload` builds the blob key from the attachment name exactly as the mail
provider delivers it:

```ts
// apps/backend/src/app/modules/emails/services/email-ingester.service.ts:446
const storage_key = `emails/attachments/${crypto.randomUUID()}_${filename}`;
await this.storageService.upload(storage_key, buffer, contentType);
```

The name comes unchanged from `google-sync.service.ts:538` and `ms-sync.service.ts:742`. `sanitizeFilename` in
`lib/storage-key.ts` exists for this purpose ("`../` would climb out of the tenant prefix") but only the files
module calls it. The same function is called on first download from `attachment-materializer.ts:265`.

The Azure client puts the key into a URL, and URL parsing removes `..` segments. Reproduced with the
`@azure/storage-blob` package of this repo (`getBlockBlobClient(key).url`, no network):

| Key built by the ingester                                           | Blob that is addressed                              |
| ------------------------------------------------------------------- | --------------------------------------------------- |
| `emails/attachments/<uuid>_a/../../../catalog/boundaries/x.geojson` | container `uploads`, `catalog/boundaries/x.geojson` |
| `emails/attachments/<uuid>_a/../../../../other/x`                   | container `other`, blob `x`                         |

The two guards do not catch it, because they compare the stored, un-normalised key by prefix:
`isReservedStorageKey` (`lib/storage-key.ts:37`) and `isOwnBlobKey`
(`jobs/handlers/deletions.handlers.ts:193-206`, which accepts every key that starts with `emails/attachments/`).

**Trigger.** Anyone sends an email to a connected mailbox with an attachment of at most 256 KB named, for
example, `a/../../../exports/<tenantId>/<exportId>.csv` or `a/../../../catalog/boundaries/<slug>.geojson`. The
sync stores small attachments at once (`email-ingester.service.ts:709-724`), with no staff action.

**Impact.**

- Overwrite: the target blob is replaced by the sender's bytes. Export keys are `exports/<tenantId>/<id>.csv`
  with ids that can be guessed, so another workspace's export download returns the sender's file. A boundary
  catalog file then fails its checksum, and no workspace can add that map.
- Delete: when staff delete that email for good, disconnect the mailbox with "remove mail", or the workspace is
  wiped, the blob at `files.storage_key` is deleted, which is the same normalised target.
- Keys that contain a random id (uploads, avatars, receipts, email bodies) cannot be guessed. No read path was
  found.

**Suggested fix.** Use `sanitizeFilename(filename)` for the key only, and keep the display name in
`email_attachments.filename`; or leave the name out of the key (`emails/attachments/<tenantId>/<uuid>`). Also
make `StorageService` refuse any key with a `..` segment or an empty segment, so that no future caller can
repeat this.

**Confidence.** Confirmed for the code path, and the key resolution is reproduced. One step is Likely: that
Gmail and Microsoft Graph deliver a `/` in an attachment name unchanged. To confirm, send a test mail with
`filename="a/../../../x.txt"` to a connected test mailbox and read `files.storage_key`. The code has no defence
in either case.

---

## P2-1 — Deleting an event gives its door check-in volunteers the turfs of every active campaign

**What is wrong.** A person who signs up through an event's check-in link is approved for that guest list only.
That limit is read from the join code row:

```ts
// modules/companion-access/services/companion-session.service.ts:138-149
const joinCode = volunteer.join_code_id
  ? await this.joinCodesRepo.findById({ tenant_id: session.tenant_id, id: volunteer.join_code_id })
  : null;
...
join_campaign_id: joinCode?.campaign_id ?? null,
joined_for_event: joinCode?.event_id != null,
```

Migration `2026-12-26-z-event-checkin-links.ts:22-25` deletes the join code with its event
(`ON DELETE CASCADE`). `companion_volunteers.join_code_id` has no foreign key and no code clears it. After the
event is deleted, `findById` returns nothing, both values are empty, and `roamableCampaigns`
(`modules/canvassing/services/companion-turf.service.ts:432-439`) returns every active campaign.

**Trigger.** A person signs up at the door through an event check-in link and is approved. Staff delete that
event within the 30 days the device session lasts. The workspace has the default roam setting and the volunteer
has no turf. The volunteer opens the turf list, claims a turf and loads it.

**Impact.** A person approved only to tick names at one event can read households, resident names and support
answers of all campaigns, and can record door results.

**Suggested fix.** In `resolveSession`, treat "`join_code_id` is set and the row is gone" as no reach. Add the
missing foreign key, or keep the join code row as revoked when its event is deleted.

**Confidence.** Confirmed. `events/event-checkin.spec.ts` tests "is deleted with its event" and "no turf to
browse" separately, never together. A link that is turned off keeps its row, so that case is safe.

---

## P2-2 — A campaign-limited Editor can read and change another campaign's gifts through a donor page link

**What is wrong.** `sendLink` is open to every non-Viewer, accepts any person of the workspace, and returns the
donor page address to the caller:

```ts
// modules/donor-portal/trpc.router.ts:45-68
sendLink: authProcedure.input(personInput).mutation(async ({ ctx, input }) => {
  ...
  const minted = await controller.mintLink(ctx.auth.tenant_id, input.personId, ctx.auth.user_id);
  const url = donorPortalUrl(slug, minted.token);
  ...
  return { url, emailed, expires_at: minted.expires_at };
```

The donor page has no campaign limit: `donor-portal.repo.ts` lists gifts, monthly gifts and issued receipts by
workspace and person only, and `ownedPledge` (`donor-portal/controller.ts:281-285`) checks the person only. The
staff screens do apply the limit (`donations.repo.ts:287-292`, `donations/controller.ts:333`).

**Trigger.** An Editor assigned to campaign A calls `donorPortal.sendLink` for a donor who gives to campaign B
and opens the returned address.

**Impact.** The Editor sees campaign B's gift amounts, can download its tax receipts, and can cancel a monthly
gift or change its amount in Stripe. The activity log names the donor as the actor, not the Editor.

**Suggested fix.** Return `url` only to callers without a campaign limit. For a full repair, refuse `sendLink`
to a limited caller when the person has gifts outside the caller's campaign, because a limited Editor who may
edit the person's email address could receive the link by email.

**Confidence.** Confirmed. The owner decisions on the donor page cover the plan gate and several live links,
not the campaign limit.

---

## P2-3 — The bounce and spam-complaint pause divides by the whole audience

**What is wrong.** `applyEngagementTripwires` (`modules/newsletters/send-guards.ts:563-606`) counts the bounces
and complaints received so far and divides them by `newsletters.total_recipients`, which is the whole audience
from the moment the send starts:

```ts
// send-guards.ts:181-190
if (stats.spamReports / stats.totalRecipients > SPAM_COMPLAINT_SUSPEND_RATE) return 'suspend';
if (stats.hardBounces / stats.totalRecipients > HARD_BOUNCE_PAUSE_RATE) return 'pause';
```

The hourly caps spread a large send over hours, so most of the audience has not been mailed when the first
events arrive. The count of emails sent so far exists (`delivered_count`, written after every batch in
`lib/jobs/newsletter-send-state.ts:225-238`) and is not used.

**Trigger.** A Grassroots workspace (5,000 per hour) sends to 100,000 people of whom 30% are dead addresses.
After one hour: 5,000 sent, 1,500 hard bounces, computed rate 1.5%, no pause. The pause needs more than 5,000
bounces, which is about 16,700 emails. With a real bounce rate of 5.5% the pause comes after about 91% of the
list.

**Impact.** The protection that the website describes as acting on "any send in progress" acts thousands of
emails late on the sends it exists for, through the shared sending reputation.

**Suggested fix.** Also select `status` and `delivered_count`. While the newsletter is being sent or is paused,
divide by `min(delivered_count, total_recipients)` and keep the minimum sample of 20. About 10 lines.

**Confidence.** Confirmed. The spec tests only the pure function with a given total.

---

## P2-4 — The staff seat limit is bypassed by a scheduled account deletion

**What is wrong.** `countStaffSeats` leaves out users whose deletion is scheduled:

```ts
// modules/billing/staff-seats.ts:22-29
.where('tenant_id', '=', tenantId)
.where('deletion_scheduled_at', 'is', null)
```

Scheduling a deletion only sets the date (`auth/services/lifecycle.service.ts:265-269`). It does not end the
user's sessions, and neither the request middleware nor session renewal reads that column, so the user keeps
working for 30 days without holding a seat. All three ways back clear the date with no seat check:
`session.service.ts:320-326` (sign-in), `lifecycle.service.ts:40-44` (cancel), `passkey.controller.ts:172`.
`assertSeatAvailable` has two callers only: invite and reactivate.

**Trigger.** (1) A full workspace: user B schedules their deletion, the owner invites C, B cancels the
deletion. The workspace has one user more than the plan allows; this can be repeated. (2) A paid workspace with
8 users moves to Free: six users schedule deletion, the plan change passes `assertStaffFitPlan` (added
2026-12-28), and the six sign in again.

**Impact.** Any number of staff on plans that are priced by seat.

**Suggested fix.** Either refuse the restore when it would exceed the plan's seats, or count users with a
scheduled deletion as seats until they are deleted (remove one line).

**Confidence.** Confirmed.

---

## P2-5 — One over-long answer on a sign-up sheet tablet stops every later upload from that tablet

**What is wrong.** The server validates the batch as a whole and refuses all of it:

```ts
// modules/stall/routes/stall-public.route.ts:72-76
const parsed = StallUploadObj.safeParse(req.body);
if (!parsed.success) { return reply.status(400).send(...) }
```

The tablet treats a 400 as "try later" (`apps/companion/src/app/stall/stall-store.ts:262`) and always sends the
oldest 25 entries first (`nextBatch`, lines 225-232). The tablet's text inputs have no `maxlength`. The same
happens for a batch over the 512 KiB body limit.

**Trigger.** A form with a long-text field. One visitor types or pastes more than the allowed answer length.

**Impact.** Every entry taken on that tablet from then on stays in the browser and never reaches the CRM. The
volunteer sees only a waiting count.

**Suggested fix.** Validate the envelope, then each entry by itself, and answer a failing entry as refused or
hold it for staff, as the check-in route of the same commit does (`events/routes/checkin-public.route.ts:68-102`).
Add `maxlength` on the tablet. Set a batch aside on 400 and 413.

**Confidence.** Confirmed.

---

## P2-6 — Sign-up sheet upload limits count requests, and an online tablet sends one request per entry

**What is wrong.** The limits assume 25 entries per request:

```ts
// libs/common/src/lib/schemas/stall.schema.ts:18-21
/** Upload requests one tablet (device session) may make in an hour: 1,000 entries. */
export const STALL_UPLOADS_PER_DEVICE_PER_HOUR = 40;
/** Upload requests all tablets of one link may make in a day: 10,000 entries. */
export const STALL_UPLOADS_PER_LINK_PER_DAY = 400;
```

`add()` in `stall-store.ts:171-188` calls `sync()` for every saved entry, so an online tablet makes one request
per entry.

**Trigger.** One online tablet takes more than 40 entries in an hour, or all tablets of a link take more than
400 in a day.

**Impact.** The server answers 429 until the window ends. Entries are not lost, but they stay on the tablet. If
the tablet is closed after the event, they upload only when that link is opened on it again.

**Suggested fix.** Count entries instead of requests (limits 1,000 and 10,000).

**Confidence.** Confirmed.

---

## P2-7 — Unsubscribe requests share 30 per minute per sender address, counted before the token is checked

**What is wrong.**

```ts
// modules/newsletters/routes/unsubscribe.route.ts:171 (GET) and :189 (POST)
checkRateLimit(`unsubscribe:${request.ip}`, 30, 60 * 1000);
```

The one-click unsubscribe POST comes from the mail provider's servers, and link scanners GET every link of a
delivered email, both from few addresses. GET and POST share one counter for all workspaces.

**Trigger.** A newsletter to a few hundred recipients at one provider. A real one-click unsubscribe in a busy
minute gets 429. Mail programs do not retry.

**Impact.** A person who pressed Unsubscribe keeps receiving email.

**Suggested fix.** Check the signed token first and limit only requests with an invalid token. Use separate
counters for GET and POST. The newsletter image route in the same folder already allows 1,200 per minute for
the same reason.

**Confidence.** Likely. To confirm: send to more than 30 addresses at one provider and look for 429 on
`/api/unsubscribe/` in the request log.

---

## P2-8 — An email attachment download holds the whole file in memory several times

**What is wrong.** `attachment-materializer.ts` reads the provider's base64 reply fully and converts it to a
buffer, with no check of the size first. The two download routes then buffer the stored file again
(`emails-api.route.ts:1324` and `:1385`, `await storageService.download(...)`). Outbound sends are capped at
25 MB and the eager fetch during sync at 256 KB; this path has no cap.

**Trigger.** A staff member opens a large attachment (Microsoft Graph allows 150 MB). A few such clicks at the
same time multiply the memory.

**Impact.** The API process can run out of memory and restart, which ends every user's request in progress.

**Suggested fix.** Stream with `storageService.downloadStream`, as `/api/files/download/:id` does. Refuse or
stream provider attachments above a set size.

**Confidence.** Likely. To confirm: the memory limit of the API container (not found in `infra/` or `deploy/`)
and one download of a 100 MB attachment.

---

## Quick fixes

Each is under about 20 lines in one or two files. Paths are under `apps/backend/src/app/` unless they start
with another folder.

| ID  | What is wrong                                                                                                                                                                                                                                                                  | Where                                                                                                                                                                  | Fix                                                                                                  | Confidence                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Q1  | In production, a missing SendGrid or Postmark key makes every email count as sent while nothing is sent. The start-up check requires the two webhook keys but not the sending keys. A missing Twilio key writes verification codes to the log.                                 | `apps/backend/src/env.ts:239-289`; `lib/mail/newsletter-mail.service.ts:124-138`; `lib/mail/transactional-mail.service.ts:128-134`; `lib/sms/sms.service.ts:32-36`     | Add the keys to `assertProductionSecrets`.                                                           | Confirmed                                                                 |
| Q2  | A refund or chargeback is dated when pplCRM processed it, not when it happened. A retried or re-queued Stripe event puts it in the wrong day or month of the QuickBooks journal. Gifts already use the Stripe event time.                                                      | `modules/donations/repositories/donations.repo.ts:910-921`; `lib/jobs/webhook-worker.ts:764-857`                                                                       | Pass `stripeEventDate(payload.created)` down and write it to `created_at` and `refunded_at`.         | Confirmed                                                                 |
| Q3  | A plan upgrade is stored even when Stripe could not take the payment. No `payment_behavior` is sent, and the new plan is written whatever status Stripe returns. Feature gates read the plan only.                                                                             | `modules/billing/controller.ts:392-409`; `modules/billing/subscription-sync.ts:227-232`                                                                                | Send `payment_behavior: 'error_if_incomplete'` on an upgrade.                                        | Likely: test in the Stripe sandbox with card 4000 0000 0000 0341          |
| Q4  | A subscription update with Stripe status `incomplete` is stored as a paid plan, and a later `incomplete_expired` does not correct it.                                                                                                                                          | `modules/billing/services/billing-webhook.service.ts:248-340`                                                                                                          | Write nothing for `incomplete`; treat `incomplete_expired` as ended.                                 | Likely: needs the event log of an abandoned sandbox checkout              |
| Q5  | Inviting an email that has an account in another workspace, or changing an email to one, gives a generic server error. The email is unique across workspaces, the existence check sees only the caller's workspace, and nothing maps the duplicate error here.                 | `modules/auth/services/auth-service-base.ts:175-176`; `modules/auth/services/profile.service.ts:420`; `_migrations/schema.sql:4627`                                    | Run the two lookups across workspaces, or map the unique violation to "already in use".              | Likely: run the invite as database role `pplcrm_app`                      |
| Q6  | The wrong-code counter of a volunteer's 6-digit code is read and incremented in separate statements. Requests at the same moment get up to 15 guesses (the per-link limit) instead of 5.                                                                                       | `modules/companion-access/services/access-session.service.ts:262-270`                                                                                                  | One conditional UPDATE, as `countWrongTwoFactorCode` does for staff.                                 | Confirmed                                                                 |
| Q7  | The outbound webhook address check accepts IPv4 addresses written in IPv6 form. `new URL('https://[::ffff:169.254.169.254]/').hostname` is `[::ffff:a9fe:a9fe]` (reproduced), and the pattern expects the dotted form. Only blind probing of internal HTTPS ports is possible. | `lib/outbound-url-guard.ts:55-56`                                                                                                                                      | Also match `::ffff:hhhh:hhhh`; block `64:ff9b::/96` and `2002::/16`.                                 | Confirmed                                                                 |
| Q8  | "Turn off the check-in link" reads the event id after the confirmation closes. A Back or Forward press while the question is open turns off the link of another event. The mailbox page reads its campaign after the "disconnect" question in the same way.                    | `apps/frontend/src/app/experiences/events/ui/event-checkin-link.ts:94-110`; `apps/frontend/src/app/experiences/settings/mailbox-sync/mailbox-sync-settings.ts:157-183` | Read the id before the dialog and send that id.                                                      | Confirmed (event); Likely (mailbox)                                       |
| Q9  | A manually started Deploy on another branch runs at the same time as a release from main, removes that run's database firewall rule, and migrates production with an unmerged branch. The concurrency group contains the branch name and no job requires main.                 | `.github/workflows/deploy.yml:31-33, 142-163`                                                                                                                          | `group: deploy-production` and `if: github.ref == 'refs/heads/main'` on the migrate and deploy jobs. | Likely: depends on the branch rule of the GitHub `production` environment |
| Q10 | Sign-up sheet entries skip the daily limit on emails to one address. The flag written for a workspace API key is also set by the sheet path, so one address typed many times gets one thank-you email per entry.                                                               | `modules/web-forms/services/public-submission.service.ts:303-306`; `modules/stall/services/stall-device.service.ts:222`                                                | A separate flag for the sheet path.                                                                  | Confirmed                                                                 |
| Q11 | Undo on the check-in phone removes a queued change that the server may already have applied (request sent, answer lost). The guest then shows as arrived again after the next refresh.                                                                                         | `apps/companion/src/app/checkin/checkin-store.ts:211-225`                                                                                                              | Remember which changes were sent once; for those, queue an undo.                                     | Confirmed                                                                 |
| Q12 | Results recorded before a turf was retired can never be sent, but the phone offers "Try again" for them.                                                                                                                                                                       | `modules/canvassing/services/turf-lookups.service.ts:95-108`; `apps/companion/src/app/canvass/canvass-store.ts:1585-1587`                                              | Answer 410 for a retired turf and tell the volunteer.                                                | Confirmed                                                                 |
| Q13 | The check-in link of an event in an archived campaign still opens. Creating one is refused; opening one is not. This differs from the owner's rule that archiving ends volunteers' access.                                                                                     | `modules/companion-access/services/event-checkin-links.service.ts:137-156`                                                                                             | Refuse in `resolveAccess` when the campaign is archived.                                             | Confirmed                                                                 |
| Q14 | The area-matching job writes one page of household areas in one INSERT. With 500 households, 6 values per row and 22 or more maps over the same households, it exceeds 65,535 bound values and fails on every run. The product allows 50 maps.                                 | `lib/gis/boundary-match.ts:190-206`                                                                                                                                    | Send the INSERT in parts of about 1,000 rows in the same transaction.                                | Confirmed by arithmetic, not run                                          |
| Q15 | Deleting a draft form deletes sign-up sheet entries that wait for a staff decision, without a warning, and leaves the sheet's join code active. The delete guard counts form responses only.                                                                                   | `modules/web-forms/controller.ts:378-392`; `_migrations/2026-12-26-stall-sign-up.ts:56-59, 109-112`                                                                    | Also refuse when entries wait for review; revoke the join codes in the same transaction.             | Confirmed                                                                 |

Two points that are not findings and may need an owner decision: a campaign-limited Editor can delete a
household, which also deletes other campaigns' delivery requests for that address; and boundary file parsing
runs on the request thread and may need a few hundred MB of memory for a 20 MB file (admin only, not measured).

---

## What was reviewed

**In depth**

- Sign-in and isolation: `apps/backend/src/trpc.ts`, tenant context and request scope, `base.repo.ts` lines
  1-960, REST sign-in, API keys, both rate limiters, OAuth state, link tokens, signed downloads, every service,
  repository and router of `modules/auth`, `modules/users`, `modules/userprofiles`, `staff-seats.ts`, the
  services of `modules/companion-access`, the row-level-security policies of all tables.
- Money: donations controller, service, repository and router; the Stripe webhook worker and both webhook
  routes; refunds; Stripe Connect; the QuickBooks export; donor portal; billing controller, webhook service and
  subscription sync; receipt issuing and cancelling.
- Background work and email: the job worker, job claim and rescheduling, the newsletter send handler and send
  state, send guards, preflight, the SendGrid and Postmark webhooks, unsubscribe tokens and routes, the
  automations controller and its enrollment and run repositories, domain events.
- Public pages and field work: event check-in, public event and shift sign-up, join codes, all of
  `modules/stall`, public form submissions, the canvass store of the phone app (2,379 lines), the canvassing
  result and turf services, delivery requests, the pplforms Worker.
- Records and bulk data: person merge and every foreign key to a person, people import and its resume, import
  undo, exports and their job, list rules to SQL, tags, households, companies, duplicates, boundaries, all 49
  dated migrations, the workspace purge.
- Mailboxes and integrations: Gmail and Microsoft sync and OAuth, the email ingester, attachment handling, the
  email REST routes, HTML sanitising and the sandboxed frame on the frontend, storage keys, the files module,
  Zapier, the outbound address check, SMS, geocoding, the demo guard.
- Clients and release: the three GitHub workflows, the backend Dockerfile, `env.ts`, `main.ts`, shutdown,
  migrations at start, the frontend tRPC client and session renewal, guards, the campaign context service, the
  datagrid's bulk actions and undo, the newsletter send buttons.

**Skimmed**

`base.repo.ts` beyond line 960, the Stripe logic's neighbours (`pledges.repo.ts`, `receipts.repo.ts`), cron
registry, lists controller and refresh path, `datagrid.ts` (selection parts only), the uptime Worker, the
monitoring bicep, the class-only parts of the UI refactors of 2026-12-27 and 2026-12-28, campaigns controller
(carry-over only), `export-tables.ts`.

**Not looked at**

`modules/tasks`, `modules/teams`, `modules/activity`, `modules/person-connections`, `modules/notifications`,
`modules/bug-reports`; PDF layout and year-end statements; the turf cutting engine and the live map service;
reply threading and email drafts; the 90-day sweep of detached mail; the Microsoft OAuth callback route (assumed
to mirror Google's); `import.handlers.ts` (stream parsing and crash recovery wiring); the unsaved-changes guard
and the rich text editor; the frontend screens for donations, billing and the inbox; website pages other than
the exchange-rate function; `infra/azure` beyond the firewall rules; spec files, except where one was read to
see whether a behaviour is intended. No backend test, build or browser session was run.
