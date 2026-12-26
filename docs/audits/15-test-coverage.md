# 15 - Test coverage gaps and historical regression patterns

Agent 15. Code read: commit 6cc9539ea. Comparison base: 0e8397e0e (before the repair 0db6efbdb).

## 1. Scope and method

1. History. The root cause text of the 288 repaired defects and of the 27 entries added in the later rounds (315 entries) was read in
   shortened form and each entry was put in one class. The messages of dcaaab206 and 12f2f8f64 (81 + 64 bugs) name only part of their bugs,
   so those bugs were compared with the classes but not counted. The classes are a judgement made by reading, not a measurement.
2. Current code. The most frequent classes were searched for in the current code. Every candidate was followed to a real user action and,
   where practical, reproduced with a spec named `*.audit15.spec.ts`.
3. Tests of the repair. The old production code was exported to a scratch folder and the NEW spec files (302) were run against it. A test
   that passes there does not depend on the repair. The tables of the new migrations were present in that run.
4. Access and budget specs were read in full (matrix, REST, query budgets) or in outline (tenant, campaign and file isolation) and run on
   the current code: 6 files, 134 tests, all pass.
5. Missing tests were looked for by searching all specs for the name of each job, handler, class and function. A name that no spec contains
   is only an indication: the code can still run through a caller. This is stated where it matters.

### 1.1 Classes of past defects

| Rank | Class                                                                                                         | Entries of 315 | Examples (item numbers of the repair report) |
| ---- | ------------------------------------------------------------------------------------------------------------- | -------------- | -------------------------------------------- |
| 1    | A late answer, a timer or a route change puts data or an action on the wrong record or an old value on screen | 45             | 11, 12, 13, 71, 129, 140                     |
| 2    | One rule stored in two places, or a correction missing on a sibling path (writer and reader differ)           | 36             | 4, 5, 6, 44, 48, 58                          |
| 3    | A failed request or save is shown as an answer, blocks the page, or is classified as the wrong kind of error  | 24             | 85, 88, 101, 103, 304                        |
| 4    | Two at once: read then write, check then insert, missing lock or unique index                                 | 23             | 72, 77, 115, 139, 142, 272                   |
| 4    | Input is dropped or accepted without a message                                                                | 23             | 7, 16, 30, 45, 93                            |
| 6    | An older value, event or offline result replaces a newer one                                                  | 22             | 3, 22, 23, 68, 69, 135                       |
| 6    | References are not carried over by merge, rename or delete                                                    | 22             | 19, 28, 46, 47, 60, 125                      |
| 8    | Typed text or the "unsaved changes" state is lost around a save or a leave                                    | 21             | 15, 37, 87, 100, 160                         |
| 9    | Follow-up work is outside the transaction, or is tried once only                                              | 17             | 18, 20, 31, 74, 120                          |
| 10   | Wrong or missing campaign                                                                                     | 13             | 8, 9, 10, 34, 61                             |
| 10   | A list or value kept in memory is not read again                                                              | 13             | 67, 78, 150, 151                             |
| 12   | An event for automations or Zapier is missing or repeated                                                     | 10             | 57, 73, 157, 162, 179                        |
| 13   | Date column type, time zone or day arithmetic                                                                 | 8              | 2, 17, 24, 63, 117                           |
| 13   | Money rules at the edge (partial, cents, currency, unpaid)                                                    | 8              | 21, 27, 124, 242, 265                        |
| 13   | A fixed number of rows is read and the rest is left out without a notice                                      | 8              | 66, 80, 82, 254                              |
| -    | Wording, layout, tools and single cases                                                                       | 22             | 41, 96, 132, 309                             |

Classes 1, 3 and 8 are all in the browser code and together make 90 of the 315 entries. Three of the five defects below belong to them.

### 1.2 What the search of the current code gave

