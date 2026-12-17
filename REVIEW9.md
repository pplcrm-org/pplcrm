# REVIEW9 — Backend code, architecture, security and cost audit

**Date:** 2026-12-17 · **Commit reviewed:** `4dd80a8d` (working tree; `package.json` and `package-lock.json` had uncommitted edits from another session) · **Scope:** `apps/backend`, `libs/common` schemas, `infra/`, `.github/workflows`, deploy checklists, and the frontend and companion code that drives backend load.

**What this document is.** A read-only audit. No application source was changed, nothing was committed, deployed or run against production. Nine reviewers (Sonnet subagents, one area each) read the code in parallel; the lead reviewer read the request path directly and re-checked every Critical and High claim against the source before accepting it. Each finding says whether it is **confirmed** (the code path was read end to end), **probable**, **conditional** (the condition is named), or **optional**.

**What was not done.** No builds, lint or test suites were run, because another session was mid-way through a dependency upgrade in the same working tree. No production data, metrics, logs, provider dashboards or bills were available. Every performance timing in this document is an estimate from the query shape unless it says otherwise.

**Items earlier reviews recorded as deliberate decisions are not re-raised.** The list is in the last section.

---

## 1. Executive summary

### Overall quality

The backend is carefully built for a product at closed-beta stage. Secrets and tokens are hashed or encrypted at rest, webhooks verify signatures over the raw body, the job queue claims rows with `FOR UPDATE SKIP LOCKED` and has stale-claim recovery, money is stored as integer cents, receipt numbering is gap-free under concurrency, and the import pipeline is resumable without writing rows twice. Comments explain why most guards exist. Previous reviews have clearly been acted on.

The problems found are mostly at seams between two well-built parts: a shared library object reused across tenants, a restriction applied in generic repository methods but not in hand-written queries, a cursor saved in one place and read from another, a time computed in UTC and printed in local time.

### Production readiness

Suitable for the current closed beta **after** the "fix immediately" list in section 5. Not yet ready for open sign-up or for tenants at the 100,000-person size the import cap allows, for three reasons: several paid third-party calls have no effective spending ceiling, several per-IP limits are held in process memory and may be keyed on the wrong address, and the main list query, the email lookup and the mailbox sync dedupe have costs that grow faster than the data.

### Most serious correctness issues

| ID                    | Issue                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| MAIL-2, MAIL-3, JOB-1 | Three independent ways the same newsletter can be delivered twice to part or all of an audience                                                 |
| PAY-1, PAY-2          | The first payment of a monthly donation can go unrecorded; under newer Stripe API versions all monthly payments may go unrecorded (conditional) |
| PAY-3                 | Year-end receipts place gifts made on the evening of 31 December in the following tax year                                                      |
| GEO-5, GEO-4          | Event emails print UTC times with no zone label; "today" counters reset at UTC midnight                                                         |
| GEO-9, JOB-5          | Event capacity and automation enrolment are check-then-insert with no lock or unique index                                                      |

### Most serious security issues

| ID     | Issue                                                                                                                                                                                                                                                                      |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MAIL-1 | One shared Microsoft sign-in library object serves every tenant, and the code stores "the first refresh token in its cache". A second tenant connecting in the same process lifetime can be given the first tenant's token, and would then sync the first tenant's mailbox |
| AUTH-1 | An Admin can change an Owner's login email and then reset the Owner's password through that address                                                                                                                                                                        |
| GEO-3  | Staff restricted to one campaign can read, assign and retire another campaign's turfs                                                                                                                                                                                      |
| PLAT-2 | The installed Fastify version has published advisories, one of which concerns exactly the `trustProxy` form production uses; and the client address the per-IP limits rely on is unverified behind the Cloudflare Workers                                                  |
| PUB-2  | A public join code lets an anonymous caller send verification texts or emails to any number or address                                                                                                                                                                     |

### Most significant billing risks

| ID                                 | Paid service     | Why it is not bounded                                                                                                                                                                                       |
| ---------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JOB-3                              | Google Places    | Any signed-in user on any plan can trigger lookups in a loop; no plan gate, budget, cache or rate limit                                                                                                     |
| GEO-1, GEO-2                       | Google Geocoding | Every apartment in a building is a separate paid lookup for the same location; the "daily budget" spreads a backlog over days but does not cap calls per day                                                |
| PUB-2                              | Twilio           | Up to 200 texts per day per public join code, to arbitrary numbers                                                                                                                                          |
| MAIL-9                             | AI content check | Each `send` call with changed content is one paid call; only the interactive path is rate limited                                                                                                           |
| DB-1, DATA-1, DB-4, MAIL-4, MAIL-7 | Postgres CPU     | Several queries scan a whole tenant per call; nothing cancels a runaway statement. On a 1-vCore burstable server this shows up as slowness for every tenant and, eventually, a forced move to a larger tier |

No spending limit or budget alert for Azure, Google, Twilio, SendGrid or the AI provider is recorded anywhere in the repository (INFRA-10).

### Architectural weaknesses

- **Restrictions that depend on which method is called.** The campaign restriction and row-level security are applied by infrastructure in some paths (generic repository methods; authenticated tRPC) and left to each hand-written query in others (custom repository queries; REST routes; job handlers). GEO-3 and DB-5 are direct results.
- **One process does everything.** HTTP, four job slots, the webhook worker and password hashing share one 0.5-CPU container and one 12-connection pool. A long job, a hashing burst or a slow query affects every tenant.
- **Three kinds of rate limiting.** An in-memory limiter (resets on deploy, per process), a durable Postgres limiter, and none at all for authenticated tRPC. Which one protects a given cost is not systematic.
- **State saved in two places.** The newsletter send position lives in both the job payload and the newsletter row and they are updated at different times (MAIL-2, JOB-1).
- **Very large files.** `canvassing/controller.ts` is 3,638 lines and `auth/controller.ts` 2,976; business rules, queries and authorization sit together, which is where the per-method inconsistencies in GEO-3 and AUTH-1 were found.

### Strengths to preserve

- Hashed tokens everywhere (sessions, refresh tokens, reset codes, API keys, portal links), AES-256-GCM for stored OAuth tokens, constant-time comparisons.
- Session revocation checked on every request; role re-read on every request.
- Stripe and SendGrid webhooks: raw-body signature checks, unique event ids, store-then-process.
- Production refuses to boot with mock payments enabled or with required secrets missing.
- Job queue: atomic claim, stale recovery, per-tenant in-flight cap, advisory-locked cron chains, batched retention deletes.
- Transactional outbox used in the large fan-out paths (imports, list creation, donations, newsletters).
- Import pipeline: streamed, chunked, resumable by compare-and-set on the row offset.
- Receipt serials: atomic upsert inside the issuing transaction, covered by tests.
- Explicit, documented caps: page size, bulk ids, upload parts, boundary file size, select-all ids.
- Lean infrastructure: one container, serverless edge, uptime probe on a free Worker, Sentry errors only.

---

## 2. Scorecard

| Category             | Score | Why                                                                                                                                                                    |
| -------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness          | 6     | Careful in most places; three confirmed duplicate-send paths, timezone errors on tax documents and event mail, several check-then-insert races                         |
| Security             | 6     | Strong fundamentals; one probable cross-tenant mailbox leak, one privilege escalation, one in-tenant scope gap, unverified client-IP trust                             |
| Database design      | 7     | Consistent keys, constraints, integer money, forced row-level security, sensible partial indexes; some missing uniqueness, row-level security not applied outside tRPC |
| Database performance | 5     | Fine at beta size; several whole-tenant scans, no statement timeout, no slow-query visibility, unproven at 100,000 persons                                             |
| API design           | 7     | Typed end to end, Zod at the boundary, clear error mapping; unused batching left on, some loose numeric inputs, generic update schemas that accept server-owned fields |
| Scalability          | 4     | Single replica by design; in-memory limits and one shared pool mean a second replica needs work first                                                                  |
| Cost efficiency      | 6     | Infrastructure is frugal; several paid API paths lack an enforced ceiling and nothing alerts on spend                                                                  |
| Reliability          | 6     | Good queue recovery and shutdown design; short retry windows for webhooks and external calls, no pool error handler, shutdown race on newsletter sends                 |
| Maintainability      | 7     | Consistent layering, strong comments and skill documents; a few very large controllers and three overlapping mechanisms for the same concern                           |
| Testing              | 7     | 215 backend spec files against a real Postgres, IDOR probes, an end-to-end journey; thin on canvassing, public token routes, health endpoints and concurrency          |
| Observability        | 5     | Uptime probe, worker heartbeat, ops digest, Sentry; request URLs logged with query strings, no slow-query log, no spend or credit alerts                               |
| Production readiness | 5     | Ready for the closed beta once the immediate list is fixed; not yet for open sign-up or large tenants                                                                  |

---

## 3. Detailed findings

**How to read this section.** Identifiers keep the reviewer area as a prefix: PLAT (request path, lead reviewer), AUTH, PUB (unauthenticated endpoints), JOB, MAIL, PAY, DB, DATA, GEO, INFRA. Overlapping findings from different reviewers were merged under one identifier. Critical and High findings carry every field. Medium findings carry the same information in a shorter block. Low and Informational findings are in tables. Line numbers are from the reviewed commit and may be off by a few lines. Effort is S (hours), M (a day or two), L (a week or more).

"Verified by lead" means the lead reviewer opened the code (or ran the named read-only check) and agrees. Findings without that note come from one reviewer's reading and were not re-checked.

### 3.1 Critical

#### MAIL-1 — Microsoft mailbox refresh tokens can be stored against the wrong tenant

- **Severity:** Critical · **Confidence:** High for the code path, not reproduced with real Microsoft accounts · **Class:** Probable · **Category:** Cross-tenant data exposure
- **Location:** `apps/backend/src/app/modules/ms-sync/ms-oauth.service.ts:19-26, 64-100, 179-200`; shared instances in `ms-sync/ms-callback.route.ts:7-19`, `emails/routes/emails-api.route.ts:215-227`, `ms-sync/trpc.router.ts:29-38`
- **Code:**
  ```ts
  // ms-callback.route.ts — one service object for the life of the process
  let _oauthSvc: MsOAuthService | null = null;

  // ms-oauth.service.ts
  const first: unknown = Object.values(store)[0];
  if (isRecord(first) && typeof first['secret'] === 'string') return first['secret'];
  ...
  const cache = this.msalApp.getTokenCache().serialize();
  const refreshToken = extractRefreshTokenSecret(JSON.parse(cache));
  ```
- **Problem:** Each of three modules keeps one `MsOAuthService`, and so one MSAL `ConfidentialClientApplication`, for every tenant. MSAL keeps an in-memory cache of every account that object has handled. After a connect or a token refresh the code serializes the whole cache and stores the _first_ refresh-token entry, which belongs to whichever account that object handled first since the process started.
- **Evidence:** The code above. An offline script run during this audit (no network) loaded two refresh-token entries into one MSAL 7.2.4 application object and confirmed that it keeps both and that `Object.values(cache.RefreshToken)[0]` returns the first account's secret. The existing unit tests use a one-entry cache, so they cannot detect this.
- **Conditions:** A second Microsoft account (another tenant, or another campaign in the same tenant) connects while the process that handled an earlier connect is still running; or a user sends mail through `/api/emails/send` after another tenant's token was refreshed by the same shared object. A deploy restarts the process and empties the cache, which is why frequent deploys can hide this.
- **Trace:** Tenant A connects → cache holds A. Tenant B connects on the same process → cache holds A then B → B's row is saved with B's access token and **A's refresh token**. About an hour later B's access token expires; the sync job refreshes with the stored refresh token and receives an access token for A's mailbox; A's mail is ingested into B's inbox. `ms_email` on B's row still shows B's address.
- **Consequences:** Mail bodies and attachments of one customer shown to another. A reportable privacy incident.
- **Recommended solution:** Create a new `MsOAuthService` per call (as `sync.handlers.ts` already does), and select the refresh token by the `homeAccountId` of `response.account` instead of taking the first entry. Then audit existing rows: for each `ms_oauth_tokens` row, call Graph `/me` with a freshly refreshed token and compare the address with `ms_email`; disconnect any mismatch and remove mail ingested from it.
- **Regression test:** Two `handleCallback` calls on one service instance using a two-account cache fixture; assert tenant B's stored refresh token is B's.
- **Effort:** S for the code; M including the audit of existing rows.
- **Benefit:** Removes the only finding in this review that can expose one tenant's data to another.
- **Risk of the change:** Low. A per-call object loses MSAL's in-memory access-token reuse, which the code does not rely on (tokens are stored in the database).

### 3.2 High

#### AUTH-1 — An Admin can take over an Owner account by changing the Owner's email

- **Severity:** High · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Privilege escalation
- **Location:** `apps/backend/src/app/modules/auth/controller.ts:1975-1985, 2008-2030`; routes `auth/trpc.router.ts:40-44`, `users/trpc.router.ts:20-24`
- **Code:**
  ```ts
  if (callerRole === 'admin') {
    if (existingUser.role === 'owner') {
      if (data.role !== undefined && data.role !== 'owner') {
        throw new ForbiddenError('Admins cannot demote an owner.');
      }
    } ...
  // later, for any target:
  row['email'] = nextEmail;
  row['verified'] = false;
  ```
- **Problem:** When the target is an Owner, `updateUser` guards only the `role` field. An Admin may still change the Owner's email, name and two-factor flag. Every other Admin-on-Owner action (deactivate, delete, reset password, demote) is blocked.
- **Evidence:** The role guard and the unconditional email write above.
- **Conditions:** A tenant with at least one Admin who is not the Owner.
- **Trace:** Admin sets the Owner's email to an address the Admin controls → the Owner's sessions are deleted and the account is marked unverified → the verification link arrives at the Admin's address → Admin requests a password reset for that address → Admin signs in as Owner; two-factor codes are emailed to the same address.
- **Consequences:** The Admin gains ownership, including billing and workspace deletion, and the real Owner is locked out. The same path works against other Admins.
- **Recommended solution:** In `updateUser`, when the caller is not the target and the target is an Owner (or a peer Admin), reject changes to `email`, `two_factor_enabled`, `first_name` and `last_name`. Preferably allow login-email changes only by the account holder.
- **Regression test:** An Admin calling `updateUser` on an Owner with `{ email }` or `{ two_factor_enabled }` gets `FORBIDDEN`, and the Owner's sessions still exist.
- **Effort:** S · **Benefit:** Closes a direct escalation path · **Risk of the change:** An Owner who has lost access to their mailbox can no longer be rescued by an Admin; that case needs a support procedure.

#### GEO-3 — Staff restricted to one campaign can read and change other campaigns' turfs

- **Severity:** High (within one tenant) · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Broken access control
- **Location:** `apps/backend/src/app/modules/canvassing/repositories/turfs.repo.ts:45-75, 150-190`; `canvassing/controller.ts:574` (`getTurfs`), `:614` (`getTurfDetail`), `:1657` (`assignTurf`), `:1806-1835` (`retireTurf`); the restriction itself in `lib/base.repo.ts:301-319, 425-447`. Also reported for `deliveries/controller.ts:483-569` (`setRequestStatus`) and `events/controller.ts:357-381` (`addRegistration`), not re-checked by the lead.
- **Code:**
  ```ts
  // turfs.repo.ts getTurfCore — tenant filter only
  .where('tenant_id', '=', input.tenant_id)
  .where('id', '=', input.id)
  .executeTakeFirst();

  // base.repo.ts update — pinned callers get an extra filter, and no error when it matches nothing
  const campaignId = this.campaignPin();
  if (campaignId) query = query.where('campaign_id', '=', campaignId);
  return query.returningAll().executeTakeFirst();
  ```
- **Problem:** The per-user campaign restriction is applied only inside four generic repository methods (`getAll`, `getOneById`, `update`, `deleteMany`) and three controllers. Hand-written queries in the canvassing repositories do not apply it. All the affected procedures are available to any signed-in non-viewer.
- **Evidence:** `pinnedCampaignId()` is referenced in `base.repo.ts` and in the donations, dashboard and campaigns controllers only. `turfs` is listed in `CAMPAIGN_SCOPED_TABLES`, so the intent is that it be restricted.
- **Conditions:** A tenant with more than one campaign and at least one Editor assigned to a campaign.
- **Trace:** `getTurfs` returns every campaign's turfs. `getTurfDetail(id)` returns door addresses and resident names for any turf in the tenant. `retireTurf` revokes the turf's volunteer links and releases its delivery requests inside a transaction, then calls the generic `update`, which matches zero rows for a restricted caller and returns without error; the transaction commits with the links revoked.
- **Consequences:** Voter data of one campaign visible to another campaign's staff in the same workspace; one campaign's staff can disable another campaign's volunteer links on a canvassing day.
- **Recommended solution:** Apply the campaign filter in the turf repository reads and in `getTurfCore`; in `retireTurf`, `assignTurf` and `updateTurf` compare the turf's `campaign_id` with the caller's restriction before any write. Make the generic `update` throw when a restricted caller's update matches no row. Apply the same check to delivery requests and event registrations.
- **Regression test:** A restricted Editor gets `NOT_FOUND` from `getTurfDetail`, `retire`, `assign` and `setRequestStatus` on another campaign's record, and `getTurfs` lists only their own campaign.
- **Effort:** M · **Benefit:** Makes the campaign restriction hold for the module that carries the most personal data · **Risk of the change:** Office-level staff who today see every campaign's turfs through an Editor account will see fewer; confirm that is the intended rule.

