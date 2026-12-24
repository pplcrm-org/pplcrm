# Audit 13: Performance, resource cleanup and memory lifecycle

Code examined: commit `6cc9539ea`. No production code was changed.

## 1. Scope and method

Scope: reads and jobs whose work grows with the workspace, transactions that hold a connection for long, streams, timers, listeners, caches, polling, webhooks and work that blocks the event loop. Work went first to the code of the December repair and to what the repair report lists as not measured.

Method:

- A local test database was filled with one workspace of 100,000 people, 50,000 households, about 294,000 tag links, 20,000 tasks, 95,000 newsletter recipients and 152,000 newsletter events.
- Every main read, the recurring jobs and the bulk changes were run through the real controllers and handlers as the role `pplcrm_app` with row-level security on. For each one the time, the number of statements, the longest event-loop pause and the memory were recorded.
- About 200 existing specs of the modules that write most were run once with a check that records every second connection taken inside an open transaction.
- Streams, timers, listeners and caches were followed by reading.

The local machine is several times faster than production (Azure B1ms, 12 connections, 768 MB heap for one process that runs both the API and the jobs). All times below are local times.

## 2. Business invariants checked

| Invariant                                                               | Where enforced                                                                | Result                                                                                        |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| One incoming message cannot stop the process for everyone               | not enforced                                                                  | Broken (A13-1)                                                                                |
| Work of one workspace leaves database connections for the others        | in-flight limit in `lib/jobs/worker.ts` for jobs, nothing for webhooks        | Broken for event reports (A13-2)                                                              |
| A nightly job uses a bounded amount of memory                           | pages in most handlers                                                        | Broken in one job (A13-3)                                                                     |
| People who cannot be processed do not use up the shared automation run  | `postponeDueEmailSteps` for a workspace that cannot send                      | Broken for a paused automation (A13-4)                                                        |
| No network call is made while a transaction is open                     | by convention                                                                 | Holds, except the known donor portal case and receipt sending (section 4)                     |
| A code path does not wait for a second connection inside a transaction  | by convention                                                                 | Holds in the flows run, with the same two exceptions                                          |
| Exports, downloads and imports close both ends on error or abort        | `lib/csv-stream.ts`, `lib/csv-import/csv-stream.ts`, `lib/storage.service.ts` | Holds                                                                                         |
| Backend caches and maps are bounded                                     | sweep or size limit in each module                                            | Holds                                                                                         |
| Pages stop their timers, listeners and object URLs when they are closed | `DestroyRef` / `ngOnDestroy`                                                  | Holds                                                                                         |
| Polling stops while the tab is hidden                                   | visibility checks                                                             | Holds                                                                                         |
| Page reads stay usable at 100,000 people                                | page limits, `lib/rows-read-budgets.spec.ts`                                  | Holds; the slowest is the people list sorted by name, 0.8 to 1.4 seconds                      |
| A webhook answers before the provider gives up                          | small transactions                                                            | Holds for single reports (168 ms with 1 event, 394 ms with 1,000); see A13-2 for many at once |

## 3. Findings

### A13-1. One incoming email can stop the whole service for minutes, and again after each restart

- **Severity:** P1. **Status:** reproduced. Not in the repair report. Not introduced by the recent repair.
- **Location:** `apps/backend/src/app/lib/mail/sanitize-util.ts:7-10`, called for every incoming body at `apps/backend/src/app/modules/emails/services/email-ingester.service.ts:703`; `apps/backend/src/app/modules/google-sync/google-sync.service.ts:432`.
- **What happens:** Two steps of the mailbox sync need time that grows with the square of what the sender wrote. They run on the one thread that serves the API, the health checks and all jobs, so nothing else runs meanwhile.
  - Cleaning a body with deeply nested elements (Gmail and Microsoft): 20,000 nested `<div>` (98 KB) 9 to 16 seconds, 30,000 43 seconds, 40,000 74 seconds, 60,000 (about 300 KB) 151 seconds. The same 20,000 elements side by side take 0.1 seconds.
  - Splitting the To, Cc and Bcc headers (Gmail only): 2,000 recipients written as `"Last, First" <address>` 0.3 seconds, 5,000 (237 KB) 2 seconds, 10,000 (477 KB) 8 seconds.