| Class                      | Search                                                                                             | Result                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Late answer                | every page and panel that reads by record id; edit routes; pollers                                 | Guarded in all places that were read, except as in A15-2 and A15-3. |
| Sibling path               | activity names, tag and issue rename, import id in merges, LIKE characters, joined names with NULL | One instance: A15-1.                                                |
| Failure shown as an answer | every `catch` in pages, parts and settings that only logs or ignores                               | Instances: A15-4.                                                   |
| Typed text                 | every form with a leave question                                                                   | Instances: A15-2, A15-3.                                            |
| Follow-up work tried once  | every `catch` in the job handlers and staff mail                                                   | Instance: A15-5.                                                    |
| Two at once                | calls without the transaction inside a transaction; insert after a check                           | Only the cases that the repair report and A01, A05 already list.    |
| Date columns               | all readers of date columns                                                                        | No instance.                                                        |
| Partial update             | all Update schemas, 31 of them, called with an empty object                                        | None adds a value that was not sent.                                |

## 2. Business invariants checked

| Invariant                                                      | Where enforced                                                  | Result                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| One press of Save creates one record                           | `saving` check in the person, household, company and list forms | Broken on the team and campaign forms (A15-2)             |
| Text typed by the user is stored, kept, or asked about         | `shared/saved-form.ts`, leave question                          | Broken on the record edit forms (A15-3)                   |
| The page does not state a fact that it does not know           | separate failed state per section                               | Broken in some sections (A15-4)                           |
| A change of a record is in the history of that record          | `user-activity.repo.ts`                                         | Broken for the canvassing settings of a campaign (A15-1)  |
| Mail that the provider could not take is tried again           | `OutsideServiceError` and the worker                            | Broken for mentions and two other staff notices (A15-5)   |
| Every repaired defect has a test that fails without the repair | specs of 0db6efbdb                                              | Holds for all defects that name a test                    |
| Every procedure and address has a reviewed permission          | matrix and REST specs                                           | REST: holds. tRPC: only for restricted procedures (A15-6) |

## 3. Findings

### A15-1 Changes of the canvassing settings are missing from the history of the campaign

- Severity P3. Status: reproduced. Not known before.
- Location: `apps/backend/src/app/modules/canvassing/services/companion-settings.service.ts:82`,
  `apps/backend/src/app/lib/user-activity.repo.ts:73`, `apps/frontend/src/app/experiences/campaigns/ui/campaign-view.html:220`
- What happens: Saving the survey script, the issues or the location precision writes a log entry with the name `campaign`. The campaign page
  asks for entries with the name `campaigns`. The repository joins singular and plural names for seven record types, but not for campaigns.
  The entry is therefore never shown on the campaign. The filter of the workspace activity log does not join the two names either.
- Trigger: an Admin or Owner saves "Survey settings" on the Canvassing page and somebody opens the campaign page to see who changed it. The
  location precision decides if staff can see where volunteers are, so its history matters.
- Evidence: this is the only place that writes `campaign`; the merge of door results had the same fault (repaired item 47).
- Attempts to disprove: no other alias in `getForEntity` or `getEntityFilterValues`; the entry appears in the unfiltered workspace log only.
- Reproduction: `apps/backend/src/app/modules/canvassing/companion-settings-activity.audit15.spec.ts`. The control (rename of the campaign)
  passes. Failure: `AssertionError: expected [ { id: '...', ...(2) } ] to deep equally contain ObjectContaining{...}`
  with `"action": "companion_settings"` expected and only the rename received.
- Regression test: the same, plus one test that every written name is either a page's name or an alias.
- Direction of repair: write `campaigns`.

### A15-2 A new team or campaign is stored twice when the page is left while it is being saved

- Severity P3. Status: reproduced. Not known before (sibling: repaired item 86).
- Location: `apps/frontend/src/app/experiences/teams/ui/team-form.ts:379`, `apps/frontend/src/app/experiences/campaigns/ui/campaign-form.ts:422`
- What happens: `save()` does not check if a save is already running. While the first request runs, the form still counts as changed. Opening
  another page asks "Leave without saving?", and "Save changes" sends a second create request.
- Trigger: on a slow connection, press Save on a new team or campaign, then a menu entry, then "Save changes" in the question.
- Evidence: the person, household, company and list forms start with `if (this.saving()) return false`. Teams and campaigns have no unique
  name in the database. The event and shift forms also lack the check, but there the unique page address refuses the second record.
- Attempts to disprove: the Save button is disabled while saving, but the question does not use the button. The leave check does not wait for
  the running save.