#### MAIL-3 — The generic newsletter update can set a sending or sent newsletter back to draft

- **Severity:** High · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Duplicate delivery
- **Location:** `libs/common/src/lib/schemas/marketing.schema.ts:48-59, 81`; `apps/backend/src/app/modules/newsletters/trpc.router.ts:19`; `newsletters/controller.ts:150-172` (update guard), `:555-566` (send claim)
- **Code:**
  ```ts
  status: z.enum(['draft', 'scheduled', 'paused', 'sent', 'archived']).default('draft').optional(),
  export const UpdateMarketingEmailObj = AddMarketingEmailObj.partial();
  // controller.update: the only status-based refusal is for content edits
  if (editsScoredContent) { ... if (status === 'queuing' || status === 'sending' || status === 'sent') throw ... }
  // send claim
  .where('status', 'not in', ['sent', 'queuing', 'sending'])
  ```
- **Problem:** The update schema accepts `status`. The controller refuses an update only when it edits content while the newsletter is queuing, sending or sent. An update that changes nothing but `status` is accepted in any state.
- **Evidence:** The schema and guard above; the router builds its update procedure from `UpdateMarketingEmailObj`.
- **Conditions:** A direct API call; the user interface does not send this.
- **Trace:** `newsletters.update({ status: 'draft' })` on a sent newsletter, then `newsletters.send` → the claim succeeds because the status is no longer `sent` → the whole audience is mailed again. On a newsletter that is still sending, the original job continues (it checks status only when it starts) and a second job starts.
- **Consequences:** A full audience receives the same newsletter twice; complaint rates rise; the one-resend-per-original rule is bypassed. The tenant's own send caps still apply.
- **Recommended solution:** Remove `status` and any counters from the generic update schema. Provide explicit procedures for the allowed transitions (schedule, unschedule, archive). Have the send job re-read the status before each batch and stop if it is no longer `sending`.
- **Regression test:** `update({ status: 'draft' })` on a `sending` or `sent` row returns an error and the row is unchanged.
- **Effort:** S · **Benefit:** Removes a user-triggerable duplicate send · **Risk of the change:** Any frontend call that sets status through the generic update must move to the new procedures.

#### MAIL-2 — Resuming a newsletter whose send job ran out of retries re-sends to people who already received it

- **Severity:** High · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Duplicate delivery
- **Location:** `apps/backend/src/app/lib/jobs/worker.ts:447-466`; `lib/jobs/handlers/newsletter.handlers.ts:418-434`; `modules/newsletters/controller.ts:499-508`
- **Code:**
  ```ts
  // per batch: the position is saved on the JOB row only
  await db.updateTable('background_jobs').set({ payload: sendNewsletterPayload({ ..., cursor: nextCursor }) })
  // on permanent failure: status changes, position is not copied
  .updateTable('newsletters').set({ status: 'paused', updated_at: new Date() })
  // on resume: the position is read from the NEWSLETTER row
  const resumeCursor = newsletter['status'] === 'paused' && typeof newsletter['send_cursor'] === 'string' ? ... : null;
  ```
- **Problem:** While sending, the current position is written to the job payload before each batch. The newsletter row's `send_cursor` is written only when a run hands over to a continuation or a tripwire pauses it. When the job fails permanently the newsletter is set to `paused` without copying the position, and the comment beside that code states the opposite.
- **Evidence:** The three excerpts above.
- **Conditions:** A send job exhausts its three attempts part-way through, for example because the tenant's SendGrid key was revoked or SendGrid kept failing.
- **Trace:** Batches 1 to k are delivered → the job fails three times → the newsletter becomes `paused` with the row position from the last hand-over, or none → the user presses Send → the resume starts from that old position → batches already delivered are sent again.
- **Consequences:** Up to the whole audience receives a duplicate. A related case: when stale-claim recovery (not the normal failure path) gives up on a send job, the newsletter stays `sending` permanently and can be neither edited nor sent (reported, not re-checked).
- **Recommended solution:** In the permanent-failure path copy `offset`, `cursor` and `deliveredCount` from the job payload to the newsletter row in the same statement that sets `paused`. Do the same in stale-claim recovery. Longer term keep the position in one place only (see JOB-1).
- **Regression test:** With a job payload position of C, mark the job permanently failed; assert the newsletter row has `send_cursor = C` and that a resumed send begins after C.
- **Effort:** S · **Benefit:** Removes the most likely duplicate-send path · **Risk of the change:** None identified.

#### JOB-1 — A deploy during a newsletter send can start two jobs that walk the same remaining audience

- **Severity:** High · **Confidence:** Medium-high (code read end to end; depends on timing) · **Class:** Confirmed by reading (verified by lead), not executed · **Category:** Duplicate delivery on shutdown
- **Location:** `apps/backend/src/app/lib/jobs/worker.ts:34-40, 679-699`; `lib/jobs/handlers/newsletter.handlers.ts:78-105, 418-434, 483-494`
- **Code:**
  ```ts
  // worker.ts — at the 15 s drain deadline the row is handed back
  .set({ status: 'pending', locked_at: null, locked_by: null,
         run_at: new Date(Date.now() + SHUTDOWN_RELEASE_RUN_DELAY_MS), ... })
  // newsletter.handlers.ts — after every 10 batches the still-running handler inserts a new job
  await db.insertInto('background_jobs').values({ ..., payload: sendNewsletterPayload(progress),
         run_at: new Date(Date.now() + delayMs) })
  ```
- **Problem:** At shutdown the worker waits 15 seconds, then returns in-flight job rows to `pending` with a 90-second delay. The handler itself is not stopped; it keeps running until the process is force-exited at 25 seconds. The design assumes the leftover handler can only try to settle its own row, which is guarded. It can also insert a continuation job, which is not guarded. Neither the per-batch position update nor the continuation insert checks that the handler still owns the job.
- **Evidence:** The code above; `MAX_BATCHES_PER_EXECUTION = 10`, `YIELD_DEFER_MS = 0`.
- **Conditions:** A deploy or restart while a large send is running, where the handler's 10-batch hand-over (or a rate-cap deferral) falls between 15 and 25 seconds after the stop signal.
- **Trace:** Stop signal → at 15 s the row R is released with the latest position Y → the handler finishes a batch and hands over, inserting continuation C at position Y to run immediately → the new process runs C from Y → 90 s later R also runs from Y. The newsletter status is `sending`, which the job accepts.
- **Consequences:** Everyone after position Y can receive the newsletter twice. The same pattern applies when a job exceeds its execution time limit.
- **Recommended solution:** Before each batch and before inserting a continuation, run an update guarded by `id`, `status = 'processing'` and `locked_by = <this worker>`; stop if it matches no row. Pass a shutdown flag into the batch loop so it stops at the next batch boundary. Longer term store the send position only on the newsletter row and claim it with a compare-and-set.
- **Regression test:** Extend `worker.shutdown.spec.ts`: after `releaseInFlightJobs`, a fake handler calls the hand-over; assert exactly one runnable job row exists.
- **Effort:** M · **Benefit:** Removes a duplicate-send path that is tied to routine deploys · **Risk of the change:** A guard that is too strict could stop a healthy send; the released row covers that case because it resumes after 90 seconds.

#### PAY-1 — The first payment of a monthly donation can go unrecorded

- **Severity:** High · **Confidence:** Medium · **Class:** Probable (verified by lead by reading; frequency unknown) · **Category:** Donations / webhook ordering
- **Location:** `apps/backend/src/app/lib/jobs/webhook-worker.ts:370-377, 470-519`; `modules/donations/controller.ts` (`recordNewPledge`)
- **Code:**
  ```ts
  const pledge = await this.db.selectFrom('donation_pledges').selectAll()
    .where('stripe_subscription_id', '=', subscriptionId).executeTakeFirst();
  if (pledge && amountPaidCents > 0) { ... recordSuccessfulDonation(...) }
  // no else branch: the event is then marked processed
  ```
- **Problem:** The pledge row is created only when the checkout-completed event is processed. The payment is recorded only when the invoice-paid event is processed, and only if the pledge already exists. Stripe does not guarantee the order of those two events.
- **Evidence:** The branch above has no handling for "no pledge yet"; `recordNewPledge` inserts the pledge and no donation.
- **Conditions:** The invoice event is stored and processed before the checkout event.
- **Consequences:** The donor is charged, but there is no donation row, acknowledgement or receipt for the first month; totals and the year-end receipt are short by one payment.
- **Recommended solution:** When a connected-account invoice event with a subscription finds no pledge, throw so the event is retried (and lengthen the retry window, PAY-11), or record the first invoice from the checkout handler.
- **Regression test:** Process the invoice event, then the checkout event; assert one donation exists.
- **Effort:** S · **Benefit:** Correct donation totals and receipts · **Risk of the change:** Platform billing invoices also reach this branch and never have a pledge; the retry must apply only to connected-account events.

#### PAY-2 — Monthly donation payments may never be recorded, depending on the Stripe API version of the webhook endpoint

- **Severity:** High if the condition holds · **Confidence:** Medium · **Class:** Conditional · **Category:** Donations / integration
- **Location:** `apps/backend/src/app/lib/jobs/webhook-worker.ts:377, 386, 483-502, 594-598`; `lib/stripe-platform-client.ts:8`
- **Code:**
  ```ts
  const isInvoicePaid = eventType === 'invoice.payment_succeeded' && stripeObj?.subscription;
  const invoicePaymentIntentId = stripeObj.payment_intent ? String(stripeObj.payment_intent) : null;
  export const stripe = ... new Stripe(stripeSecretKey) ...   // no apiVersion pinned
  ```
- **Problem:** The donation branches read `invoice.subscription`, `invoice.payment_intent` and `charge.invoice`. Stripe API versions from 2025-03-31 onward moved the subscription reference on an invoice to `parent.subscription_details`. Nothing in the backend reads that newer shape. The billing code in the same repository already reads other newer-version shapes (`items.data[0].current_period_end`, `total_taxes`).
- **Evidence:** A search for `subscription_details` and `.parent` in the backend finds nothing. The installed Stripe library is 22.6.2, whose bundled API version is `2026-08-26.dahlia`; no version is pinned in code. Webhook payloads use the version configured on each webhook endpoint in the Stripe Dashboard, which this audit could not see.
- **Conditions:** The Connect webhook endpoint is on API version 2025-03-31 or later.
- **Consequences if it holds:** Monthly payments are not recorded, failed renewals do not mark a pledge past due, and refunds of monthly payments do not match a donation.
- **Recommended solution:** Check the endpoint's API version in the Stripe Dashboard. Read both shapes (`invoice.subscription ?? invoice.parent?.subscription_details?.subscription`). Pin `apiVersion` on the client and on both webhook endpoints.
- **Regression test:** Webhook fixtures in both shapes produce the same donation rows.
- **Effort:** S–M · **Benefit:** Recurring donations work on current Stripe versions · **Risk of the change:** None identified. The project notes already record that real-Stripe card flows are unverified in live mode; this is the first thing that verification should cover.

#### PAY-3 — Year-end and cumulative receipts select gifts by UTC year but print Toronto dates

- **Severity:** High (tax documents) · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Receipts / time zones
- **Location:** `apps/backend/src/app/modules/donations/repositories/receipts.repo.ts:282-290, 430-440` and two further queries at about `:460-491`; `donations.repo.ts:127-137` (contribution limit, reported); `apps/backend/Dockerfile:56` (`TZ=UTC`)
- **Code:**
  ```ts
  const startOfYear = new Date(year, 0, 1);
  const endOfYear = new Date(year, 11, 31, 23, 59, 59, 999);
  ...
  .where('created_at', '>=', startOfYear).where('created_at', '<=', endOfYear)
  ```
- **Problem:** The container runs in UTC, so these bounds are UTC years. The gift date and coverage year printed on receipts are computed in America/Toronto (`torontoDateString`, `torontoYear`).
- **Evidence:** The code above and the Dockerfile setting.
- **Conditions:** Any gift made between 19:00 and midnight Toronto time on 31 December. Tenants west of Eastern time are off by a further one to three hours because Toronto is fixed in code.
- **Consequences:** The gift is dated 31 December but appears on the following year's cumulative receipt or statement, so the donor claims it in the wrong tax year. The yearly contribution-limit check uses the same bounds. This audit is dated two weeks before the affected evening, and the 2026 statements have not been run yet.
- **Recommended solution:** Compute the bounds as the start of the year in America/Toronto (or compare `created_at AT TIME ZONE 'America/Toronto'`) in all four queries and in the limit check. Ideally use a per-tenant time zone.
- **Regression test:** A gift at `2027-01-01T03:00:00Z` appears in the 2026 statement and receipt, not in 2027.
- **Effort:** S · **Benefit:** Correct tax receipts · **Risk of the change:** Receipts already issued for earlier years are not affected unless regenerated.

#### JOB-3 — Google Places company lookups have no plan gate, budget, cache or rate limit

- **Severity:** High (cost) · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Unbounded third-party spend
- **Location:** `apps/backend/src/app/modules/companies/trpc.router.ts:20-29`; `companies/controller.ts:135-174`; `companies/services/companies-enrichment.service.ts:274-281`; daily sweep `refresh_companies_google`
- **Code:**
  ```ts
  enrich: authProcedure.input(z.object({ id: idSchema, force: z.boolean().optional() }))
    .mutation(({ input, ctx }) => companies.queueEnrichment(input.id, ctx.auth, input.force ?? false)),
  lookupEnrichment: authProcedure.input(z.object({ name: z.string().trim().min(1).max(200) }))
    .mutation(({ input }) => companies.lookupEnrichment(input.name)),
  ```
- **Problem:** `enrich` inserts a lookup job on every call, with no check for an existing pending job, and `force: true` skips the "already enriched" check. `lookupEnrichment` calls Google inline on every call. The companies module imports no rate limiter and no plan check. Household geocoding, by contrast, has a plan gate, a per-tenant schedule and a cache.
- **Evidence:** The procedures above; a search for rate-limit, plan-gate or cache references in `modules/companies` finds none.
- **Conditions:** Any signed-in non-viewer on any plan, including Free.
- **Cost mechanics:**
  1. _Trigger:_ a call to `enrich` or `lookupEnrichment`, or a company import, or the daily sweep.
  2. _Resource:_ Google Places; the code comments describe each lookup as two billable requests.
  3. _Scaling:_ calls × 2 requests.
  4. _Upper bound:_ none for the two procedures beyond how fast the server answers; the daily sweep is capped at 2,000 companies per day across all tenants.
  5. _Single user:_ yes.
  6. _Prevention:_ below.
  7. _Saving:_ all non-sweep Places spend; confidence high that the gap exists, unknown whether it has been used.
- **Consequences:** A script, or a user repeatedly using "Re-check Google", produces an open-ended Google bill. Deleting and re-importing companies repeats the lookups because results live on the deleted row.
- **Recommended solution:** Gate both procedures by plan; add a durable per-tenant and per-user rate limit; skip the insert when a pending job exists; cache results by tenant and normalized name; give the daily sweep a per-tenant share.
- **Regression test:** A Free-plan tenant makes no Google request; the 51st `enrich` call in a minute returns `TOO_MANY_REQUESTS`; two `enrich` calls create one job.
- **Effort:** M · **Risk of the change:** The add-company form's auto-fill would stop for plans outside the gate.

#### GEO-1 — The geocode cache is keyed on the apartment number, but the address sent to Google has no apartment number

- **Severity:** High (cost) · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Third-party spend
- **Location:** `apps/backend/src/app/lib/address-normalize.ts:45-67`; `lib/gis/geocoding.ts:47-52`; `lib/gis/geocode-cache.ts:122-145`
- **Code:**
  ```ts
  const parts = [norm(input.apt), norm(input.street_num), norm(input.street1), ...]      // cache key
  const addressStr = [hh.street_num, hh.street1, hh.street2, hh.city, hh.state, hh.zip, hh.country]
    .filter(Boolean).join(', ');                                                          // sent to Google
  ```
- **Problem:** Each unit in a building is a separate household with a different cache key, so each is a cache miss, while Google receives the identical string every time.
- **Cost mechanics:** _Trigger:_ importing or adding households in multi-unit buildings on the Movement plan. _Resource:_ Google Geocoding requests. _Scaling:_ paid requests = number of units, where one per building would do. _Bound:_ the import size and the per-tenant scheduling (see GEO-2). _Single user:_ yes. _Saving:_ proportional to the share of imported households that share a building; unknown without data, plausibly large for urban voter files.
- **Consequences:** Geocoding spend multiplied by the average number of units per building.
- **Recommended solution:** Key the cache on a fingerprint of exactly the string sent to Google. Optionally collapse identical strings within one batch.
- **Regression test:** Two households differing only in `apt` cause one geocoding request.
- **Effort:** S · **Risk of the change:** Existing cache rows use the old key; they can be left to age out or re-keyed in a migration.

#### PUB-2 — A public join code lets an anonymous caller send texts or emails to any number or address