- **Consequence:** Every workspace gets no answer during that time. The liveness check asks `GET /` every 30 seconds and restarts the container after three failures (`deploy/GO-LIVE-CHECKLIST.md:387-409`). The larger bodies above exceed that. The position of the mailbox is stored only after the whole folder (`google-sync.service.ts:330`), and a failed message is counted only when an error is caught (`:279-282`), not when the process is killed. The next sync therefore reads the same message again.
- **Trigger:** Anyone sends such an email to an address whose mailbox is connected. Spam is synced too, so a spam filter does not prevent it. The nested body has to be made on purpose. A long recipient list can also occur without intent, but then costs seconds, not minutes.
- **Evidence:** measurements above; reproduction below.
- **Attempts to disprove:** No size or depth limit was found before the call. The parser does not fail at these depths: it returned the full result at 60,000. The execution time limit of a job cannot act, because its timer needs the same thread. An ordinary 1 MB table layout takes 185 ms, so normal mail is not affected. Not verified: how large a header Gmail accepts, and a real restart in production.
- **Reproduction:** `apps/backend/src/app/modules/google-sync/recipient-header-time.audit13.spec.ts`, "5,000 recipients do not stop the process" (`AssertionError: expected 1954.548833 to be less than 1000`) and "a 98 KB body with 20,000 nested elements does not stop the process" (`AssertionError: expected 16509.003708 to be less than 1000`). Two controls pass.
- **Suggested regression test:** the same spec.
- **Direction of repair:** Split the recipient header with one pass over the characters. Before cleaning a body, count the nesting depth in one pass, and store a body that is too deep as plain text. Record a try before a message is processed, so that a message that kills the process is skipped after some tries.
- **Related, staff only:** `apps/backend/src/app/lib/mail/newsletter-render.ts:146` has the same kind of growth in the pattern that finds links: 50 KB of `<a href="x">` without closing tags took 24 seconds. Only a signed-in member can write that text.

### A13-2. Event reports of one large newsletter can take every database connection

- **Severity:** P2. **Status:** reproduced (the number of reports at the same time is an assumption). Made worse by the recent repair (item 281).
- **Location:** `apps/backend/src/app/modules/newsletters/routes/newsletters-webhook.route.ts:427-430`; `apps/backend/src/app/modules/newsletters/services/newsletter-statistics.ts:33-60` (the row lock).
- **What happens:** After each report the route counts all events of the newsletter again. Since the repair this happens behind a lock on the newsletter row, one report after another. Each waiting report keeps a connection with an open transaction. When as many reports wait as there are connections, no other request or job gets one. A request gives up after 5 seconds.
- **Trigger:** A newsletter to many recipients is delivered, and SendGrid sends its reports faster than they are counted.
- **Evidence:** With 152,000 stored events and 12 connections: one report 168 ms; 12 at the same time, the last after 1.57 seconds; 30 at the same time, the last after 5.5 seconds, and a query of another workspace waited 2,268 ms. Added up over the 12 reports, the statement that takes the row lock used 8.3 seconds.
- **Attempts to disprove:** The lock is needed: without it two counts could store the lower total. Before the repair the counts also used one connection each, but ran side by side and ended sooner. No limit in the route bounds the number of simultaneous reports. How many reports SendGrid sends at once is not known, and this was not observed in production. A refused report is sent again by SendGrid, so no event is lost.
- **Reproduction:** `apps/backend/src/app/modules/newsletters/routes/webhook-pool.audit13.spec.ts`, "as many waiting reports as there are connections do not stop another workspace" (`AssertionError: expected 1511.7066670000004 to be less than 500`). The test holds the row lock from outside the pool for 2 seconds in place of the reports that are ahead. The control with two reports passes.
- **Suggested regression test:** the same spec.
- **Direction of repair:** Store the events, answer, and count in one job per newsletter that is queued only when none is waiting. Or skip the count when another one holds the lock and mark the newsletter for one more count.