- Reproduction: `apps/frontend/src/app/experiences/campaigns/ui/leave-while-saving.audit15.spec.ts`, tests "A15-2" for team and campaign.
  Control passes. Failure: `AssertionError: expected "vi.fn()" to be called 1 times, but got 2 times`.
- Regression test: the same test for every form with a leave question.
- Direction of repair: let a second `save()` return the result of the running one, in all forms.

### A15-3 Text typed on an edit page while its save is running is lost without a message

- Severity P3. Status: reproduced for the team and campaign forms, code-confirmed for the others. Not known before for these pages.
- Location: `apps/frontend/src/app/experiences/teams/ui/team-form.ts:379`, `apps/frontend/src/app/experiences/campaigns/ui/campaign-form.ts:422`,
  `apps/frontend/src/app/experiences/events/ui/event-form.ts:410`, `apps/frontend/src/app/experiences/shifts/ui/shift-form.ts:560`,
  `apps/frontend/src/app/experiences/companies/ui/company-form.ts:325`, `apps/frontend/src/app/experiences/households/ui/household-form.ts:384`,
  `apps/frontend/src/app/experiences/lists/ui/list-form.ts:743`
- What happens: the fields stay open during the save. When the answer arrives the page replaces the fields with the stored values or clears the
  changed marks, says "updated" and opens the record page. What was typed after the press of Save is gone and no question appears.
- Trigger: press Save on a slow connection and correct one more field before the page changes.
- Evidence: the repair wrote `apps/frontend/src/app/shared/saved-form.ts` for this case, but only the settings page, the user page and the
  donation page use it. Repaired items 87, 100 and 160 are the same defect on other pages.
- Attempts to disprove: no form disables its fields while saving; the leave question asks nothing because the marks are cleared first.
- Reproduction: the same spec, tests "A15-3". Failure: `expected { asked: false, kept: 'North side' } to deeply equal { asked: true, ...(1) }`.
- Regression test: the same.
- Direction of repair: use `markSaved` in these forms and stay on the page when something is still changed.

### A15-4 A failed request is shown as "No Address Assigned", "No connections yet" or "Not connected"

- Severity P3. Status: reproduced for the address and the connections, code-confirmed for the others.
- Location: `apps/frontend/src/app/experiences/persons/ui/person-view.ts:202`, `apps/frontend/src/app/experiences/persons/ui/person-connections.ts:100`,
  `apps/frontend/src/app/experiences/settings/donations/donations-settings.state.ts:172`,
  `apps/frontend/src/app/experiences/settings/google-sync/google-sync-settings.ts:167`,
  `apps/frontend/src/app/experiences/settings/ms-sync/ms-sync-settings.ts:167`,
  `apps/frontend/src/app/experiences/events/ui/event-form.ts:326`, `apps/frontend/src/app/experiences/shifts/ui/shift-form.ts:360`
- What happens: when the request fails, the page shows the same text as for an empty answer. The person page says "No Address Assigned", also
  under "Donor residency profile". The Connections tab says "No connections yet". The Stripe card says "Not connected" and offers a new
  connection. The mailbox pages offer to connect a mailbox. The event and shift edit pages show no ticket types or an empty roster.
- Trigger: one failed request while the page opens. The app-wide error message appears for a moment; the wrong statement stays.
- Evidence: repaired item 304 corrected exactly this wording on the household page. The donation periods card, two methods below the
  Stripe status in the same file, already has a separate failed state with a comment that gives the reason.
- Attempts to disprove: the loaders have no failed state and no "try again"; comments in the code say that the card "falls back".
  REVIEW5 (line 191) names the connections text among others; it is still there. The other places were not found in earlier reports.
- Reproduction: `apps/frontend/src/app/experiences/persons/ui/failed-load-text.audit15.spec.ts` (3 controls pass, 2 tests fail). Failures:
  `expected 'No Address Assigned' not to be 'No Address Assigned'` and `expected '<div class=...' not to contain 'No connections yet'`.
- Regression test: the same, and one for the Stripe card.
- Direction of repair: keep "failed" apart from "empty" and offer "Try again".

### A15-5 The email about a mention in a comment is lost when the mail provider does not answer