- **Severity:** High · **Confidence:** High · **Class:** Confirmed (verified by lead) · **Category:** Third-party spend and abuse
- **Location:** `apps/backend/src/app/modules/companion-access/controller.ts:522-612`; `libs/common/src/lib/phone.ts:21-25`; `lib/sms/sms.service.ts:68-117`
- **Code:**
  ```ts
  checkRateLimit(`companion-join-start:${ip}`, JOIN_START_LIMIT, JOIN_START_WINDOW_MS); // 5 / 15 min, in memory
  await checkDurableRateLimit(
    `companionJoin:day:${joinCode.tenant_id}:${joinCode.id}`,
    JOIN_START_PER_CODE_PER_DAY,
    DAY_MS,
    JOIN_REFUSAL,
  ); // 200 / day
  const sms = input.mobile ? normalizeE164(input.mobile) : null;
  ```
- **Problem:** `POST /api/companion/join/start` needs only a join code, and join codes are printed on posters. The destination comes from the request body. There is no limit per destination, no country allow-list and no platform-wide daily ceiling. A per-destination limiter already exists in `lib/volunteer-link-resend-limit.ts` for the same reason but is not used here.
- **Cost mechanics:** _Trigger:_ one request = one text (or email). _Resource:_ Twilio. _Scaling:_ up to 200 per code per day; with N public codes, 200 × N. _Bound:_ per code only. _Single user:_ yes. _Saving:_ avoids abusive volume entirely.
- **Consequences:** Twilio charges, texts to uninvolved people carrying the tenant's name, and a risk of the Twilio number being flagged. If the typed contact matches an existing person, that person's pending verification is overwritten.
- **Recommended solution:** Add a durable limit per destination (for example 3 per hour); restrict destination countries in code and in Twilio's geographic permissions; add a platform-wide daily SMS ceiling; give join codes a default maximum number of uses.
- **Regression test:** The fourth `joinStart` for one number from different addresses and codes is refused; a number in a non-allowed country is refused.
- **Effort:** S–M · **Risk of the change:** A legitimate volunteer who mistypes repeatedly is blocked for an hour.

#### PLAT-2 — The client address behind the per-IP limits is unverified, and the installed Fastify has published advisories

- **Severity:** High if the condition holds · **Confidence:** Medium · **Class:** Conditional (advisories confirmed by `npm audit`; proxy behaviour needs one production measurement) · **Category:** Rate limiting / dependency
- **Location:** `apps/backend/src/fastify.server.ts:40`; `apps/backend/src/env.ts:186-201`; `.github/workflows/deploy.yml:172` (`TRUST_PROXY=1`); `infra/go-edge/src/index.ts:25-31`; `infra/pplforms-edge/src/index.ts:81-87`; `deploy/GO-LIVE-CHECKLIST.md:327-339`
- **Code:**
  ```ts
  trustProxy: env.trustProxy,                       // production: the number 1
  const headers = new Headers(request.headers);     // both Workers copy every inbound header
  headers.set('x-forwarded-host', originalHost);
  ```
- **Problem (two parts):**
  1. Requests through the `go.pplcrm.com` and `*.pplforms.com` Workers pass client → Cloudflare → Worker → Container Apps ingress → backend. The backend trusts one hop and never reads `CF-Connecting-IP`. Either the backend sees a Cloudflare address shared by many users (so shared limits such as 5 form submissions per minute and 5 join starts per 15 minutes apply to everyone together), or a direct caller of `api.pplcrm.com` can choose the address the backend sees. The go-live checklist lists this as an unmeasured open item.
  2. `npm audit --omit=dev` (run 2026-12-17) reports advisories against the installed `fastify` 5.8.5, fixed by 5.12.10 without a major-version change. GHSA-3m5p-2c4r-xxw2 applies to versions 5.8.3 to 5.12.0 when `trustProxy` is a hop count, which is the production setting; per the advisory it allows `X-Forwarded-*` spoofing when the origin can be reached without passing the trusted proxy. GHSA-p68q-wchp-6fh7 (authentication bypass through prefixed not-found handlers) does not apply: the backend has no `setNotFoundHandler`. `@fastify/busboy` 3.2.0, used by the multipart upload plugin, has two denial-of-service advisories.