### A13-3. The nightly removal of old newsletter events can use up the memory of the process

- **Severity:** P2. **Status:** reproduced (the crash with a measurement script, the cause with a spec). Not in the repair report.
- **Location:** `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:598-612` (one read of all expired events), `:614-680` (one entry per recipient), `:683-730` (one statement per recipient in one transaction).
- **What happens:** The job reads all expired events of a workspace into memory at once. Normally that is one day of events. When a workspace moves from 90 days of history to 30 or 15 (a smaller plan, or the end of the subscription), up to 75 days expire on the same night.
- **Trigger:** The daily job after a workspace that sends often to many people has moved to a smaller plan.
- **Evidence:** With the heap limit of production (768 MB): 1.2 million events used 613 MB and 40 seconds; 1.8 million 760 MB and 64 seconds; 2.43 million (16 newsletters to 95,000 recipients) ended with `FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`, and nothing was removed. The API stops with it. The job is taken up again after 30 minutes, up to three times, and again on the next day.
- **Attempts to disprove:** A first crash at 1.2 million was caused by the measuring code; the numbers above are from a run without it. The error handling per workspace cannot catch the end of the process. Other memory in use by the process lowers the threshold in production. A workspace of this size on a plan with 90 days is allowed.
- **Reproduction:** `apps/backend/src/app/jobs/handlers/prune-events-memory.audit13.spec.ts`, "30,000 expired events are not read into memory at once" (`AssertionError: expected 30000 to be less than or equal to 10000`). The control with 1,000 events passes and checks the totals.
- **Suggested regression test:** the same spec.
- **Direction of repair:** Add up in the database, one newsletter per transaction: `INSERT ... SELECT ... GROUP BY newsletter_id, email ... ON CONFLICT`, then delete the same events.

### A13-4. People waiting in a paused automation use up the runs that serve every workspace

- **Severity:** P3. **Status:** reproduced. Not in the repair report, which corrected the same effect only for a workspace that cannot send.
- **Location:** `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:289-297`, batch size at `:37` and `:201`, next run at `:506`; the workspace without the feature at `:240-248`; `apps/backend/src/app/modules/workflows/controller.ts:757` (pausing leaves the due times).
- **What happens:** Each due person of a paused automation is read, locked and moved ten minutes ahead one by one, in the shared run of 500. After ten minutes all of them are due again. This continues as long as the automation is paused. Other workspaces wait until the run reaches them.
- **Trigger:** A member pauses an automation in which many people wait, and their waiting time ends.
- **Evidence:** 30,000 people: 60 runs, 151,021 statements, 10.8 seconds, 22.7 MB of write-ahead log for one pass, repeated every ten minutes. With 5 to 7 round trips for each person, about 100,000 people would keep the job busy all the time in production (estimate).
- **Attempts to disprove:** Full runs follow each other without delay, so others are delayed, not lost. The query that selects due people does not leave out paused automations, although two other queries in the same file do (`:80`, `:133`).
- **Reproduction:** `apps/backend/src/app/jobs/handlers/paused-automation-load.audit13.spec.ts`, "with a full run of people waiting, the other workspace is still served in the same run" (`AssertionError: expected false to be true`). The control with ten people passes.
- **Suggested regression test:** the same spec.
- **Direction of repair:** Leave paused automations out of the selection. The people are then due as soon as the automation is switched on again.

## 4. Rejected suspicions