- Severity P3. Status: reproduced. Not known before (sibling of repaired item 31).
- Location: `apps/backend/src/app/lib/mail/mentions-util.ts:28`, `apps/backend/src/app/jobs/handlers/notifications.handlers.ts:912`,
  `apps/backend/src/app/jobs/handlers/donor-portal.handlers.ts:188`, `apps/backend/src/app/jobs/handlers/notifications.handlers.ts:828`
- What happens: a time-out or a 5xx answer of the mail provider is caught per person and written to the log. The job then counts as done.
  The repeats over about eight hours that item 31 introduced never start, so the mail is not sent. The staff notice that a donor
  cancelled a monthly gift and the daily email about due tasks behave the same way.
- Trigger: a user writes "@name" in a comment while the provider has a fault. Users who turned the in-app notice off get nothing at all.
- Evidence: `send-or-drop.ts` says "Every error other than a gate refusal propagates, so the worker still retries a genuine delivery failure".
  The caller hides that error.
- Attempts to disprove: the comment in the code explains why one failure must not stop the other people. It does not say that the mail may be
  lost. No other job sends it later. The in-app notice is stored first and is a partial recovery, therefore P3. For the due tasks a
  comment accepts that the job completes; a digest follows on the next day.
- Reproduction: `apps/backend/src/app/jobs/handlers/mention-mail-outage.audit15.spec.ts`. Control passes. Failure:
  `the job must fail, or leave a job behind, so that the mail is sent later: expected false to be true`.
- Regression test: the same, with two people of whom the first gets the mail once.
- Direction of repair: one job per recipient, as for other notices.

### A15-6 TEST GAP: a new tRPC procedure without the admin check does not fail the permission matrix

- Severity P3. Status: code-confirmed.
- Location: `apps/backend/src/app/modules/trpc.authz-matrix.spec.ts:21`
- What happens: the spec lists the public, admin and owner procedures and says "Everything not listed in either table is any signed-in user".
  401 of 548 procedures, 210 of them changing data, are in that unlisted group. A new procedure that should be for admins but uses the
  ordinary check lands there without a failure. A removed admin check on an existing procedure is found.
- Trigger: a developer adds a procedure with `authProcedure` by mistake.
- Evidence: counted from the real router. The REST spec does it better: a new address fails until it is put in a list.
- Attempts to disprove: the lint rules do not look at the role. Checks inside a controller are not visible to the matrix.
- Direction: add the fourth list (names of procedures that any signed-in user may call to change data).

### A15-7 TEST GAP: scheduled jobs that no spec runs

- Severity P3. Status: code-confirmed by name search.
- Location: `apps/backend/src/app/jobs/handlers/dashboard-stats.handlers.ts:15`, `apps/backend/src/app/modules/billing/usage-limits.ts:604`,
  `apps/backend/src/app/jobs/handlers/receipts.handlers.ts`, `apps/backend/src/app/jobs/handlers/boundaries.handlers.ts`
- What happens: nothing runs (a) the nightly dashboard job, with its choice of workspaces, its "one workspace fails, the rest go on" rule and
  its calculation of the next 02:30 UTC; (b) the check of plan limits over all workspaces; (c) the job that acknowledges older gifts in
  portions and queues its own next portion (only the controller method below it is tested); (d) the sweep of unmatched boundaries. For
  these the wiring "do the work, then schedule the next run" is untested. The inner functions of the other scheduled jobs are tested.
- Trigger: any change of these handlers.
- Evidence: no spec contains the handler names, `checkAllUsageLimits`, or the job names outside the list in `cron-registry.spec.ts`.
- Attempts to disprove: `computeDashboardSnapshot` and `checkTenantUsage` themselves are tested; the parts named above are not.
- Direction: one table-driven spec that runs every scheduled job twice through the job dispatcher and checks that exactly one next run exists.

### A15-8 TEST GAP: no common test of save and leave for the edit forms

- Severity P3. Status: code-confirmed.
- Location: `apps/frontend/src/app/experiences/teams/ui/team-form.spec.ts:1`, `apps/frontend/src/app/services/unsaved-changes-guard.ts:93`
- What happens: sixteen pages have a leave question and implement the same four rules by hand: one save at a time; typed text survives; a refused save keeps
  the text; no question after a delete. Each has its own spec with a different part of the rules, so 21 past defects of this class came
  back page by page, and A15-2 and A15-3 are the next ones.