- **Conditions:** Part 1 depends on whether Container Apps ingress appends the peer address to `X-Forwarded-For` and on whether `api.pplcrm.com` is proxied by Cloudflare.
- **Consequences:** Either legitimate users block each other (a room of volunteers, or everyone submitting a tenant's form), or every per-IP limit listed in this review can be bypassed.
- **Recommended solution:** Upgrade Fastify to 5.12.10 or later and refresh `@fastify/multipart`. Log `req.ip`, `x-forwarded-for` and `cf-connecting-ip` for one request through each Worker and one direct request. Then have the Workers send the client address in a header authenticated by a shared secret, or set `trustProxy` to Cloudflare's address ranges and read `CF-Connecting-IP`.
- **Regression test:** A Fastify `inject` test with forged `X-Forwarded-For` and `CF-Connecting-IP` asserts `req.ip` is the peer; with the authenticated header, asserts it is the client.
- **Effort:** S for the upgrade, M for the client-address design · **Benefit:** Makes every per-IP limit mean what its comment says · **Risk of the change:** A Fastify minor upgrade across four minor versions needs the full test suite.

#### DB-1 — Row-level security prevents the email lookup index and the text-search indexes from being used

- **Severity:** High (performance at scale) · **Confidence:** High · **Class:** Confirmed on the local development database (reproduced by lead) · **Category:** Indexes / row-level security
- **Location:** `apps/backend/src/app/_migrations/schema.sql:11581` (policy), `:7109` (`idx_persons_tenant_email_lookup`), `:7148` onward (trigram indexes); queries at `modules/persons/repositories/persons.repo.ts:799, 818`, `lib/base.repo.ts:575-632, 716-741`, `modules/zapier/zapier-inbound.route.ts:170-350`, `modules/workflows/automation-consent.ts:55`
- **Evidence (plain `EXPLAIN` on the local `pplcrm` database, 2,017 persons, read-only):**
  ```text
  -- as the table owner
  Index Scan using idx_persons_tenant_email_lookup
    Index Cond: ((tenant_id = 8) AND (lower(email) = 'a@b.com'::text))
  -- as pplcrm_app with app.tenant_id set (the production runtime role)
  Bitmap Index Scan on idx_persons_tenant_email_lookup
    Index Cond: (tenant_id = 8)
  Filter: (<policy>) AND (lower(email) = 'a@b.com'::text)
  ```
  The same run showed `last_name ILIKE '%smi%'` using `idx_persons_trgm_last_name` as owner and a plain tenant scan as `pplcrm_app`. `pg_proc.proleakproof` is false for `lower` and `texticlike`, true for `texteq` and `int8eq`. A plain `email = '...'` comparison keeps its index condition under the policy.
- **Problem:** Postgres does not let a function or operator that is not marked leak-proof run before a row-level security condition, so such expressions cannot be index conditions for the runtime role. `lower()` and `ILIKE` are not leak-proof, and Azure does not provide the superuser needed to change that.
- **Conditions:** Every email lookup by `lower(email)` and every contains-search on persons, households and companies, for every tenant. The cost becomes noticeable as tenants grow past tens of thousands of persons.
- **Consequences:** Each lookup reads all of the tenant's rows. The import path looks up emails in chunks, so a 100,000-row import into a 100,000-person tenant performs roughly 1,000 whole-tenant scans. The eight trigram indexes are maintained on every write and never used by the runtime role. Local plans at this size are not production timings.
- **Recommended solution:** Store emails lower-cased in a column compared with `=` (a generated `email_lc` column, or lower-case at write time, which the code already mostly does) and index `(tenant_id, email_lc)`. Use range predicates for prefix search. For contains-search, either drop the unused trigram indexes or decide deliberately to exempt reads on those three tables from the policy.
- **Regression test:** An integration test that switches to `pplcrm_app`, sets the tenant, runs `EXPLAIN` on the email lookup and asserts the email comparison appears under `Index Cond`.
- **Effort:** M · **Benefit:** Email lookups and imports stop scaling with tenant size; fewer indexes to maintain · **Risk of the change:** A backfill migration on `persons`; exempting tables from the policy would weaken the backstop and is a decision for the owner.

#### DATA-1 — The persons list computes seven activity statistics for every matching person before sorting and paging

- **Severity:** High (suspected) · **Confidence:** Medium (query shape verified by lead; no timing measured) · **Class:** Probable · **Category:** Query cost
- **Location:** `apps/backend/src/app/modules/persons/repositories/persons.repo.ts:337, 374-379, 581, 648-716`; `lib/engagement-stats.ts:84-165`
- **Code:**
  ```ts
  const dataIncludesStats = !isFullScan || needsStats;
  .$if(includeStats, (qb2) => qb2.leftJoinLateral((eb) => personStatsLateral(eb, campaignId), (join) => join.onTrue()))
  .groupBy([ 'persons.id', ..., 'pstats.last_donation_days', 'pstats.donation_total_year', ... ])
  .offset(page.offset).limit(page.limit)
  ```
- **Problem:** For every normal page the statistics sub-queries are joined before the `GROUP BY`, sort and `LIMIT`, and their outputs are grouping columns. The database must therefore compute them for every person that passes the filters, not only for the page returned.
- **Conditions:** Opening or sorting the people list, or searching, in a tenant with tens of thousands of persons. Without a sort the planner may stop early, which can hide the cost until a column header is clicked.
- **Consequences:** Estimated at seven index probes per matching person per page load: about 700,000 for a 100,000-person tenant to return 25 rows, on one virtual core shared by all tenants.
- **Recommended solution:** Query the page of ids first (filters, sort, limit) without the statistics, then fetch the statistics for those ids only. Keep the statistics inside the filter query only when a rule references one.
- **Regression test:** With 20,000 seeded persons, `EXPLAIN ANALYZE` shows the statistics sub-plans executed at most `limit` times when no rule references them.
- **Effort:** M · **Benefit:** List latency independent of tenant size for the common case · **Risk of the change:** Sorting by a statistics column still needs the full computation; keep that path. This finding is separate from the accepted item about the count query carrying tag and company joins.

#### DB-4 — No statement, lock or idle-transaction timeout, and no cap on the number of filter rules

- **Severity:** High · **Confidence:** High that the guards are absent in the repository; server-side settings not visible · **Class:** Confirmed absent (verified by lead) · **Category:** Availability / denial of service
- **Location:** `apps/backend/src/app/lib/base.repo.ts:81-87`; `apps/backend/scripts/setup-db-roles.sql`; `infra/azure/main.bicep`; `libs/common/src/lib/schemas/core.schema.ts:40-51, 137-165`; `modules/lists/controller.ts:141-158`; `apps/backend/src/app/migrations/run-migrations.ts:38`
- **Code:**
  ```ts
  pool: new Pool({ ...env.db, max: env.dbPoolMax, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000, ... })
  rules: z.array(queryBuilderNodeSchema),      // no .max()
  value: z.unknown().optional(),
  searchStr: z.string().optional(),             // no .max()
  ```
- **Problem:** Nothing bounds how long a query may run, how long DDL may wait for a lock, or how long a transaction may stay open. The only occurrences of `statement_timeout` in the repository are in the schema dump header, set to 0. Separately, the advanced-filter schema limits nesting depth but not the number of rules or the length of values.
- **Conditions:** Any slow query; or one request to `persons.getAll` (available to viewers) carrying thousands of "contains" rules; or the same definition saved as a smart list, which the list refresh job then re-runs in batches.
- **Consequences:** One statement can hold the single database core for minutes; each such statement occupies one of 12 pool connections; other requests then fail after the 5-second connection wait. A 15-minute job limit does not cancel the Postgres statement. During a deploy, a migration waiting for a lock makes every later query on that table wait behind it.
- **Recommended solution:** Set `statement_timeout` (about 30 s) and `idle_in_transaction_session_timeout` (about 60 s) for the runtime role, with `SET LOCAL` overrides in long job handlers; set `lock_timeout` (about 5 s) on the migration connection; cap rules (for example 50), value length and `searchStr` length in the shared schema and in `buildGroupExpression`. Enable `pg_stat_statements` and `log_min_duration_statement` in `main.bicep` so slow queries become visible.
- **Regression test:** The schema rejects 51 rules; a repository test with a 100 ms timeout and `pg_sleep` surfaces a clean error; a migration test with a held lock fails fast.
- **Effort:** S · **Benefit:** Bounds the damage of every query-cost finding in this review · **Risk of the change:** A legitimate long query (export, large list refresh) is cancelled unless its handler raises the limit; test those paths.

### 3.3 Medium

Each block gives: where; the problem with its evidence; when it occurs; the consequence; the fix and what the fix risks; the regression test, effort and benefit.

#### Request path and platform

**PLAT-1 — tRPC request batching is enabled with no size limit although the frontend never batches** · Confirmed (verified by lead) · API / amplification

- **Where:** `apps/backend/src/fastify.server.ts:113-119`; frontend link in `apps/frontend/src/app/services/api/trpc-service.ts:126` (`httpLink`).
- **Problem:** `fastifyTRPCPlugin` is registered without `allowBatching` or `maxBatchSize`. tRPC 11.36.6 defaults to batching on and "unlimited". The only bound is the 1,024-character path parameter, which allows roughly 80 to 140 procedure names in one URL. tRPC runs the calls of a batch concurrently.
- **When:** A hand-written request such as `POST /auth.signIn,auth.signIn,...?batch=1`.
- **Consequence:** One HTTP request starts on the order of 100 procedure calls at once against a 12-connection pool, each running the two authentication queries. Any edge or per-request limit counts it as one request. For sign-in, each call starts a password hash before the in-memory counter can refuse the later ones.
- **Fix:** `trpcOptions: { ..., allowBatching: false }`. **Risk:** none while the client uses `httpLink`; if batching is wanted later for INFRA-4, set `maxBatchSize` to match the client's `maxItems`.
- **Test:** A request with `?batch=1` and two paths returns 400. **Effort:** S. **Benefit:** removes a 100× amplification for one line.

**PLAT-4 — Signed-in users have no general request limit** · Confirmed (verified by lead) · Cost / availability

- **Where:** `apps/backend/src/trpc.ts:181-291`; rate-limit call sites are limited to `auth`, `settings`, `dashboard`, `exports`, `events`, `bug-reports`, `newsletters` and the public routes.
- **Problem:** Apart from a few procedures, authenticated tRPC calls are not rate limited per user or per tenant. Queries are available to viewers.
- **When:** A script holding any valid session calls an expensive query (people list with a sort, coverage report, tag counts, dashboard) in a loop.
- **Consequence:** One free-plan account can keep the shared database core busy. Combined with DB-4 nothing cancels the statements.
- **Fix:** A per-user token bucket in the `isAuthed` middleware (in memory is acceptable for a single replica; generous, for example 20 requests per second with bursts), plus tighter durable limits on the known expensive procedures. **Risk:** grid pages that fire many calls at once need the burst allowance.
- **Test:** The 201st call in 10 seconds from one session returns `TOO_MANY_REQUESTS`. **Effort:** S–M. **Benefit:** bounds every authenticated cost finding.

#### Authentication and authorization

**AUTH-2 — Changing the account email, turning off two-factor, and adding a passkey need no re-authentication; passkeys survive a password reset** · Confirmed code path; exploit conditional on a stolen access token · Sessions

- **Where:** `apps/backend/src/app/modules/auth/controller.ts:2008-2030, 2048, 1298-1355`; `auth/passkey.controller.ts` (`verifyRegistration`, `verifyAuthentication`).
- **Problem:** A valid 30-minute access token alone is enough for all three actions. The old address receives a notice with no undo link. `resetPassword` deletes sessions but not passkeys; only account deletion removes them.
- **When:** An access token is taken through cross-site scripting or a browser extension.
- **Consequence:** A short-lived token theft becomes lasting control of the account, and the victim's normal recovery (password reset, "sign out other devices") does not remove an attacker's passkey.
- **Fix:** Require the current password or a fresh passkey assertion for these actions; include a signed single-use undo link in the notice to the old address; delete passkeys on password reset. **Risk:** more prompts for users; needs a frontend change.
- **Test:** An email change without the password returns `FORBIDDEN`; a passkey registered before `resetPassword` no longer signs in. **Effort:** M.

**AUTH-4 — Unauthenticated sign-in, sign-up and password reset cost CPU, memory and database work, behind in-memory per-IP limits only** · Confirmed mechanics, probable impact · Cost / availability (merges PUB-7 and INFRA-13)

- **Where:** `apps/backend/src/app/lib/password-hash.ts:3-7` (argon2id, 64 MiB, 4 lanes); `auth/trpc.router.ts:60-95, 225-263`; `auth/controller.ts:1298-1306, 1780-1930`; `lib/jobs/handlers/demo.handlers.ts`; container size per `deploy/GO-LIVE-CHECKLIST.md:32` (0.5 CPU, 1 GiB).
- **Problem:** Each sign-in attempt, including for unknown emails, runs a full hash. `resetPassword` runs the breached-password lookup and a hash before checking the code. `signUp` creates a tenant with a full demo dataset in one transaction before approval, sends a verification email to the typed address and an email to operations. There is no CAPTCHA. Concurrent hashing is not capped. `resendVerificationEmail` keys its per-email limit on the address as typed, so changing letter case bypasses it; `signUp` validates the email only as a string of at most 100 characters.
- **When:** A burst of sign-ins, or anyone rotating addresses (see PLAT-2).
- **Consequence:** Four concurrent hashes use 256 MiB outside the JavaScript heap on a 1 GiB container that also serves every request and job; an out-of-memory kill takes in-flight jobs with it. Each sign-up adds a workspace of demo rows.
- **Fix:** A semaphore of 2 around hashing; Cloudflare Turnstile on sign-up; validate the code before hashing in `resetPassword` and add the 8-character minimum there (today a shorter reset password locks the user out because sign-in requires 8); lower-case the resend key; seed demo data after approval. **Risk:** queued sign-ins under load wait longer.
- **Test:** 50 concurrent bad-code `resetPassword` calls perform no hash and no external lookup. **Effort:** M.

**AUTH-5 — Any Admin can schedule deletion of the workspace or pause it** · Confirmed · Authorization

- **Where:** `auth/trpc.router.ts:130-144`; `auth/controller.ts:1115-1139, 1436-1491`.
- **Problem:** `scheduleTenantDeletion` (24 hours out) and `pauseTenant` are open to Admins with no re-authentication; both delete every session in the tenant; only the Owner is emailed. Admins are otherwise barred from acting against Owners.
- **Consequence:** A compromised or hostile Admin account can destroy the workspace if the Owner misses one email.
- **Fix:** Owner only, with a password or passkey step; or notify all Admins and Owners. **Risk:** none identified.
- **Test:** An Admin calling `scheduleTenantDeletion` gets `FORBIDDEN`. **Effort:** S.

**AUTH-6 — Suspending a tenant does not end its sessions, and passkey sign-in ignores suspension** · Confirmed · Sessions

- **Where:** `modules/newsletters/send-guards.ts:493-501`; `apps/backend/src/trpc.ts:181-291`; `auth/passkey.controller.ts` (`verifyAuthentication`).
- **Problem:** `suspendTenant` sets `suspended_at` and its comment says it blocks sign-in, but it deletes no sessions and the request middleware does not read tenant status. Password and two-factor sign-in refuse suspended tenants; passkey sign-in checks approval only.
- **Consequence:** A tenant suspended for abuse keeps full access for up to 30 days through existing sessions, and indefinitely through a passkey.
- **Fix:** Delete the tenant's sessions in `suspendTenant`; move the suspension check into the shared `assertTenantApprovedForSignIn`. **Risk:** none.
- **Test:** After `suspendTenant`, `renewAuthToken` fails and passkey sign-in returns `FORBIDDEN`. **Effort:** S.

#### Unauthenticated endpoints

**PUB-3 — A volunteer's typed first name is inserted unescaped into the email sent to all admins** · Confirmed (verified by lead) · Injection into signed mail

- **Where:** `modules/companion-access/controller.ts:1278-1318`; the same pattern at `lib/jobs/handlers/donor-portal.handlers.ts:68`.
- **Problem:** `` html: `<h2>Volunteer waiting for approval</h2><p>${volunteerName} verified ...` `` uses the raw `first_name` from the anonymous join request (up to 100 characters), not the escaping `html` template used elsewhere.
- **Consequence:** Every Admin and Owner receives a pplCRM-branded, DKIM-signed email containing a link chosen by an anonymous person.
- **Fix:** Use the escaping template for both sites; strip `<`, `>` and URLs from names used in SMS. **Risk:** none.
- **Test:** Join with first name `<a href=x>y</a>`; the queued job HTML contains `&lt;a`. **Effort:** S.

**PUB-4 — Event RSVP and volunteer sign-up accept unvalidated bodies and have only an in-memory limit** · Confirmed · Abuse / email volume

- **Where:** `modules/events/controller.ts:624-857`; `modules/volunteer-events/controller.ts:618-935`; routes `events-public.route.ts:72`, `volunteer-events-public.route.ts:83`.
- **Problem:** The body is a `Record<string, string>` with no schema; the email is only checked for being non-empty; the only limit is 5 per minute per address in memory. One anonymous request creates a person, sends a confirmation and later a reminder to the typed address, and appends up to about 1 MiB of notes to an existing person. The web-form path removed that append deliberately.
- **Consequence:** Mail to arbitrary addresses from the tenant's sender (two per request), reputation damage, and unbounded note growth on a known person's record.
- **Fix:** Reuse the form payload schema, `emailSchema` and the durable per-tenant-per-address limiter from the web-form controller; drop the notes append. **Risk:** none.
- **Test:** Email `x` returns 400; the 31st request in an hour from one address returns 429. **Effort:** S–M.

**PUB-5 — Public forms have no bot protection beyond a hidden field, and each submission emails the typed address** · Confirmed · Abuse (merges PUB-6)

- **Where:** `modules/web-forms/controller.ts:307-400, 618-663, 957-975`; `lib/jobs/handlers/notifications.handlers.ts:341`; `lib/gis/geocode-queue.ts:42-102`.
- **Problem:** Limits are 5 per minute per address in memory and 30 per hour per tenant and address in the database. There is no CAPTCHA anywhere in the repository and no limit per recipient or per tenant per day. On Movement-plan tenants each new address also queues a paid geocoding request.
- **Consequence:** A script rotating addresses sends unlimited "thank you" mail to a victim from the tenant's sender, fills `form_submissions`, and on Movement tenants drives geocoding spend up to the per-tenant schedule of 25,000 per day.
- **Fix:** Cloudflare Turnstile on public forms (the Workers already sit in front); a durable limit per recipient address; a per-tenant daily submission ceiling; geocode form-created households only up to a small daily number. **Risk:** Turnstile adds a client dependency to public pages.
- **Test:** The fourth submission for one email in a day sends no confirmation; beyond the cap a submission creates no geocode job. **Effort:** M.

**PUB-8 — The join-start limit of 5 per 15 minutes per address blocks a real launch event** · Confirmed · Availability

- **Where:** `modules/companion-access/controller.ts:76-77, 523`.
- **Problem and consequence:** A room of volunteers on one Wi-Fi network shares one address (and see PLAT-2), so only five can join per 15 minutes, with a message that does not explain why.
- **Fix:** Key on code plus address with a higher allowance (about 30) and rely on the per-code and per-destination limits from PUB-2. **Risk:** none once PUB-2 is in place.
- **Test:** Six join starts from one address for one code within 15 minutes succeed. **Effort:** S.

**PUB-10 — Zapier hook subscriptions are unlimited and delivered one at a time with a 15-second timeout each** · Confirmed · Worker capacity

- **Where:** `modules/zapier/zapier.service.ts:86-100, 117-147`; `zapier-inbound.route.ts:289`.
- **Problem:** No per-tenant subscription count; `fireTrigger` posts to each hook in turn; failed hooks are never disabled.
- **Consequence:** A tenant with many dead hook URLs makes each person event hold one of four job slots for minutes, delaying every tenant's jobs.
- **Fix:** Cap subscriptions per tenant (about 20), deliver in parallel within a time budget, disable a hook after repeated failures. **Risk:** none.
- **Test:** The 21st subscribe returns 400. **Effort:** S–M.

#### Background jobs

**JOB-2 — The job-claim query reads past every pending job dated in the future** · Probable · Queue cost (merges DB-6)

- **Where:** `lib/jobs/job-claim.ts:52-76`; `schema.sql:6094` (`idx_background_jobs_claim (priority DESC, id) WHERE status = 'pending'`).
- **Problem:** The claim filters on `run_at <= now()` and on tenants below their in-flight cap, but neither column is in the index, so the query visits future-dated rows and rows of capped tenants before finding a runnable one. Geocoding deliberately pre-inserts up to tens of thousands of future-dated rows.
- **When:** After a large Movement-plan household import, or while one tenant has a large backlog.
- **Consequence:** Each claim and each watchdog check reads the whole future backlog; with four slots polling every 30 seconds this is continuous load on the single database core.
- **Fix:** Index `(priority DESC, run_at, id) WHERE status = 'pending'` and order by the same; or release each day's geocode slice from a daily cron in place of pre-inserting. **Risk:** changes claim order within a priority from id to due time.
- **Test:** With 100,000 future-dated rows and one due row, `EXPLAIN ANALYZE` of the claim reads a small bounded number of rows. **Effort:** S.

**JOB-4 — Geocode jobs give up after about 90 seconds of Google errors and leave households marked pending** · Confirmed · Retry policy

- **Where:** `lib/jobs/worker.ts:317-330`; `lib/gis/geocode-address.ts:63-67`.
- **Problem:** Non-mail jobs get three attempts at +30 s and +60 s. Any Google status other than `OK` or `ZERO_RESULTS` throws. The permanent-failure path does nothing for this job type, and each failed attempt is sent to Sentry.
- **When:** A short Google outage or quota error during a day of scheduled geocoding.
- **Consequence:** Thousands of households never get located unless their address is edited, and up to three Sentry events per job.
- **Fix:** Longer backoff and more attempts for external-API job types; mark the household `failed` on permanent failure; a bounded daily re-queue of transient failures; sample Sentry per job type. **Risk:** none.
- **Test:** A provider that always throws ends with the household `failed` and a bounded number of captured events. **Effort:** M.

**JOB-5 — Nothing in the database prevents two active automation enrolments for the same person** · Confirmed · Race / duplicate email

- **Where:** `modules/workflows/controller.ts:359-374`; `schema.sql:7676` (non-unique index).
- **Problem:** "Already enrolled" is a select followed by an insert with no unique index behind it; four job slots and HTTP requests run concurrently.
- **Consequence:** Two enrolments each run the whole sequence, so the person receives every automation email twice.
- **Fix:** A partial unique index on `(workflow_id, person_id) WHERE status = 'active'` and `ON CONFLICT DO NOTHING`. **Risk:** the migration fails if duplicates already exist; check first.
- **Test:** Ten concurrent `enrollPerson` calls leave one active row. **Effort:** S.

**JOB-6 — When a tenant hits its send allowance, every waiting enrolment is re-evaluated individually every hour** · Probable · Worker cost and fairness

- **Where:** `lib/jobs/handlers/workflows.handlers.ts:256-270, 308-309, 925-928`.
- **Problem:** Each blocked enrolment is deferred one hour after a full transaction of about 12 queries; the tenant-level state is not remembered within a run; a full batch re-queues the system job with no delay, and that job has no tenant so the per-tenant cap does not apply to it.
- **Consequence:** With 100,000 enrolments waiting, on the order of a million queries per hour and one job slot held continuously.
- **Fix:** On the first tenant-level deferral in a run, defer all of that tenant's due enrolments in one update and skip the tenant for the rest of the run. **Risk:** none.
- **Test:** 1,000 due enrolments for a capped tenant cause fewer than 20 queries. **Effort:** S–M.

**JOB-7 — A mailbox whose token was revoked is retried every 10 minutes indefinitely** · Confirmed · Retry noise (merges MAIL-11)

- **Where:** `modules/google-sync/google-oauth.service.ts:193-199`; `lib/jobs/handlers/sync.handlers.ts:81-110`; `lib/jobs/worker.ts:281-290, 423-445`.
- **Problem:** A failed refresh is treated like any error: three attempts, a Sentry event each, then permanent failure; the scheduler enqueues the mailbox again at the next tick. Nothing records that the user must reconnect.
- **Consequence:** About 430 failed attempts and Sentry events per day per dead mailbox, and about 4,000 failed job rows kept for 30 days. The user sees a generic failure, not a reconnect prompt.
- **Fix:** On a refresh failure set a needs-reconnect flag on the token row, stop scheduling it, and do not rethrow. **Risk:** none.
- **Test:** After one failed refresh the next scheduler run enqueues nothing for that mailbox. **Effort:** S.

**JOB-8 — One tenant can occupy three of the four job slots, and password-reset mail has no priority** · Conditional (needs a long job in the fourth slot) · Fairness

- **Where:** `lib/jobs/worker.ts:19, 210`; `lib/jobs/job-claim.ts:38-51`.
- **Problem:** `RESERVED_SLOTS = 1`. Priority exists but only import continuations use it. Several job types may run for 60 minutes.
- **Consequence:** When the fourth slot runs a long job, other tenants' verification and reset emails wait, and the watchdog job can miss its heartbeat window and page a false "worker stale".
- **Fix:** Give transactional mail and the watchdog a higher priority; consider one slot that only takes priority jobs. **Risk:** none.
- **Test:** With three slots busy for one tenant and one on a long job, a priority mail job starts within seconds. **Effort:** M.

#### Email

**MAIL-4 — The SendGrid event webhook recomputes whole-newsletter totals on every request before replying** · Probable · Scaling

- **Where:** `modules/newsletters/routes/newsletters-webhook.route.ts:205-355`; `modules/newsletters/send-guards.ts:510-550`.
- **Problem:** Each event is inserted separately; every event type is stored; after the inserts each request runs three scans over all events of the newsletter (distinct counts, top links, tripwire) before returning 200.
- **When:** A large send: about 300 batches of 1,000 events for 100,000 recipients.
- **Consequence:** Estimated up to 100 million row visits for one large send; replies may exceed SendGrid's timeout, which causes redelivery and more work.
- **Fix:** One multi-row insert with `ON CONFLICT DO NOTHING`; reply; recompute totals at most once per newsletter per interval in a job; do not store `processed`, `delivered` and `deferred` rows individually. **Risk:** totals shown in the report lag by the interval.
- **Test:** A 1,000-event batch issues a constant number of queries. **Effort:** M.

**MAIL-5 — SendGrid batches over 1 MiB are refused, and a failed event insert still returns 200** · Conditional on batch size · Data loss

- **Where:** `apps/backend/src/fastify.server.ts:53`; `newsletters-webhook.route.ts:272-274`.
- **Problem:** The global body limit applies to the webhook route. A per-event insert error is caught and logged and the route still answers 200, so SendGrid does not redeliver.
- **Consequence:** Bounce, complaint and unsubscribe events can be lost, which hides them from the suppression list and the tripwires.
- **Fix:** A route-level body limit of about 5 MiB; return 5xx when any insert failed (the unique event id makes redelivery safe). **Risk:** none.
- **Test:** A 2 MiB payload is accepted; a forced insert error returns 500. **Effort:** S.

**MAIL-6 — Mailbox sync moves its checkpoint past messages that failed to import** · Confirmed · Silent data loss

- **Where:** `modules/google-sync/google-sync.service.ts:158-178`; `modules/ms-sync/ms-sync.service.ts` (per-message catch, then `saveDeltaLink` at about `:292`).
- **Problem:** A per-message failure is logged and the folder's checkpoint is still advanced.
- **Consequence:** A message that failed once (rate limit, transient storage error) is never fetched again and is missing from the inbox with no visible error.
- **Fix:** Do not advance a folder's checkpoint if any message in it failed, or queue the failed ids for retry. **Risk:** a permanently bad message would block the folder; cap the retries per message.
- **Test:** One message fetch throws; the checkpoint is unchanged. **Effort:** S.

**MAIL-7 — Mailbox import deduplication has no index, treats wildcard characters in a Message-ID as wildcards, and has no uniqueness** · Confirmed (query shape verified by lead) · Performance and correctness (merges DB-2)

- **Where:** `modules/emails/services/email-ingester.service.ts:242, 385-392, 410-421`; `schema.sql:6556-6661` (no index contains `emails.preview` or a message id).
- **Problem:** Every imported message looks up `preview = <key>` within the tenant and campaign with no index on `preview`. Every new message also runs `` raw_headers LIKE `%Message-ID: ${id}%` `` across the tenant's header rows, with `%` and `_` in the sender-controlled id not escaped. Nothing is unique on (tenant, campaign, key), and the sync queued after sending mail is not deduplicated against a running sync.
- **Consequence:** Cost per imported message grows with the size of the stored mailbox; mailboxes are never pruned while attached. A crafted Message-ID can match another stored message and cause the new one to be dropped. Two overlapping syncs can import a message twice.
- **Fix:** Store the message id in an indexed column and compare with `=`; a unique partial index on (tenant, campaign, key) with `ON CONFLICT DO NOTHING`; deduplicate the post-send sync like the scheduled one. **Risk:** a backfill migration over `email_headers`.
- **Test:** Two concurrent imports of one message give one row; a Message-ID of `<%>` matches nothing else. **Effort:** M.

**MAIL-8 — Automation emails skip the HTML cleaner and the content check, and merge values are not escaped** · Confirmed · Abuse and injection

- **Where:** `lib/jobs/handlers/workflows.handlers.ts:836-842, 964-975`; `lib/jobs/handlers/automation-mail.handlers.ts:187-196`.
- **Problem:** Newsletters pass through `renderNewsletterHtml` and the preflight score gate; automation step HTML passes through neither, and `{{first_name}}` and `{{last_name}}` are substituted raw. Public forms can write `first_name` for a new person.
- **Consequence:** A paid tenant can send content that the newsletter gate would block; a submitter can inject markup into mail sent to themselves from the tenant's verified domain.
- **Fix:** Use the same renderer and escaping at enqueue; run the content check when a step is saved. **Risk:** existing automation HTML may render differently after cleaning.
- **Test:** A first name of `<img src=x>` is escaped; `<script>` in step content is removed. **Effort:** M.

**MAIL-9 — The AI content check on the send path is not rate limited and reads only the first 8,000 characters** · Confirmed · Cost

- **Where:** `modules/newsletters/preflight.service.ts:94-155`.
- **Problem:** The interactive check is limited to 30 per hour per tenant; the check inside `newsletters.send` passes `rateLimitAi: false` and calls the AI on any content-hash miss.
- **Cost mechanics:** one paid call per `send` with changed content; unbounded; a single tenant user can loop `update` then `send`.
- **Consequence:** Open-ended AI spend, and content placed after character 8,000 is not reviewed.
- **Fix:** A durable limit (for example 10 per hour per tenant) on the send-time path; review the head and tail of long content. **Risk:** a tenant editing and re-sending many times in an hour is told to wait.
- **Test:** The 11th distinct-content `send` in an hour returns 429 before any AI call. **Effort:** S.

**MAIL-10 — Bounces and complaints on the Postmark path only add suppressions; nothing pauses a tenant** · Probable · Shared sender reputation

- **Where:** `modules/mail/routes/postmark-webhook.route.ts:38-79`.
- **Problem:** Form auto-replies and event confirmations go through the single pplCRM Postmark sender to addresses typed by anonymous visitors, capped at 200 per hour per tenant. There is no bounce or complaint tripwire on this path.
- **Consequence:** A spike across tenants could get the one Postmark account suspended, which would also stop password-reset mail for everyone.
- **Fix:** Count bounces and complaints per tenant from this webhook and pause that tenant's contact mail above a threshold, reusing `evaluateTripwires`. **Risk:** none.
- **Test:** More than 5% hard bounces over at least 20 sends pauses the tenant's contact mail. **Effort:** M.

#### Billing and donations

**PAY-4 — Disconnecting Stripe while monthly pledges are active leaves donors being charged with no record** · Confirmed · Lifecycle

- **Where:** `modules/donations/stripe-connect.ts:241-248`; `donations-webhook.route.ts` (tenant lookup).
- **Problem:** `disconnect()` deletes the connected-account id without checking pledges. Later events for that account cannot be mapped to a tenant and are acknowledged and skipped. Cancelling from the app then fails with "no Stripe account connected".
- **Fix:** Refuse to disconnect while any pledge is active or past due, or cancel the subscriptions first. **Risk:** none.
- **Test:** Disconnect with an active pledge is refused. **Effort:** S.

**PAY-5 — A partial refund changes neither the donation nor its official receipt** · Confirmed · Tax compliance

- **Where:** `lib/jobs/webhook-worker.ts:606-621`.
- **Problem:** Only full refunds reverse a gift; a partial refund logs a warning.
- **Consequence:** Totals and contribution limits are overstated and a receipt stands for money that was returned.
- **Fix:** Record the refunded amount, cancel the receipt and flag it for reissue on any refund. **Risk:** needs a schema change.
- **Test:** A 50% refund of a receipted gift cancels the receipt and marks it for reissue. **Effort:** M.

**PAY-6 — The staff confirmation page and the webhook both try to record a one-time donation; the loser fails permanently** · Probable · Noise

- **Where:** `modules/donations/controller.ts:800-843`; `lib/jobs/webhook-worker.ts:422-445`.
- **Problem:** `confirmDonation` checks for an existing row; the webhook branch does not, so the unique key on `stripe_session_id` makes the second writer throw three times and end as `failed`.
- **Consequence:** Data is correct, but each such gift produces a failed webhook row, Sentry events and an operations digest entry that hide real failures.
- **Fix:** Look up by session id first in the webhook branch, or treat the unique violation as success. **Risk:** none.
- **Test:** Confirm, then process the same checkout event; it ends `processed`. **Effort:** S.

**PAY-7 — The public donation form accepts any positive amount and has no CAPTCHA** · Confirmed · Card testing

- **Where:** `modules/web-forms/controller.ts:319-368, 505-527`; routes `/d/:slug`, `/submit/:slug`.
- **Problem:** `parseFloat(amountStr)` with only `<= 0` rejected: `"1e3"` and `"12abc"` parse, `0.001` rounds to zero cents after the person row is written, and small amounts suit card testers. Limits are the same as other public forms.
- **Consequence:** Unlimited Checkout Sessions on a tenant's connected account; dispute fees and account risk fall on the tenant.
- **Fix:** Strict decimal parsing with a server-side minimum and maximum; Turnstile; a per-tenant hourly ceiling on donation sessions. **Risk:** none.
- **Test:** `0.01`, `1e3` and `5abc` are rejected; the 31st session in an hour for one tenant is refused. **Effort:** M.

**PAY-8 — Feature gating reads the plan name but not the subscription status** · Conditional on Stripe's retry setting · Entitlement

- **Where:** `modules/billing/plan-gate.ts:42-56`; `billing/controller.ts:572-577`; `billing/subscription-sync.ts:129`.
- **Problem:** A tenant stored as a paid plan with status `unpaid` or `past_due` passes every gate except newsletter sending. `switchPlan` stores the higher plan before payment succeeds.
- **When:** Stripe is configured to mark subscriptions unpaid or leave them past due instead of cancelling.
- **Fix:** Treat `unpaid`, `canceled` and `incomplete_expired` as the free plan in the gate, or use `payment_behavior: 'error_if_incomplete'` on plan switches. **Risk:** tenants in a retry period lose features sooner; decide the grace rule.
- **Test:** A tenant stored as Grassroots and `unpaid` is refused a gated mutation. **Effort:** S.

**PAY-9 — A forwarded donor-portal link can raise or cancel a gift, and the donor is not told** · Confirmed · Design

- **Where:** `modules/donor-portal/controller.ts:309-540`.
- **Problem:** Amount change, card change and cancel send nothing to the donor; cancel notifies staff only. Links live 365 days.
- **Fix:** Email the donor on each of the three actions. **Risk:** none.
- **Test:** Changing the amount enqueues a donor email. **Effort:** S.

**PAY-11 — A stored Stripe event that fails three times in about 90 seconds is never retried** · Confirmed · Durability (merges JOB-12)

- **Where:** `lib/jobs/webhook-worker.ts:690-737`.
- **Problem:** Stripe has already received 200, so it will not redeliver; after three failures the row stays `failed`, visible only in the operations digest. No replay tool exists.
- **Consequence:** A database or Stripe interruption longer than 90 seconds can leave a paid checkout on the Free plan or a donation unrecorded until someone intervenes.
- **Fix:** About eight attempts with exponential backoff to an hour; an operator action that sets `failed` rows back to `pending`. **Risk:** none.
- **Test:** An event that fails four times then succeeds ends `processed`. **Effort:** S.

**PAY-12 — The mock-donation procedures have no mock-mode check and accept any number as the amount** · Confirmed (verified by lead) · Financial data integrity (merges AUTH-3)

- **Where:** `modules/donations/trpc.router.ts:113-135, 152-172`; `donations/controller.ts:845-890`; guard available at `lib/stripe-platform-client.ts:27`.
- **Problem:** `confirmMockDonation` and `confirmMockPledge` are ordinary authenticated procedures in production. `amountCents` is `z.number()`, so negative and fractional values pass. The billing mock helpers call `assertMockModeAllowed()`; these do not.
- **Consequence:** Any Editor on a plan with donations can write a "card" donation with a made-up Stripe session id, which then feeds totals, automations and receipts. Manual entry already exists, so the new capability is false provenance and unvalidated amounts.
- **Fix:** Call `assertMockModeAllowed()` in both; use `.int().positive().max(...)` on every amount input; add a database check `amount > 0`. **Risk:** none.
- **Test:** With mock mode off both calls fail and write nothing. **Effort:** S.

#### Database

**DB-3 — The connection pool has no error listener, so a Postgres restart stops the process** · Confirmed (verified by lead) · Reliability

- **Where:** `apps/backend/src/app/lib/base.repo.ts:76-98`; `apps/backend/src/shutdown.ts:52-59`.
- **Problem:** `pg` emits `error` on the pool when an idle connection is closed by the server. With no listener Node raises it as an uncaught exception, and the shutdown handler then drains and exits with code 1.
- **When:** Azure maintenance, a failover, or any server-side connection termination.
- **Consequence:** The single replica restarts during every database interruption, and jobs it could not hand back wait up to 30 minutes for stale-claim recovery.
- **Fix:** Create the pool in a variable, add `pool.on('error', ...)` that logs a warning, and enable `keepAlive`. **Risk:** none.
- **Test:** Terminate idle backends with `pg_terminate_backend` in a test; the process stays up and the next query succeeds. **Effort:** S.

**DB-5 — Row-level security allows every row when no tenant is set, and only authenticated tRPC sets one** · Confirmed · Defence in depth

- **Where:** `lib/tenant-context.ts`; `apps/backend/src/trpc.ts:196, 289`; `lib/base.repo.ts:92-97`; policies in `schema.sql`.
- **Problem:** Each policy passes when `app.tenant_id` is empty. `runWithTenant` is called only in the tRPC middleware. REST routes (public forms, companion, donor portal, Zapier, downloads) and all job handlers run without it, so for them the database enforces nothing and only hand-written filters apply. A lost async context in tRPC also becomes "all rows" silently.
- **Consequence:** The backstop is absent on the paths that handle anonymous, token-based input.
- **Fix:** Call `runWithTenant` once the token or API key resolves in each REST route and per tenant job in the worker; later, make the policy fail closed with an explicit bypass setting for the few cross-tenant paths. **Risk:** a job that legitimately reads across tenants would return nothing until given the bypass; roll out per job type.
- **Test:** With no context, a protected query returns zero rows (after the fail-closed change). **Effort:** M.

#### Core data modules

**DATA-3 — Tag usage counts are multiplied when a tag is on both people and households** · Confirmed (verified by lead) · Wrong numbers and cost

- **Where:** `modules/tags/repositories/tags.repo.ts:199-200, 242-243`.
- **Problem:** Two independent left joins (`map_peoples_tags`, `map_households_tags`) followed by plain `count()`. A tag on 100 people and 50 households yields 5,000 joined rows and both counts read 5,000.
- **Consequence:** Wrong audience sizes in the newsletter tag picker and the tags export; a tag on 100,000 people and 5,000 households builds a 500-million-row join.
- **Fix:** Per-tag correlated `count(*)` sub-selects, as `getAdminList` already does; no joins in the count query. **Risk:** none.
- **Test:** Tag 3 people and 2 households; counts are 3 and 2. **Effort:** S.

**DATA-4 — The lists page reads every membership row of every list on each load, twice** · Confirmed by reading · Query cost

- **Where:** `modules/lists/repositories/lists.repo.ts:32-33, 76, 101-102`.
- **Problem:** Both the data query and the count query join the full membership tables and use `COUNT(DISTINCT ...)`.
- **Consequence:** Ten lists of 100,000 members is about a million rows aggregated twice per page view.
- **Fix:** Correlated counts for the rows on the page; no membership join in the count query. **Risk:** none.
- **Test:** The count query's SQL contains no `map_lists_` join. **Effort:** S.

**DATA-5 — Merging two people copies the import file id, so deleting that import can delete the merged survivor** · Confirmed (verified by lead) · Data loss

- **Where:** `modules/persons/repositories/persons.repo.ts:1010-1022`; `modules/imports/controller.ts:191-214`.
- **Problem:** `file_id` is in the list of fields the survivor adopts when its own value is empty. Import deletion removes persons by `file_id`.
- **When:** Import a file, merge an imported row into an older person, then delete that import with "also delete people".
- **Consequence:** The older person is deleted with their tags, list memberships, form submissions and event registrations.
- **Fix:** Remove `file_id` from the merge field list. **Risk:** none.
- **Test:** After such a merge, deleting the import leaves the survivor. **Effort:** S.

**DATA-6 — The companies list ignores search and filters on the server** · Confirmed server-side; client-side filtering not checked · Correctness

- **Where:** `modules/companies/repositories/companies.repo.ts:54-72`.
- **Problem:** Only paging, sort and columns are applied; `searchStr`, `filterModel` and `advancedFilterModel` are dropped, and the count is the tenant total.
- **Consequence:** Search and filters do nothing, the count is wrong, and a "filtered" export contains every company.
- **Fix:** Apply search and filters in the repository through the shared helper. **Risk:** none.
- **Test:** `getAllWithCounts({ searchStr })` returns only matches and their count. **Effort:** S–M.

**DATA-7 — The nightly duplicate rebuild empties the duplicates table before it has the replacement rows** · Confirmed shape; failure conditional on very large duplicate sets · Correctness

- **Where:** `modules/persons/services/duplicate-maintenance.service.ts:24, 111, 290-296`.
- **Problem:** Delete, reads and inserts are not one transaction, and one lookup uses an unchunked `IN (...)` list that exceeds the 65,535-parameter limit for very large duplicate sets.
- **Consequence:** After a failure the Duplicates page shows nothing for that tenant until its data changes again.
- **Fix:** Build the rows first, then delete and insert in one transaction; use the existing chunk helper. **Risk:** none.
- **Test:** With a forced failure after the read, the previous rows remain. **Effort:** S.

**DATA-8 — People and household list pages have no stable row order** · Confirmed by reading · Paging correctness

- **Where:** `modules/persons/repositories/persons.repo.ts:701-716`; `modules/households/repositories/households.repo.ts:735-755`.
- **Problem:** With no sort there is no `ORDER BY`; with a sort there is no `id` tiebreaker (only the ids-only path has one). Paging is by `OFFSET`.
- **Consequence:** Moving between pages can repeat or skip rows, most visibly when many rows share a last name or city.
- **Fix:** Append the primary key as the final order term and use it as the default order. **Risk:** none.
- **Test:** 30 persons with one last name; three pages of 10 are disjoint and complete. **Effort:** S.

**DATA-9 — Bulk tagging runs automation and Zapier triggers one person at a time inside the request; bulk delete writes no activity entry** · Confirmed · Request cost and audit trail

- **Where:** `modules/persons/services/persons.service.ts:586-619`; `modules/persons/controller.ts` (`deleteMany`).
- **Problem:** Up to 2,000 ids per request, each with 2 to 10 sequential queries after the insert. The import path already moved the same work to chunked jobs.
- **Consequence:** 4,000 to 20,000 sequential queries in one HTTP request. Deleting 2,000 people leaves no `user_activity` row, while deleting one does.
- **Fix:** Enqueue the existing `trigger_tag_added` jobs in the same transaction as the tag insert; log one activity row per bulk delete. **Risk:** triggers fire a few seconds later.
- **Test:** `attachTagToMany` with 2,000 ids issues a bounded number of queries. **Effort:** S–M.

#### Canvassing, geography, events

**GEO-2 — The geocoding "daily budget" does not cap calls per day, and the job does not re-check the plan** · Confirmed (verified by lead) · Third-party spend

- **Where:** `lib/gis/geocode-queue.ts:48-102`; `lib/jobs/handlers/maintenance.handlers.ts:617-622`.
- **Problem:** New work is scheduled after the tenant's _pending_ geocode jobs at `GEOCODE_DAILY_BUDGET` (default 25,000) per day. Work already done today is not counted, so each import of up to 25,000 new addresses submitted after the previous one finishes runs immediately. There is no ceiling across tenants. The handler does not re-check the plan or tenant status when it runs.
- **Cost mechanics:** calls per day = (imports per day × up to 25,000 new addresses), bounded only by worker speed; a tenant that downgrades keeps its queued jobs; a single Movement-plan user can trigger it.
- **Fix:** Count actual calls per tenant per day in a small table incremented before each request and defer when over; add a platform-wide daily ceiling; re-check plan and status in the handler. **Risk:** large legitimate imports take more days to finish.
- **Test:** With a budget of N, the N+1th job in a day makes no request and is deferred; a downgraded tenant's job is skipped. **Effort:** M.

**GEO-4 — "Today", per-day and per-hour canvassing figures use UTC** · Confirmed · Wrong figures

- **Where:** `modules/canvassing/controller.ts:3525-3560`; `canvassing/repositories/turf-knocks.repo.ts:422-440`.
- **Problem:** `new Date(now.getFullYear(), now.getMonth(), now.getDate())` on a server set to UTC, and `DATE(knocked_at)`, `EXTRACT(HOUR FROM knocked_at)` in SQL. The live view correctly uses the tenant's local midnight, so screens disagree.
- **Consequence:** "Doors today" resets to zero at 7 or 8 pm Toronto time, during the evening canvass; the hourly chart is shifted by four to five hours.
- **Fix:** Use `localMidnightUtc` with the tenant time zone, and `knocked_at AT TIME ZONE $tz` in SQL. **Risk:** none.
- **Test:** At 23:30 UTC for America/Toronto, "today" includes knocks from 19:00 local. **Effort:** S.

**GEO-5 — Event confirmation and reminder emails print the start time in UTC with no zone label** · Confirmed · Wrong information to the public

- **Where:** `lib/jobs/handlers/notifications.handlers.ts:147-148, 279-280, 436-437, 523-524`.
- **Problem:** `new Date(event.start_time).toLocaleString()` on a UTC server.
- **Consequence:** A 7 pm Toronto event is shown as "12:00:00 AM" on the next day. The timing of the reminder itself is correct.
- **Fix:** `Intl.DateTimeFormat` with the tenant time zone, a fixed locale and the zone name. **Risk:** none.
- **Test:** A start of 00:00Z for America/Toronto renders as the previous evening with the zone name. **Effort:** S.

**GEO-6 — Cutting turfs a second time creates duplicate turfs for the same doors** · Confirmed · Data duplication

- **Where:** `modules/canvassing/controller.ts:1370-1384, 3419-3443`; `canvassing/repositories/turfs.repo.ts:291-299`.
- **Problem:** `cutTurfs` uses the whole list and does not exclude households already in a turf; only the refresh path does.
- **Consequence:** Two volunteers are sent to the same doors and door counts double.
- **Fix:** Subtract households already in a non-retired turf, or make re-cutting an explicit option. **Risk:** none.
- **Test:** A second cut of the same list reports no unassigned located doors. **Effort:** S.

**GEO-7 — Refreshing a turf that has no boundary map can pull every unassigned household into it** · Conditional (campaign with no map) · Unbounded payload

- **Where:** `modules/canvassing/controller.ts:3467-3489, 1921-2050`.
- **Problem:** The filter `d.boundaryName === turf.boundary_name` is true for null on both sides, and the 500-door target is not enforced on refresh. The companion payload has no size cap.
- **Consequence:** One turf with tens of thousands of doors; each volunteer phone then requests a payload of tens of megabytes every 60 seconds, built on the single event loop.
- **Fix:** Cap doors added per refresh at the target minus the current count; cap the companion payload. **Risk:** none.
- **Test:** A refresh adds at most (target − current) doors. **Effort:** S.

**GEO-8 — Turf progress is aggregated over every knock in the tenant on each read, and the live tab polls it every 30 seconds** · Suspected · Scaling

- **Where:** `canvassing/repositories/turf-knocks.repo.ts:120-137`; `canvassing/controller.ts:574, 739, 777-791`.
- **Problem:** `getProgressByTenant` groups all of the tenant's knocks with `COUNT(DISTINCT household_id)`; the live view also loads every knock row of the day into Node. The coverage join on `(turf_id, household_id)` has no matching index.
- **Consequence:** Estimated sub-second to a few seconds per call at 500,000 knocks on the current server, repeated per organizer every 30 seconds.
- **Fix:** Index `(tenant_id, turf_id, household_id)`; cache progress for 10 to 15 seconds per tenant; compute live totals in SQL. **Risk:** one more index on a write-heavy table during canvassing.
- **Test:** A load test; no cheap unit test. **Effort:** M.

**GEO-9 — Event capacity is checked then inserted with no lock; cancelled attendees cannot register again** · Confirmed · Race and bug

- **Where:** `modules/events/controller.ts:370-380, 683-693, 766-793`; `modules/volunteer-events/controller.ts:660-667, 755-768`.
- **Problem:** Count-then-insert without `FOR UPDATE` or a constraint, in the staff path outside any transaction. `volunteer_shifts` has no unique `(event_id, person_id)`. `event_registrations` is unique on (tenant, event, person) including cancelled rows, so re-registering after cancelling hits the unique index and returns a generic error.
- **Consequence:** Oversold events, volunteers counted twice, and people who cancelled unable to rejoin.
- **Fix:** Lock the event row before counting inside the transaction; add the unique index on shifts; reactivate a cancelled row on re-registration. **Risk:** the migration fails if duplicate shifts already exist.
- **Test:** N parallel RSVPs for capacity 1 produce one registration; cancel then register succeeds. **Effort:** M.

#### Infrastructure and operations

**INFRA-1 — The Postgres firewall admits every Azure address, and the go-live checklist lists two ISP ranges as well** · Confirmed for the bicep rule (verified by lead); the ISP ranges come from the checklist only · Network exposure

- **Where:** `infra/azure/main.bicep:72-75, 98-115`; `deploy/GO-LIVE-CHECKLIST.md:245-256`.
- **Problem:** `publicNetworkAccess: 'Enabled'` with rule `AllowAzureServices` (`0.0.0.0`–`0.0.0.0`), which admits any Azure customer's resources. The checklist describes further live rules for two /24 ranges, one of them carrier-grade NAT shared by many customers; these are not in bicep.
- **Consequence:** The database port is reachable from a very large set of machines; only TLS and the two role passwords protect it.
- **Fix:** Remove the `0.0.0.0` rule and the /24 rules; allow the Container App environment's outbound addresses; have the `migrate` job add and remove its runner address. **Risk:** a wrong rule set blocks the app or the migration; change it during a planned window.
- **Verify:** `az postgres flexible-server firewall-rule list` shows only the intended addresses and the next deploy's `migrate` job passes. **Effort:** M.

**INFRA-2 — The repository disagrees with itself about the pool size and the server connection limit, and a deploy briefly runs two processes** · Probable · Capacity

- **Where:** `.env.production.example:34` (`DB_POOL_MAX=20`); `apps/backend/src/env.ts:144-152` (default 12, comment says limit 35); `infra/azure/monitoring.bicep:52, 177-184` (alert at 40, description says about 50).
- **Problem:** Each process uses the pool plus two listener connections. During a rollout the old and new revision overlap. With a pool of 20 that is 44 connections; with 12 it is 28. If the real limit is 35, the alert threshold of 40 can never be reached.
- **Fix:** Read the live `DB_POOL_MAX` and `max_connections`; keep 2 × (pool + 2) under about 70% of the limit; set the alert to about 80% of the limit; correct the example and comments. **Risk:** none.
- **Verify:** Watch `active_connections` during one deploy. **Effort:** S.

**INFRA-3 — Request logs record full URLs, including query strings** · Confirmed from code (no log sample seen) · Privacy

- **Where:** `apps/backend/src/fastify.server.ts:33-36`; `apps/frontend/src/app/services/api/trpc-service.ts:126-128`; download routes in `apps/backend/src/app/routes.ts`.
- **Problem:** Fastify's own logger is a separate instance from `logger.ts` and has no redaction. Its default request log includes `req.url`. Every tRPC query is a GET with its input in the URL (search text, filters, email addresses), and file and export downloads carry their access token in the query string.
- **Consequence:** Download tokens and typed personal data are kept in Log Analytics for the workspace retention period. The Sentry configuration deliberately removes query strings; the logs do not.
- **Fix:** A request serializer that logs `url.split('?')[0]`; a lower log level for the health routes. **Risk:** less detail when debugging a specific request.
- **Test:** A request to `/api/exports/x?token=abc` produces a log line without `abc`. **Effort:** S.

**INFRA-4 — Every API call is preceded by a CORS preflight that browsers cache for only a few seconds** · Confirmed · Request volume

- **Where:** `apps/backend/src/fastify.server.ts:71`.
- **Problem:** `register(cors, { origin, credentials })` sets no `maxAge`. The app at `app.pplcrm.com` calls `api.pplcrm.com` with an `Authorization` header, which forces a preflight.
- **Consequence:** About twice the HTTP requests and log lines, and one extra round trip per call.
- **Fix:** `maxAge: 7200`. **Risk:** none.
- **Test:** A second call within two minutes sends no `OPTIONS`. **Effort:** S. **Benefit:** roughly halves request count to the API.

**INFRA-5 — The uptime Worker marks an outage as alerted even when both the text and the email failed to send** · Confirmed · Monitoring

- **Where:** `infra/uptime-edge/src/index.ts:189-193, 299-309`.
- **Problem:** `await notify(...)` is followed by `state.alerted = true` without looking at the result.
- **Consequence:** If Twilio and Postmark both fail during an outage, nobody is told and no retry happens.
- **Fix:** Set `alerted` only when at least one channel reports success; otherwise retry on the next run. **Risk:** none.
- **Test:** With both channels failing, `alerted` stays false. **Effort:** S.

**INFRA-6 — On the Cloudflare Workers free plan, a busy canvassing day can use the whole daily request allowance** · Conditional (free plan, large field day) · Capacity

- **Where:** `infra/go-edge/wrangler.toml`; `apps/companion/src/app/canvass/canvass-store.ts:438`; `canvass-list.ts:360`.
- **Problem:** Every `/api/*` call through `go.pplcrm.com` and `*.pplforms.com` is a Worker invocation. A canvassing volunteer makes about 120 per hour. 100 volunteers for 8 hours is 96,000, against a shared limit of 100,000 per day.
- **Consequence:** Past the limit the routes return a Cloudflare error and the companion app stops working, most likely on an election day.
- **Fix:** Move to the paid Workers plan before the first large field day, or lengthen polling when nothing changed. **Risk:** a recurring charge.
- **Verify:** Cloudflare analytics for daily Worker requests. **Effort:** S.

**INFRA-9 — No written rollback procedure; the image pull depends on a token that can expire; old images are never removed** · Confirmed (expiry conditional) · Operations

- **Where:** `.github/workflows/deploy.yml:101-109, 163-175`; `deploy/GO-LIVE-CHECKLIST.md:28`.
- **Problem:** The only rollback is a revert commit through the whole pipeline or a hand-typed `az containerapp update`. The Container App pulls a private image with a personal access token. No retention rule exists for image versions.
- **Fix:** A `workflow_dispatch` input that deploys a given commit's existing image; record the token's expiry date; keep the last N images. **Risk:** none.
- **Effort:** S.

**INFRA-10 — No spending limits or cost alerts are recorded, and Postgres CPU-credit exhaustion is not watched** · Confirmed for the repository; provider consoles not visible · Cost control

- **Where:** `infra/azure/monitoring.bicep`; `deploy/*.md`.
- **Problem:** No Azure budget resource; no recorded usage alert for Twilio, SendGrid, Google Maps or the AI provider. The database tier is burstable; when credits run out the CPU is throttled, and the existing alert on CPU percentage above 90 does not reliably fire in that state.
- **Fix:** An Azure budget in bicep with alerts at 50% and 100%; a `cpu_credits_remaining` alert; usage alerts in each provider console, noted in the checklist; restrict the browser Maps key by referrer (an unticked checklist item). **Risk:** none.
- **Effort:** S.

**INFRA-11 — Stored files have no soft delete or versioning, and no restore has been rehearsed** · Confirmed · Recovery

- **Where:** `infra/azure/main.bicep:118-143`; `deploy/PROD-CHECKLIST.md:314`.
- **Problem:** The storage account is `Standard_LRS` with no delete-retention policy. Postgres has 7-day point-in-time restore; files, email bodies and attachments have none. The restore-test item is unticked. The boundary map catalog exists only in a git-ignored local directory and in the production container.
- **Consequence:** A fault in a retention or deletion job removes files permanently.
- **Fix:** Enable 7-day blob soft delete; perform and document one database restore; keep a second copy of the boundary catalog. **Risk:** soft delete adds storage for deleted data for 7 days.
- **Effort:** S for soft delete, M for the rehearsal.

### 3.4 Low and Informational

One row per finding. "L" is Low, "I" is Informational. None of these was re-checked by the lead reviewer unless the row says so. Gaps in the numbering of any prefix are findings that were merged into another identifier.

#### Request path and dependencies

| ID     | Sev | Finding                                                                                                                                                                                                                                                                                                    | Where                                               | Fix                                                                                                                                         |
| ------ | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| PLAT-3 | L   | Every tRPC error, including expected ones (not signed in, validation, not found), is logged at error level with a stack trace, and its cause is logged again. A bot sending bad requests controls log volume. Verified by lead.                                                                            | `apps/backend/src/trpc.ts` (`errorFormatter`)       | Log 4xx codes at info or warn without the stack; keep error level for `INTERNAL_SERVER_ERROR`                                               |
| PLAT-5 | I   | Each pool checkout runs `set_config('app.tenant_id', ...)` first, so every query is two round trips. Authentication adds two queries (three for unassigned non-privileged users) per call. An idle CRM tab therefore costs about 190 queries per hour.                                                     | `lib/base.repo.ts:92-97`; `trpc.ts:181-291`         | Optional: skip `set_config` when the connection already holds the same tenant; cache the session and user row for a few seconds per process |
| PLAT-6 | L   | The in-memory limiter appends a timestamp for refused requests as well and re-filters the array on every hit, so a flood against one key grows that key's array without limit until the window passes.                                                                                                     | `lib/rate-limiter.ts`                               | Do not record refused hits, or cap the array at the limit                                                                                   |
| DEP-1  | L   | `npm audit --omit=dev` reports six further advisories besides Fastify and `@fastify/busboy` (PLAT-2): `ws`, `fast-xml-parser` (through `@azure/storage-blob`), `fast-uri`, `fast-copy`, `cross-spawn` (Windows only). CI has no audit step and the repository has no Dependabot or Renovate configuration. | `package-lock.json`; `.github/workflows/verify.yml` | `npm audit fix` for the non-major fixes; add a weekly audit job or Dependabot                                                               |

#### Authentication

| ID      | Sev | Finding                                                                                                                                                                                                             | Where                                   | Fix                                                                                                                     |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| AUTH-7  | L   | Token renewal creates the new session row without the IP address and user agent, so the "active sessions" list loses them after the first renewal.                                                                  | `auth/controller.ts:1238-1243`          | Carry both values forward                                                                                               |
| AUTH-8  | L   | Anyone who knows an email address can keep that account locked by repeating bad sign-ins.                                                                                                                           | `auth/signin-attempts.ts:48-54`         | Lock on (email, address) pairs with a higher global threshold, or require a CAPTCHA after N failures instead of locking |
| AUTH-9  | L   | When the last Owner deletes their own account, the oldest remaining account becomes Owner regardless of its role, which can promote a Viewer.                                                                       | `auth/controller.ts:837-879`            | Promote the oldest Admin; refuse if there is none                                                                       |
| AUTH-10 | L   | `cancelTenantDeletionByToken` passes buffers of different byte length to `timingSafeEqual` when the token contains multi-byte characters; this throws, returns 500 and reaches Sentry. The route has no rate limit. | `auth/controller.ts:531-546`            | Compare lengths first, or compare SHA-256 digests; add a limit                                                          |
| AUTH-11 | L   | Completing a pending email change restores `previous_role`, which can undo a demotion an Admin made in the meantime.                                                                                                | `auth/controller.ts:452-488, 2384-2392` | Do not write the role when completing an email change                                                                   |

#### Unauthenticated endpoints

| ID       | Sev | Finding                                                                                                                                                                                                   | Where                                                        | Fix                                                                                         |
| -------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| PUB-9    | L   | The durable limiter row is written before the companion token is validated, so requests with made-up tokens create database rows.                                                                         | `companion-access/controller.ts:238`                         | Validate the token first; use the in-memory limiter for unknown tokens                      |
| PUB-11   | L   | The outbound URL guard does not recognise IPv4-mapped IPv6 addresses written in hexadecimal or NAT64 forms, and the host is resolved again when the request is made.                                      | `lib/outbound-url-guard.ts:47-59`                            | Normalise through `net.BlockList`; connect to the address that was checked                  |
| PUB-12   | L   | Unsubscribe POSTs are limited to 30 per minute per address; a mailbox provider performing one-click unsubscribes for many recipients from one address could be refused.                                   | `newsletters/routes/unsubscribe.route.ts:140, 157`           | Key the limit on the token, not the address                                                 |
| PUB-13   | L   | An upload link stays valid for writes after the file is registered, which allows the blob to be replaced by a larger one after the quota check. Blobs whose registration never happens are never removed. | `files/controller.ts:96-125`; `lib/storage.service.ts:82-95` | Short write expiry; re-read the blob size at registration; a sweeper for unregistered blobs |
| INFRA-14 | L   | The `*.pplforms.com` Worker forwards any subdomain to the backend, including ones that belong to no tenant.                                                                                               | `infra/pplforms-edge/src/index.ts`                           | Answer 404 at the edge for unknown organisations (a short cached lookup)                    |

#### Background jobs

| ID     | Sev | Finding                                                                                                                                                                                                               | Where                                                                                      | Fix                                                                                           |
| ------ | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| JOB-9  | L   | The daily overdue-task job loads every overdue task of every tenant into memory and sends email with no per-user cap.                                                                                                 | `lib/jobs/handlers/notifications.handlers.ts:628-725`                                      | Page by tenant; one digest per user                                                           |
| JOB-10 | L   | At shutdown the job worker and the webhook worker are drained one after the other (15 s each) against a 25 s forced exit, and the webhook worker has no step that hands its rows back.                                | `apps/backend/src/main.ts:31-37`; `lib/jobs/webhook-worker.ts`                             | Drain both in parallel; release webhook rows as the job worker does                           |
| JOB-11 | L   | Automation email and SMS are sent at least once: a failure after the provider accepted the message causes a second send on retry.                                                                                     | `lib/jobs/handlers/automation-mail.handlers.ts:74-85, 187-227`; `lib/sms.service.ts:56-67` | Record a sent marker before settling; pass an idempotency key where the provider supports one |
| JOB-13 | L   | The job payload is parsed outside the `try` block; a malformed payload leaves the heartbeat timer running and the row in `processing` until stale recovery.                                                           | `lib/jobs/worker.ts:221-242`                                                               | Move the parse inside the `try`                                                               |
| JOB-14 | I   | About a dozen enqueue calls run outside the business transaction they belong to; a shift reminder does not check whether the event has already started; `recompute_all_duplicates` can fall back to a full recompute. | various handlers                                                                           | Move the enqueues into the transaction when those modules are next edited                     |

#### Email

| ID      | Sev | Finding                                                                                                                                                                                                                              | Where                                                                  | Fix                                                                     |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| MAIL-12 | L   | The newsletter-events prune loads every expired event into memory and deletes in one long transaction. (The per-row loop itself was accepted by an earlier review.)                                                                  | `lib/jobs/handlers/newsletter.handlers.ts:576-586, 656-700`            | Batched `DELETE ... WHERE id IN (SELECT ... LIMIT n)`                   |
| MAIL-13 | L   | The inbox HTML cleaner keeps `style` and `class` attributes, and the inline-attachment route does not send `X-Content-Type-Options: nosniff`.                                                                                        | `libs/uxcommon/src/pipes/sanitize-html.pipe.ts`; `emails-api.route.ts` | Drop `class`; restrict `style` to a property allow-list; add the header |
| MAIL-14 | I   | Synced mailbox mail has no retention limit while it stays attached (roughly 20 to 30 KB per message across the database and blob storage). Automatic link scanners inflate click counts. `/api/emails/send` has no per-tenant limit. | `modules/google-sync`, `modules/ms-sync`, `emails-api.route.ts`        | Decide a retention window for mailbox mail; add a per-user send limit   |

#### Billing and donations

| ID     | Sev | Finding                                                                                                                                                 | Where                                                                                                      | Fix                                                                                           |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| PAY-10 | L   | Two concurrent reissues of one receipt can each create a successor.                                                                                     | `receipts/controller.ts:983-1112`; `receipts.repo.ts:226-248`                                              | `SELECT ... FOR UPDATE` on the original, or a unique index on the predecessor column          |
| PAY-13 | L   | The Stripe client has no explicit timeout (the library default is about 80 seconds) and calls that create objects pass no idempotency key.              | `lib/stripe-platform-client.ts:8`; `billing/controller.ts:456-461, 485`; `donations/stripe-connect.ts:190` | `timeout: 15000`, `maxNetworkRetries: 2`, idempotency keys derived from the tenant and action |
| PAY-14 | I   | The year-end receipt run handles 50 donors per job, builds each PDF twice, and is limited to 200 emails per hour, so 10,000 donors take about 50 hours. | `lib/jobs/handlers/receipts.handlers.ts`                                                                   | Build the PDF once; tell the user the expected duration                                       |

#### Database

| ID   | Sev | Finding                                                                                                                                                                                                                                                                                                | Where                                      | Fix                                                                                         |
| ---- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| DB-7 | L   | Four foreign keys to `persons` have no index, so deleting or merging a person scans those tables: `canvass_shifts.volunteer_person_id`, `turf_segment_claims.volunteer_person_id`, `donation_receipts.person_id`, `receipt_statement_runs.cursor_person_id`. Large cascades also run as one statement. | `schema.sql`                               | Add the four indexes when the tables grow; no action at beta size                           |
| DB-8 | L   | Several `bigint` and `numeric` columns are typed `number` in the Kysely types but `pg` returns them as strings (`files.size_bytes`, `passkeys.counter`, `volunteer_shifts.hours_worked`, `newsletters.open_rate` and others); some nullability also differs from the schema.                           | `libs/common/src/lib/kysely.models.ts`     | Regenerate the types, or register `pg` type parsers for the affected types                  |
| DB-9 | I   | `authusers.email` is unique across all tenants (one address, one workspace). `MIGRATE_ON_BOOT` defaults to true. The `search_vector` columns with their GIN indexes, and `idx_email_bodies_text_search`, have no reader in the code and cost writes.                                                   | `schema.sql`; `apps/backend/src/env.ts:28` | Confirm each is intended; drop the unused indexes once production statistics confirm no use |

#### Core data modules

| ID      | Sev | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Where                                         | Fix                                                                                                   |
| ------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| DATA-10 | L   | The inline persons export builds up to 55,000 rows in memory in the HTTP process.                                                                                                                                                                                                                                                                                                                                                                                                        | `persons/controller.ts` (export)              | Route exports above a few thousand rows through the existing streamed export job                      |
| DATA-11 | L   | The dashboard runs about 14 queries one after another; `persons` has no `(tenant_id, created_at)` index for the "new this week" counts; breached-SLA lists are recomputed on each page request.                                                                                                                                                                                                                                                                                          | `dashboard/controller.ts`                     | Run independent queries in parallel within the pool budget; add the index if statistics show the scan |
| DATA-12 | L   | A static list accepts `member_ids` without checking that they belong to the tenant (the join later hides foreign rows, so nothing leaks, but the rows are stored). Household and company find-or-create have no unique constraint behind them. Email uniqueness is check-then-write. Comparing `Date` values always reports "changed". `getMembers*` silently returns only the first 5,000. The tasks list returns a total of zero past the last page. Dashboard day boundaries are UTC. | `lists/controller.ts:256, 304-313` and others | Fix individually when those modules are next edited                                                   |

#### Canvassing, geography, events

| ID     | Sev           | Finding                                                                                                                                                                          | Where                                                                   | Fix                                                                                           |
| ------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| GEO-10 | L             | Replayed offline knocks overwrite support facts in arrival order, not in the order they happened, and a client may back-date a knock without limit.                              | `canvassing/controller.ts:2833-2849, 3103-3109`                         | Apply a knock's facts only if it is newer than the stored one; bound back-dating to the shift |
| GEO-11 | L             | Archiving a campaign leaves its turfs and volunteer links working.                                                                                                               | `campaigns/controller.ts:422-450`                                       | Retire turfs and revoke links in the archive transaction                                      |
| GEO-12 | L (suspected) | A boundary upload parses and validates up to 20 MB of JSON in the HTTP process, and `listFeatures` re-validates and returns up to 8 MB; the process does not compress responses. | `boundaries/controller.ts:120-190, 493-545, 871-987`                    | Move parsing to a job; rely on edge compression or enable it for large JSON                   |
| GEO-13 | L             | Deleting a boundary set leaves its file and blob. The published-map cache holds up to 48 MB and is rebuilt on each change.                                                       | `boundaries/controller.ts:551-561`; `lib/gis/boundary-store.ts:209-240` | Delete the blob with the set; size the cache against the 768 MB heap limit                    |

#### Infrastructure, frontend load, repository

| ID       | Sev | Finding                                                                                                                                                                                                                                                                           | Where                                                                                                                           | Fix                                                                          |
| -------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| INFRA-12 | L   | Several pages poll with no upper bound on duration and do not pause in a hidden tab: list view every 1.5 s while a list is building (2,400 requests per hour), deletion-cancel page every 5 s, navbar notification count every 60 s on every open tab, companion gate every 20 s. | `apps/frontend/src/app/experiences/lists/ui/list-view.ts:107`; `auth/cancel-deletion-page.ts:57`; `layout/navbar/navbar.ts:187` | Back off after a minute; pause on `document.hidden`; stop after a fixed time |
| INFRA-15 | L   | The runtime image installs browser-only packages and an unused Jest stack.                                                                                                                                                                                                        | `apps/backend/Dockerfile`; `package.json`                                                                                       | Prune production dependencies in the image build                             |
| INFRA-16 | L   | GitHub Actions are pinned to tags, not commit hashes; `npx repomix` runs unpinned in the build; the deploy uses a long-lived Azure credential secret; the subscription id is printed in public workflow logs.                                                                     | `.github/workflows/*.yml`                                                                                                       | Pin by hash; pin `repomix`; move to OIDC federation; mask the id             |
| INFRA-17 | I   | Dead files (`deploy/Caddyfile`, `deploy/Caddy.Dockerfile`), an out-of-date README, a tracked `frontend.log`, no `.nvmrc` or `engines` field, and two checklists that disagree on whether `api.pplcrm.com` is behind Cloudflare.                                                   | repository root, `deploy/`                                                                                                      | Delete or correct                                                            |

---

## 4. Billing risk register

Sorted by potential impact, highest first. No dollar figures are given because no bills or contracted prices were available; each row gives the unit that is consumed and how it scales. "Confidence" is confidence that the mechanism exists as described, not confidence in a magnitude.

| #   | Cost source                                                               | Trigger                                                                                                                                                             | Resource consumed                                                                 | Amplification                                                                                                                                                                         | Worst realistic scenario                                                                                                                                                                                                                    | Existing safeguards                                                                           | Recommended safeguards                                                                                                                                              | Avoided consumption                                                                          | Confidence                                    | Findings                                                                 |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | Google Places                                                             | `companies.enrich` or `companies.lookupEnrichment` called by any signed-in non-viewer on any plan                                                                   | 2 billable requests per call (per the code comments)                              | No pending-job check; `force: true` skips the "already done" check; results lost when the company row is deleted                                                                      | A script calling in a loop for hours: requests = calls × 2, limited only by server response speed                                                                                                                                           | Sign-in required; daily sweep capped at 2,000 companies                                       | Plan gate; durable per-tenant and per-user limit; one pending job per company; cache by normalized name; a quota cap in the Google console                          | All Places spend outside the daily sweep                                                     | High                                          | JOB-3                                                                    |
| 2   | Google Geocoding                                                          | Household import or add on the Movement plan; anonymous form submissions with a new address on such tenants                                                         | 1 request per cache miss; up to 3 attempts per job when Google errors             | One request per apartment where one per building would do; repeated imports of up to 25,000 new addresses each run immediately; queued jobs survive a downgrade                       | Theoretical ceiling about 15 requests per second per tenant (3 job slots, 200 ms pause), which is over a million per day; realistically, an urban voter file where most households are apartments pays several times the necessary requests | Plan gate at enqueue; cache; per-tenant scheduling of 25,000 per day of backlog; 200 ms pause | Key the cache on the string sent; a real per-tenant per-day counter; a platform-wide daily ceiling; re-check the plan in the job; a quota cap in the Google console | Requests saved = units − distinct buildings, plus everything above the intended daily budget | High for the mechanism, low for the magnitude | GEO-1, GEO-2, PUB-5, JOB-4                                               |
| 3   | Twilio SMS                                                                | `POST /api/companion/join/start` with a public join code and any phone number                                                                                       | 1 text per request; international destinations cost more per text                 | 200 per code per day × number of public codes; the per-address limit is in memory and may be keyed on the wrong address (PLAT-2)                                                      | A script cycling through premium-rate or foreign numbers on every poster code, every day                                                                                                                                                    | 5 per 15 minutes per address (in memory); 200 per code per day (durable)                      | Per-destination limit; country allow-list in code and in Twilio; platform-wide daily SMS ceiling; a default maximum number of uses per code; a Twilio spend alert   | All abusive volume                                                                           | High                                          | PUB-2, PLAT-2                                                            |
| 4   | SendGrid (tenant mail) and sender reputation                              | Editing `status` on a sent newsletter; resuming after a permanent job failure; a deploy during a send; a duplicate automation enrolment                             | Up to one extra email per recipient per incident                                  | The whole audience, or the part already sent                                                                                                                                          | A 100,000-recipient newsletter delivered twice; complaint rate rises and the tripwire pauses or suspends the tenant                                                                                                                         | Atomic send claim; hourly per-tenant cap; bounce and complaint tripwires                      | The fixes in MAIL-2, MAIL-3, JOB-1, JOB-5; one stored send position                                                                                                 | Up to audience size per incident, plus the reputation cost                                   | High                                          | MAIL-2, MAIL-3, JOB-1, JOB-5, JOB-11                                     |
| 5   | Postgres compute (1 burstable core)                                       | Ordinary list pages, email lookups, mailbox sync, the SendGrid webhook, the job claim query, live canvassing polls; any signed-in user repeating an expensive query | CPU seconds and CPU credits                                                       | Per-call cost proportional to tenant size (or to tenant size squared for the first mailbox sync); nothing cancels a statement; no per-user limit                                      | One looping session or one 100,000-person tenant keeps the core busy; credits run out; every tenant slows; the response is a larger tier                                                                                                    | Page-size caps; pool of 12; per-tenant job cap                                                | Statement timeout; rule-count caps; the query fixes in DB-1, DATA-1, MAIL-4, MAIL-7, JOB-2; a per-user request limit; `pg_stat_statements`; a CPU-credit alert      | Defers the move to a larger database tier                                                    | Medium (query shapes verified; no timings)    | DB-1, DB-4, DATA-1, DATA-3, DATA-4, MAIL-4, MAIL-7, JOB-2, GEO-8, PLAT-4 |
| 6   | AI content check                                                          | `newsletters.send` with content that has not been checked before                                                                                                    | 1 paid model call per distinct content hash                                       | A loop of `update` then `send`; unbounded                                                                                                                                             | A script or a confused integration making thousands of calls per hour on one tenant                                                                                                                                                         | Content-hash cache; 30 per hour on the interactive path only                                  | Durable limit on the send path; a spend alert with the provider                                                                                                     | All calls above the limit                                                                    | High                                          | MAIL-9                                                                   |
| 7   | Postmark (platform mail) and its account standing                         | Anonymous form submission, RSVP, volunteer sign-up, workspace sign-up                                                                                               | 1 to 3 emails per request to an address the caller typed                          | In-memory per-address limits; no CAPTCHA; no per-recipient limit                                                                                                                      | 200 per hour per tenant with a public form, sent to victims; complaints threaten the one account that also carries password resets                                                                                                          | 200 per hour per tenant for contact mail; suppression list                                    | Turnstile; per-recipient limits; a bounce and complaint tripwire on this path                                                                                       | Abusive volume; avoids an account suspension                                                 | High for the mechanism                        | PUB-4, PUB-5, AUTH-4, MAIL-10                                            |
| 8   | Sentry events and Log Analytics ingestion                                 | Failing jobs that retry; every request; every tRPC error                                                                                                            | 1 event per failed attempt; 2 log lines per request plus 1 per error              | About 430 events per day per dead mailbox; up to 3 events per failed geocode job (25,000 jobs gives 75,000); preflights double request lines; about 14,000 health-probe lines per day | A Google outage during a large geocode run, or several disconnected mailboxes, uses the Sentry quota and hides real errors                                                                                                                  | Sentry is errors-only with tracing off                                                        | JOB-4, JOB-7, PLAT-3, INFRA-3, INFRA-4; a lower log level for health routes; a daily cap on the workspace                                                           | Most of the avoidable event volume; roughly half the request log lines                       | Medium                                        | JOB-4, JOB-7, PLAT-3, INFRA-3, INFRA-4, AUTH-10                          |
| 9   | Storage growth (Postgres 32 GB and Blob)                                  | Mailbox sync; newsletter events; uploads never registered; deleted boundary sets                                                                                    | About 20 to 30 KB per synced message; 3 to 5 event rows per newsletter recipient  | No retention for attached mailbox mail; every SendGrid event type stored                                                                                                              | A few busy shared mailboxes and several large sends fill the 32 GB allotment and force a storage increase, which cannot be reduced afterwards on this service                                                                               | 90-day sweep for detached mail; retention jobs for jobs and events                            | A retention window for mailbox mail; store fewer event types; sweep unregistered blobs; blob lifecycle rules                                                        | Slows storage growth; magnitude needs production sizes                                       | Medium                                        | MAIL-14, MAIL-4, PUB-13, GEO-13, INFRA-11                                |
| 10  | Stripe disputes and account standing (borne by tenants)                   | Anonymous donation form with any positive amount                                                                                                                    | 1 Checkout Session per request; a dispute fee per fraudulent charge that succeeds | In-memory per-address limits; no CAPTCHA; no minimum amount                                                                                                                           | Card testers run stolen cards through a tenant's form; the tenant's connected account takes the disputes                                                                                                                                    | 5 per minute per address; 30 per hour per tenant and address                                  | Minimum and maximum amounts; Turnstile; a per-tenant hourly session ceiling                                                                                         | Avoids the incident                                                                          | High for the gap                              | PAY-7                                                                    |
| 11  | Cloudflare Workers daily request allowance                                | Each companion or public-form API call                                                                                                                              | 1 Worker invocation per call; about 120 per hour per active volunteer             | Shared by all three Workers                                                                                                                                                           | 100 volunteers for 8 hours is 96,000 of a 100,000 daily allowance; beyond it the companion app fails                                                                                                                                        | None                                                                                          | The paid Workers plan before a large field day, or less frequent polling                                                                                            | Avoids an outage on the busiest day                                                          | Conditional on the plan in use                | INFRA-6                                                                  |
| 12  | Container CPU and memory (fixed size, so the cost is capacity, not spend) | Batched tRPC requests; password hashing by anonymous callers; preflights; unbounded polling                                                                         | Event-loop time, 64 MiB per concurrent hash, pool connections                     | About 100 calls per HTTP request with batching; 2× requests from preflights; 2,400 requests per hour from one list page                                                               | Slow responses or an out-of-memory restart, leading to a larger container sooner than needed                                                                                                                                                | Body limit 1 MiB; in-memory limits                                                            | `allowBatching: false`; CORS `maxAge`; a hashing semaphore; polling back-off                                                                                        | Roughly half of API requests (preflights); removes the batching multiplier                   | High                                          | PLAT-1, AUTH-4, INFRA-4, INFRA-12, PLAT-5                                |
| 13  | Container registry and CI minutes                                         | Every push to `main`                                                                                                                                                | One image per deploy, kept forever                                                | None                                                                                                                                                                                  | Slow growth in stored images                                                                                                                                                                                                                | None                                                                                          | Keep the last N images                                                                                                                                              | Small                                                                                        | High                                          | INFRA-9                                                                  |

Two points apply to every row: no budget or usage alert is recorded for any of these services (INFRA-10), and several of the listed safeguards are per-address limits whose address may be wrong (PLAT-2). Fixing those two items raises the value of every other safeguard.

---

## 5. Prioritized remediation plan

Effort in brackets: S is hours, M is a day or two, L is a week or more.

### 5.1 Fix immediately

1. **MAIL-1** — create the Microsoft sign-in object per call and pick the refresh token by account; then check every stored Microsoft token row against the mailbox it actually opens. [S + M]
2. **AUTH-1** — stop Admins changing an Owner's login email or two-factor flag. [S]
3. **GEO-3** — apply the campaign restriction in the turf reads and before turf writes. [M]
4. **MAIL-3, MAIL-2, JOB-1** — remove `status` from the generic newsletter update; copy the send position to the newsletter row on permanent failure; make each batch and each continuation insert conditional on still owning the job. [S, S, M]
5. **PAY-2, then PAY-1** — read the API version on the Connect webhook endpoint in the Stripe Dashboard; read both invoice shapes; retry an invoice event that finds no pledge. [S]
6. **PAY-3** — use Toronto year boundaries in the receipt queries. This must be done before the 2026 year-end statements are run. [S]
7. **JOB-3, PUB-2** — close the two unlimited paid paths: gate and limit Google Places lookups; add per-destination and platform-wide limits to join-code verification. [M, S]
8. **PLAT-2, PLAT-1** — upgrade Fastify to 5.12.10 or later and refresh the multipart plugin; set `allowBatching: false`. [S]
9. **INFRA-10 (first half)** — set a usage alert in the Google, Twilio, SendGrid and AI provider consoles and an Azure budget. This needs no code. [S]

### 5.2 High-value quick wins (each S unless noted)

- **DB-4** timeouts for the runtime role and caps on filter rules; **DB-3** pool error listener.
- **GEO-1** cache key equal to the string sent to Google.
- **PAY-12** mock-mode guard and integer amount validation; **PAY-6** treat the duplicate as success; **PAY-11** longer webhook retries; **PAY-13** Stripe timeout and idempotency keys.
- **PUB-3** escape names in admin email; **PUB-8** join-start limit keyed on code and address; **PUB-9**.
- **JOB-5** unique active enrolment; **JOB-7** stop retrying disconnected mailboxes; **JOB-10**, **JOB-13**.
- **MAIL-5** webhook body limit and 5xx on failure; **MAIL-6** do not advance the checkpoint past failures; **MAIL-9** limit on the send-time AI check.
- **DATA-3** tag counts; **DATA-5** remove `file_id` from merge; **DATA-8** stable order.
- **GEO-4**, **GEO-5** tenant time zone for "today" and for event emails; **GEO-6** exclude doors already in a turf.
- **AUTH-5** Owner-only deletion and pause; **AUTH-6** end sessions on suspension; **AUTH-10**.
- **INFRA-3** remove query strings from request logs; **INFRA-4** CORS `maxAge`; **INFRA-5** uptime alert flag; **INFRA-12** polling back-off; **PLAT-3** log level for expected errors.

### 5.3 Short-term improvements

- **Client address (PLAT-2, part 1)**: measure what the backend sees through each path, then pass the client address from the Workers in an authenticated header. Every per-address limit depends on this. [M]
- **Bot protection**: Cloudflare Turnstile on sign-up, public forms, RSVP, volunteer sign-up and the donation form, with per-recipient and per-tenant ceilings (**AUTH-4, PUB-4, PUB-5, PAY-7**). [M]
- **Query cost**: **DB-1** lower-cased email column and index; **DATA-1** page ids first, statistics second; **MAIL-7** indexed message id and uniqueness; **MAIL-4** batch insert and deferred totals; **JOB-2** claim index; **DATA-4**, **DATA-6**, **DATA-7**, **DATA-9**. [M each]
- **Spend ceilings**: **GEO-2** real per-day geocode counter and platform ceiling; **PLAT-4** per-user request limit; **PUB-10** Zapier caps. [M]
- **Money and accounts**: **PAY-4**, **PAY-5**, **PAY-8**, **PAY-9**; **AUTH-2** re-authentication for sensitive account changes. [S to M each]
- **Canvassing and events**: **GEO-7**, **GEO-9**, **JOB-4**. [S to M each]
- **Operations**: **INFRA-1** database firewall; **INFRA-2** pool size against the real connection limit; **INFRA-9** rollback by commit; **INFRA-11** blob soft delete and one rehearsed restore; **INFRA-6** Workers plan; **INFRA-10** CPU-credit alert. [S to M each]

### 5.4 Medium-term architectural improvements

- **One rate-limiting rule**: any limit that protects money or a third party uses the durable limiter; the in-memory limiter is only for cheap burst control. Required before a second replica.
- **Row-level security everywhere (DB-5)**: set the tenant in REST routes and job handlers, then make the policy fail closed with an explicit bypass for cross-tenant jobs.
- **Campaign restriction enforced below the controllers**: a repository-level helper that hand-written queries on campaign-scoped tables must call, with a lint rule like the existing tenant rule.
- **One stored send position for newsletters**, claimed by compare-and-set, replacing the payload-and-row pair.
- **Tenant time zone as a single source** for receipts, canvassing figures, dashboards and email text.
- **Slow-query visibility**: `pg_stat_statements` and `log_min_duration_statement`, then drop unused indexes on evidence.
- **Separate the job worker from the HTTP process** when a second replica or a larger tenant makes it necessary; the code already starts them independently.
- **Mailbox retention policy** and storage lifecycle rules.
- **Split the largest controllers** (`canvassing`, `auth`) by sub-area when they are next changed, moving authorization checks next to each query.
- **MAIL-8, MAIL-10, JOB-6, JOB-8, GEO-8**.

### 5.5 Optional

DB-7, DB-8, DB-9, INFRA-14 to INFRA-17, AUTH-7, AUTH-8, AUTH-9, AUTH-11, PUB-11, PUB-12, PUB-13, MAIL-12, MAIL-13, PAY-10, PAY-14, DATA-10 to DATA-12, GEO-10 to GEO-13, JOB-9, JOB-11, JOB-14, PLAT-5, PLAT-6, DEP-1.

---

## 6. Audit coverage

### 6.1 The system as audited

- **Runtime:** one Azure Container App (`pplcrm-api`, 0.5 CPU, 1 GiB, one replica) running the Fastify 5.8.5 HTTP server, tRPC 11.36.6, four background-job slots, a Stripe webhook worker and cron chains in one Node process. Kysely 0.29.10 over `pg` 8.23.1 with a pool of 12 by default.
- **Database:** Azure Database for PostgreSQL Flexible Server, burstable B1ms, 32 GB, 7-day point-in-time restore. Row-level security is forced on 97 tables for the runtime role.
- **Edge:** Cloudflare Pages for the CRM frontend; Workers for `go.pplcrm.com` (volunteer companion), `*.pplforms.com` (public forms) and the uptime probe.
- **Size:** about 95,900 non-test backend lines, 215 backend spec files, roughly 466 tRPC procedure definitions, plus REST routes for webhooks, public forms, the companion app, the donor portal, the Zapier API, downloads and health checks.
- **External services that bill by use:** SendGrid (tenant mail), Postmark (platform mail), Twilio (SMS), Stripe (billing and Connect), Google Geocoding and Places, Gmail and Microsoft Graph (mailbox sync every 10 minutes), Azure Blob Storage, an AI provider for the newsletter content check, Sentry (backend errors only), Log Analytics.

### 6.2 Investigations delegated

Nine reviewers ran in parallel on a cheaper model (Sonnet), each with a fixed scope and a required list of evidence per finding.

| Reviewer                                   | Scope                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Authentication and authorization           | `modules/auth`, `users`, sessions, passkeys, API keys, role and campaign checks, the procedure inventory    |
| Unauthenticated endpoints                  | public forms, companion access, donor portal, unsubscribe, Zapier, event and volunteer pages, file links    |
| Background jobs                            | `lib/jobs` worker, claim, cron, handlers, retry and shutdown behaviour                                      |
| Email                                      | newsletters, send guards, preflight, SendGrid and Postmark webhooks, Gmail and Microsoft sync, the ingester |
| Billing and donations                      | Stripe billing, Connect, webhook worker, receipts, donor portal, plan gate                                  |
| PostgreSQL schema                          | `schema.sql`, migrations, indexes, constraints, row-level security, Kysely types                            |
| Core data queries                          | persons, households, companies, tags, lists, imports, exports, dashboard, duplicates                        |
| Canvassing and geography                   | turfs, knocks, deliveries, events, boundaries, geocoding, campaigns                                         |
| Infrastructure, cost, observability, tests | bicep, workflows, Dockerfile, Workers, checklists, frontend polling, CI and test coverage                   |

### 6.3 Read directly by the lead reviewer

`apps/backend/src/fastify.server.ts`, `trpc.ts`, `main.ts`, `shutdown.ts`, `env.ts`; `app/routes.ts`; `lib/base.repo.ts`, `rate-limiter.ts`, `durable-rate-limiter.ts`, `tenant-context.ts`; and, to verify findings, the cited parts of `lib/jobs/worker.ts`, `job-claim.ts`, `webhook-worker.ts`, `handlers/newsletter.handlers.ts`, `handlers/maintenance.handlers.ts`, `lib/gis/geocoding.ts`, `geocode-queue.ts`, `lib/address-normalize.ts`, `lib/stripe-platform-client.ts`, `modules/auth/controller.ts`, `modules/newsletters/controller.ts` and router, `modules/ms-sync/*`, `modules/emails/services/email-ingester.service.ts`, `modules/companies/*`, `modules/canvassing/controller.ts` and `repositories/turfs.repo.ts`, `modules/companion-access/controller.ts`, `modules/donations/*` including `receipts.repo.ts`, `modules/persons/repositories/persons.repo.ts`, `modules/tags/repositories/tags.repo.ts`, `libs/common` schemas (`core.schema.ts`, `marketing.schema.ts`), `infra/azure/main.bicep`, `infra/go-edge/src/index.ts`, `.github/workflows/deploy.yml`, `apps/backend/Dockerfile`.

### 6.4 Diagnostics performed

| Diagnostic                                                                                                               | Result                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `npm audit --omit=dev` (reads the lock file; contacts the npm registry only)                                             | 8 advisories; see PLAT-2 and DEP-1                                                                                          |
| Advisory texts for the two Fastify advisories                                                                            | One applies to the production `trustProxy` form; one does not apply                                                         |
| `EXPLAIN` on the local development database (2,017 persons), as the owner role and as the runtime role with a tenant set | Reproduced DB-1: the runtime role loses the `lower(email)` index condition and the trigram index; plain `=` keeps its index |
| `pg_proc.proleakproof` lookup on the same database                                                                       | `lower` and `texticlike` are not leak-proof; `texteq` and `int8eq` are                                                      |
| Offline script against the installed MSAL 7.2.4 (no network)                                                             | One application object keeps two refresh-token entries and "first entry" returns the first account's secret (MAIL-1)        |
| Installed versions read from `node_modules`                                                                              | Fastify 5.8.5, tRPC 11.36.6, Kysely 0.29.10, `pg` 8.23.1, Stripe 22.6.2                                                     |

**Not run:** builds, lint, unit tests, end-to-end tests. Another session was changing dependencies in the same working tree during the audit, so a result would not have described the reviewed commit. Nothing was run against production or any paid service.

### 6.5 Findings independently verified by the lead reviewer

- **Critical and High (all):** MAIL-1, AUTH-1, GEO-3, MAIL-3, MAIL-2, JOB-1, PAY-1, PAY-2 (code read; the deciding Stripe setting is not visible), PAY-3, JOB-3, GEO-1, PUB-2, PLAT-2 (advisories confirmed; proxy behaviour not measurable from the repository), DB-1 (reproduced), DATA-1 (query shape), DB-4 (absence confirmed).
- **Medium:** PLAT-1, PLAT-4, PUB-3, PAY-12, DB-3, DATA-3, DATA-5, GEO-2 (the reviewer's description was corrected: a single large import is spread over days; repeated imports are not), MAIL-7 (query shape and missing indexes), INFRA-1 (the bicep rule only).
- **Corrections made during verification:** INFRA-1 was lowered from High to Medium (it needs a leaked or guessed password as well). One Fastify advisory was found not to apply.
- **Not re-checked:** the remaining Medium findings and all Low and Informational findings. They carry one reviewer's reading and the stated confidence.

### 6.6 Areas not inspected

`households/controller.ts` import and merge bodies; `companies-enrichment.service.ts` internals; task comments and attachments; PDF layout files; donor-portal summary and address handlers; the internals of `import.handlers.ts`, `export.handlers.ts`, `deletions.handlers.ts` and `inbox-purge.handlers.ts`; the demo seed data; `emails/controller.ts`; `transactional-mail.service.ts`; `sendgrid-whitelabel.service.ts`; the Microsoft sync service beyond its main loop; the public canvass route past its first 120 lines; `canvass-roam-policy.ts`; `sla-policy.ts`; `tools/ops/daily-health`; `apps/website`; the bodies of the spec files; and all live state in Azure, Cloudflare and the provider consoles. The frontend was read only for its effect on backend load; a separate frontend audit exists in `REVIEW8.md`.

**Test coverage gaps noted (not findings in themselves):** canvassing has 3 spec files for about 6,200 lines; companion access 2 for about 2,800; tasks, boundaries, deliveries and campaigns one each. The health endpoints, `fastify.server.ts`, `shutdown.ts`, `context.ts`, `rate-limiter.ts` and `storage.service.ts` have no dedicated spec, and there is no route-level spec for the donations webhook. CI runs format, lint, tests against a real Postgres, production builds and two Playwright specs; it has no dependency audit, static security scan or image scan. The regression tests proposed in section 3 would close the most important gaps: concurrency (JOB-5, GEO-9, MAIL-7), shutdown (JOB-1), two-account token handling (MAIL-1) and campaign-restricted callers (GEO-3).

### 6.7 Missing information and items that need production data

| Question                                                                                                                                                      | Decides                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| API version of the Stripe Connect webhook endpoint; Stripe's failed-payment (dunning) setting                                                                 | PAY-2, PAY-8                                     |
| `req.ip`, `x-forwarded-for` and `cf-connecting-ip` as seen by the backend through each Worker and directly; whether `api.pplcrm.com` is proxied by Cloudflare | PLAT-2 and every per-address limit               |
| Live `DB_POOL_MAX`, the server's `max_connections`, the live firewall rules                                                                                   | INFRA-1, INFRA-2                                 |
| `pg_stat_statements`, index usage and table sizes                                                                                                             | DB-1, DATA-1, MAIL-4, MAIL-7, JOB-2, GEO-8, DB-9 |
| Google bill, key restrictions, any `GEOCODE_DAILY_BUDGET` override                                                                                            | JOB-3, GEO-1, GEO-2                              |
| Twilio geographic permissions and spend cap; number of join codes with no maximum uses                                                                        | PUB-2                                            |
| For each `ms_oauth_tokens` row, the address returned by Graph `/me` compared with `ms_email`                                                                  | MAIL-1 (whether it has already happened)         |
| Donation rows whose `stripe_session_id` starts with `mock_`; duplicate active automation enrolments                                                           | PAY-12, JOB-5                                    |
| Daily Worker request counts and the Workers plan                                                                                                              | INFRA-6                                          |
| Log Analytics ingestion and retention; Sentry event volume                                                                                                    | Billing register row 8                           |
| Expiry date of the registry pull token; the Container App termination grace period; `WORKER_CONCURRENCY`                                                      | INFRA-9, JOB-1, JOB-10                           |

### 6.8 Decisions recorded by earlier reviews and not re-raised

The Zapier backend without a UI; transactional email bypassing suppression and do-not-contact; automations emailing people without a subscription; the unfired `date_arrives` trigger; merge not being reversible; organisation contact settings with no consumer; cascade deletes on household and person; only 7 of 233 foreign keys carrying `tenant_id`; no currency column on donations; the `emails.folder_id` magic-number check; the `newsletters.target_lists` dual write; unbounded inbox folder-count aggregates; the tenant wipe as one transaction; no `CREATE INDEX CONCURRENTLY` in the migrator; the per-row loop in the newsletter-events prune; eight baseline tables without tenant foreign keys; unused-index drops waiting for production statistics; the persons grid count joining tags and companies; six frontend components extending `TRPCService`; the leading-wildcard address search in the command palette; gating rules implemented in three places; demo detection by `demo_mode_at`; turf cutting ignoring physical barriers; pending operator steps for the uptime Worker and the old Azure web tests; the backend's exclusion from the coverage gate; tolerated test flakes; and items C6, C7, D6, D7, E6, E7, F4 and F5 of the seventh review.