- **People list sorted by name or opened at row 90,000 reads everybody** (0.8 to 1.4 seconds with three tags per person, 63 MB sorted on disk): the same query was reviewed and made faster on 22 December. It is slow only at the largest size and gives a correct answer.
- **Households sorted by address** (378 ms): acceptable.
- **The new order of the task list is slow:** 10 ms with 20,000 tasks.
- **SLA counting in JavaScript blocks the process:** 280 ms with 12,000 open tasks, which is not realistic.
- **Refreshing a smart list of 100,000 people:** 5.3 seconds, in batches, longest pause 20 ms.
- **First SLA check of a large workspace:** 5.2 seconds and 34,000 statements once, then 3 ms.
- **Archiving a campaign, cutting 240 turfs, merging tags, a list of 50,000 people:** 0.4 to 1.2 seconds. Bulk actions are limited to 2,000 ids.
- **Deleting a whole workspace fails by its size:** 42 seconds in one transaction for 100,000 people. The limit for one statement is 50 minutes, and only rows of that workspace are locked.
- **Claiming jobs slows down with many future jobs:** 10 to 25 ms with 100,000.
- **Public form submission waits for a second connection inside its transaction:** the limits are counted before the transaction. The hits came from a spec that submits a form inside its own transaction.
- **Receipt sending keeps a transaction open while it builds the PDF, stores it and sends it** (`jobs/handlers/receipts.handlers.ts:203`, `:268`): true, but only in jobs, of which four run at once. They use at most about 8 of 12 connections.
- **Donor portal cancels in Stripe inside a transaction** (`modules/donor-portal/controller.ts:286`, `:321`): already listed as open in the repair report.
- **An export without a filter holds one connection:** by design, with a limit of 50 minutes. The stream closes its source and passes errors on.
- **Lists page counts** (218 ms): already known as GRID-4.
- **Import watch asks every 15 seconds without an end when an import is stuck:** already listed as open.
- **Cached routes keep timers running or grow without limit:** the cache is bounded, and cached pages run no polling timer.
- **Rate limiter, WebAuthn challenges, SLA windows, boundary maps, verification limits grow without bound:** each is swept or limited.
- **Companion app leaves timers, listeners or location watches:** all are removed; repeated sending waits longer each time.
- **Large answers without pages** (pledges 1.7 MB with 4,000 rows, members of a list 1.1 MB, volunteer access 0.9 MB): below 60 ms on the server and tied to unusual sizes.

## 5. Coverage ledger

| Area / file / flow                                                            | Depth     | Note                                                    |
| ----------------------------------------------------------------------------- | --------- | ------------------------------------------------------- |
| `lib/jobs/**` (worker, claim, schedule, unfinished records)                   | full read | webhook worker partly skimmed                           |
| `jobs/handlers/**`                                                            | partial   | main handlers read and measured; import handler skimmed |
| Pool, tenant context, statement limits                                        | full read |                                                         |
| Main tRPC reads at 100,000 people                                             | full      | measured, not each filter combination                   |
| Bulk changes, merges, turf cutting, archiving, workspace deletion             | partial   | measured; renaming and deleting a tag not measured      |
| Newsletter sending, reports, event webhook                                    | full read | measured; provider replaced by a fake                   |
| Gmail sync and email storage                                                  | full read | Microsoft sync only through the shared storage step     |
| Exports, downloads, uploads, CSV import streams                               | full read | error and abort paths by reading                        |
| Transactions with a second connection or network call                         | partial   | 200 existing specs with a check, plus a text search     |
| Backend caches and maps                                                       | full read |                                                         |
| Frontend and companion timers, listeners, object URLs, observers, route cache | partial   | all places listed, the main ones read                   |
| Regular expressions on outside input                                          | partial   | email headers, bodies and newsletter text measured      |

## 6. Not examined and limits

- Nothing was measured in production or on a server of the same size. Local Postgres is version 18, production is 16.
- The heap of a browser tab over a long session was not measured. The route cache was judged by reading.
- An import of 100,000 rows was not measured here. Audit 02 measured one part of 20,000 rows.
- Real behaviour of SendGrid (number of simultaneous reports) and of Gmail (largest accepted header) was not checked.
- Marketing website and edge workers were not examined.
- The specs with a time limit (A13-1, A13-2) depend on the machine, but the measured values are 1.9 to 16 times the limit.