- Trigger: a new form or a change to one of them.
- Evidence: `apps/frontend/src/app/routing/own-page-per-record.spec.ts` shows that such a common test works: it covers all edit routes for one rule.
- Attempts to disprove: the helper `saved-form.ts` has users on three pages only.
- Direction: one table-driven spec over all forms, like the spec above.

### A15-9 TEST GAP: the coverage limits do not see untested files

- Severity P3. Status: code-confirmed. The backend half is known (comment in `verify.yml`).
- Location: `.github/workflows/verify.yml:183`, `apps/backend/vite.config.ts:88`, `docs/TESTING.md` section 8
- What happens: the backend has limits but CI never runs them. The other four projects count only files that a spec loads, so a new page
  without any spec changes nothing. The frontend limit for branches is 38 percent.
- Trigger: a change that adds a file without a test.
- Evidence: name search found frontend files that no spec names, among them `base-duplicates-manager.ts`, `join-link-card.ts`,
  `phone-verification.ts`, `donations-residency-card.ts`, `boundaries-settings.state.ts` and `bulk-actions.controller.ts`. Some run through a parent.
- Attempts to disprove: `docs/TESTING.md` states both facts.
- Direction: run the backend limits in CI; count all source files in the other projects.

### A15-10 TEST GAP: no browser test for the phone app, imports, merges or card payments

- Severity P3. Status: code-confirmed. Partly known (REVIEW8 TST-8, REVIEW11 T11-22).
- Location: `apps/frontend-e2e/src/core-journeys.spec.ts:67`
- What happens: the browser tests cover sign-in, sign-up, a public form, a campaign limit, a newsletter and a donation without Stripe.
  Not covered in a real browser: a volunteer who records results without a signal, reloads and sends them later; an import of a file; a merge;
  Back followed by "Keep editing" (the repair report asks for a manual check of item 203); a payment with real Stripe pages or signed events.
- Trigger: a fault that only shows when browser, server and worker run together.
- Evidence: list of tests in the three spec files.
- Attempts to disprove: component and database specs cover the parts separately. `docs/TESTING.md` section 9 keeps the list short on purpose.
- Direction: add one journey for the phone app without a signal; it stores work that exists nowhere else.
- Update 2026-12-26: that journey exists (`apps/frontend-e2e/src/companion-offline.spec.ts`). The other gaps remain.

## 4. Assessment of the tests written in 0db6efbdb

New spec files run against the old code:

| Project   | Spec files | Files that cannot load there (new module) | Tests with a new title | Fail on old code | Pass on old code |
| --------- | ---------- | ----------------------------------------- | ---------------------- | ---------------- | ---------------- |
| frontend  | 133        | 6                                         | 839                    | 592              | 247              |
| companion | 10         | 0                                         | 117                    | 61               | 56               |
| common    | 11         | 1                                         | 164                    | 74               | 90               |
| uxcommon  | 8          | 0                                         | 25                     | 17               | 8                |
| backend   | 140        | 1                                         | 1169                   | 713              | 456              |
| Total     | 302        | 8                                         | 2314                   | 1457             | 857              |

- Of the 857 that pass on the old code, about 403 are older tests whose title is built from a template, 154 are marked as controls, and about 300
  are extra tests around the repaired behaviour (boundary values, refusals, neighbouring cases). They are useful, but they are no proof of a repair.
- 1207 of the 1457 failures are failed assertions. The others fail because a method, column or export did not exist yet.
- Every repaired defect that names a test has at least one test that fails on the old code. Eight that a script could not match were checked by hand:
  31, 47, 50, 92, 146, 181, 239 and 240 have failing tests. For 47 these are the two older tests of `merge-activity.regression.spec.ts`,
  which were extended and keep their titles.
- Assertions on mocks: 126 of the 140 changed backend specs use the real database. Among all 302 files only two consist almost completely of
  checks "was called": `navbar.poll.spec.ts` and `mailbox-polling.spec.ts`. The number of requests is the behaviour there, so this is right.
- `migrations/review12-schema.spec.ts` passes on the old code because it tests the migration, which was present in the run.
- Section 7 of the repair report (changed assertions) was read in full. Each changed value belongs to the defect it names. Two are weaker than
  before: `task-view.spec.ts` accepts anything as the second argument of three requests, so it no longer notices a wrong request option; and
  the billing deletion spec compares a set of cancelled ids, so it no longer notices that one gift is cancelled twice (harmless at Stripe).
  Neither hides a defect today. The replaced `updateTurf({ status })` assertion has a new one in `turf-and-shift-races.spec.ts`.

## 5. Access lists and query budgets

| Spec                                                            | Result                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modules/trpc.authz-matrix.spec.ts`                             | Entries are real: names are compared with the router in both directions, and each refusal is called with a real session. Limits: A15-6; it proves refusals only; checks made inside a controller are not covered.                                           |
| `fastify.server.rest-access.spec.ts`                            | Entries are real: the list is compared with the addresses that the server registers. The specs that the texts name exist. Public addresses are listed but not called, as the file says.                                                                     |
| `lib/query-budgets.spec.ts`                                     | Real, with a check that all records were handled. Five operations only: bulk tag, tag list, areas, inbox page, people page. Imports, merges, list refresh and recipient selection have no such limit.                                                       |
| `lib/tenant-isolation-api.spec.ts`                              | Real, each router with an "own record" control. Covers people, households, donations, emails, files, exports and newsletter images. Other routers rely on the row-level rule, which `rls-tenant-isolation.spec.ts` checks for every table with `tenant_id`. |
| `lib/campaign-isolation-api.spec.ts`, `lib/file-access.spec.ts` | Real, with controls.                                                                                                                                                                                                                                        |
| `it.fails` register                                             | Two entries, both in `quick-search.spec.ts`, both an accepted owner decision. No skipped or "todo" tests.                                                                                                                                                   |

## 6. Rejected suspicions

- "Task goes over its deadline" marks the task before it enrolls the person, so an error loses the start: the comment says that this is intended.
- Tag or issue rename does not change `campaigns.canvass_issues`: these are free text and never become tags.
- Merge keeps or drops the import id wrongly: handled for people, households and companies. A merge of a record into itself is refused.
- Names joined with NULL: all current queries use COALESCE.
- Update schemas write defaults: 31 schemas called with an empty object, none adds a key.
- Edit pages keep the previous record for teams, events, shifts, campaigns, lists, newsletters: each record now gets its own page.
- `email-activities`, `person-campaign-facts`, `person-connections` show an outdated answer: all check the current record.
- `UnauthorizedError` used for a missing permission: all uses are about sign-in.
- Event registrations are not in the history of the event: they are logged under their own name on purpose, with their own label in the log.
- A Viewer can ask for an upload address (a read procedure): the file cannot be registered, and an unused upload is deleted by a job.
- `donations/controller.ts` multiplies a credit tier by 100 without rounding: the tiers have no effect at all (A03-6).

## 7. Coverage ledger

| Area                                                                        | Depth                   | Note                                                                        |
| --------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------- |
| Repair report, sections 1, 5, 6, 7                                          | partial                 | root causes in shortened form; section 7 in full; 5 and 6 searched by topic |
| REVIEW1 to REVIEW11                                                         | skimmed                 | searched by topic                                                           |
| Specs changed by 0db6efbdb                                                  | partial                 | all executed on old code; a sample read                                     |
| tRPC matrix, REST access, query budgets                                     | full                    | read and executed                                                           |
| Tenant, campaign and file isolation specs                                   | partial                 | outline read, executed                                                      |
| Edit forms (team, campaign, event, shift, person, household, company, list) | full for save and leave |                                                                             |
| Job handlers                                                                | partial                 | all catch blocks and mail paths                                             |
| Activity log names                                                          | full                    | all writers and readers                                                     |
| Companion app                                                               | skimmed                 | only through its tests                                                      |
| Website, infrastructure workers                                             | none                    |                                                                             |

## 8. Not examined and limits

- No complete suite and no coverage report was run; statements about missing tests come from name searches.
- The 145 bugs of the two earlier commits are not in the class counts, because their messages do not name each bug.
- No browser and no real Stripe, SendGrid, Postmark, Google or Microsoft service was used.
- The five other places of A15-4 and the other forms of A15-3 were read, not executed.
