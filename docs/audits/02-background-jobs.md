# Audit 02: Background jobs, workers, concurrency and retries

Code examined: commit `6cc9539ea`. No production code was changed.

## 1. Scope and method

Scope: `apps/backend/src/app/lib/jobs/**` and `apps/backend/src/app/jobs/**`, and the services that the
handlers call where the job flow goes there (imports, lists, geocoding, boundary matching, company lookups,
mail sending, shutdown).

Method: the invariants were written down first, then each handler was read against five questions: what happens
when it runs twice, when the process stops halfway, when the workspace is deleted or paused in between, when the
record is deleted in between, and when the previous release queued the payload. Suspicions were tested against the
code that could disprove them. Three findings were reproduced with specs on the local test database. Mail and
storage were replaced by fakes. Two real worker processes were not run next to each other.

## 2. Business invariants checked

| Invariant                                                                                             | Where enforced                                                                 | Result                                                                 |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| A job row is claimed by one worker at a time                                                          | `lib/jobs/job-claim.ts` (row lock, skip locked)                                | Holds                                                                  |
| A run that lost its row cannot write the row's final state                                            | `settleClaimedJob` in `lib/jobs/worker.ts`                                     | Holds for the job row. The import record is not covered: A02-1         |
| One workspace cannot take all worker slots                                                            | in-flight limit in `lib/jobs/worker.ts`                                        | Holds                                                                  |
| A recurring job has one waiting next run                                                              | `lib/jobs/reschedule.ts` (lock per type, check for a waiting row)              | Holds, also on retry and on restart                                    |
| An import row is stored once                                                                          | compare-and-set on `processed_row_offset`, in the same transaction as the rows | Holds                                                                  |
| One import has one job until it ends                                                                  | `enqueueImportContinuation`                                                    | Broken in one case: A02-1                                              |
| A record reads "failed" only when no retry is left                                                    | failure hooks in `jobs/failure-hooks.ts`                                       | Holds for imports, receipts and newsletters. Broken for exports: A02-2 |
| A record "in progress" without a job is given up                                                      | `lib/jobs/unfinished-records.ts`                                               | Holds                                                                  |
| An abandoned export is not turned into a completed one                                                | `ExportsRepo.updateStatus`                                                     | Holds for a late finish of the same run                                |
| A newsletter is sent to a person at most once                                                         | claim before sending in the newsletter handler                                 | Holds                                                                  |
| An automation email with an unknown result is not sent again                                          | delivery marker in the workflow handler                                        | Holds                                                                  |
| Mail refused only by the hourly limit is postponed and uses no attempt                                | `lib/mail/send-or-drop.ts`, `JobPostponedError`                                | Holds                                                                  |
| Nobody gets two reminders for the same start time                                                     | `lib/jobs/reminder-jobs.ts`, under the event lock                              | Holds                                                                  |
| A workspace deletion and its clean-up jobs are stored together, and a cancelled deletion is respected | `jobs/handlers/maintenance.handlers.ts`                                        | Holds                                                                  |
| A lookup result is stored only for the address that was looked up                                     | `lib/gis/geocoding.ts`                                                         | Holds                                                                  |
| Paid lookups stay within the daily limits                                                             | `lib/gis/geocode-limits.ts`                                                    | Holds                                                                  |
| Retention sweeps delete the stored file first and the row afterwards                                  | `jobs/handlers/maintenance.handlers.ts`                                        | Holds                                                                  |
| Payloads queued by the previous release are still accepted                                            | `lib/jobs/job-payloads.ts`                                                     | Holds: every new field is optional                                     |
| The operator is told about stuck work, and only then                                                  | `handleOpsWatchdog`                                                            | Broken after a large import: A02-3                                     |

## 3. Findings

### A02-1. One import can get two jobs, and the import can then stop before the last rows

- **Severity:** P2. **Status:** reproduced. Not listed in the earlier repair report.
- **Location:** `apps/backend/src/app/jobs/handlers/import.handlers.ts:654-700` (the check for another job) and
  `:916-937` (the failure hook); `apps/backend/src/app/lib/jobs/worker.ts:668-692` (the row is put back at shutdown).
- **What happens:** An import of more than 20,000 rows runs in parts. At the end of a part,
  `enqueueImportContinuation` looks for another job of the same import and leaves its own row out of that search.
  If its own row was put back in the queue while the part was still running, that row is itself the other job. The
  check does not see it and a second job is queued. Both jobs then work on the same rows. No row is stored twice,
  because the compare-and-set makes one of them fail. The losing job fails on each attempt that meets the other
  one. On its last attempt the failure hook marks the import "failed" without looking at the other job. The other
  job sees the losing one as a rival and does not queue the next part. The remaining rows then have no job. The
  user sees "failed" and is offered "Try again", which starts the whole file again. Companies, households and
  tasks are not deduplicated, so their first rows are stored a second time.
- **Trigger:** A deploy or restart during an import of more than 20,000 rows, when the running part ends after the
  row is put back (15 seconds after the stop signal) and before the process is stopped (25 seconds). The other way
  in is a part that runs longer than 15 minutes.
- **How likely:** Rare. The window is about ten seconds, and one part of 20,000 people took 28 seconds locally. The
  final loss also needs the losing job to use up its attempts and the two jobs to meet at the end of a part. The
  severity is P2 because of the result, not the frequency.
- **Evidence:** the spec below, and the unconditional update for `attempts-exhausted` in the failure hook.
- **Attempts to disprove:** The compare-and-set prevents double rows inside one import, but not the second job. The
  check for unfinished records does not add a job, it only gives up the import. The delay of 90 seconds for a
  released row keeps the two runs apart in time, but not the two queued jobs.
- **Reproduction:** `apps/backend/src/app/jobs/handlers/import-two-jobs.audit02.spec.ts`, 2 failed, 1 passed
  (control). Messages: `expected [ '3', '4' ] to deeply equal [ '3' ]` and
  `expected { status: 'failed', …(1) } to deeply equal { status: 'processing', …(1) }`, where the received value
  also has `jobsForTheLastTwoRows: 0`.
- **Suggested regression test:** the two failing tests of that spec.
- **Direction of repair:** Count the own row as another job when this worker no longer holds it. Let the failure
  hook leave an import alone while another job for it is waiting or running.

### A02-2. An export reads "Failed" while the worker is still going to try again

- **Severity:** P3. **Status:** reproduced. Not listed in the earlier repair report.
- **Location:** `apps/backend/src/app/jobs/handlers/export.handlers.ts:661-667`, `:492`;
  `apps/backend/src/app/modules/exports/repositories/exports.repo.ts:62-82`.
- **What happens:** The handler marks the export "failed" on every failed attempt, also when two attempts are left.
  The next attempt runs after 30 seconds and sets it back to "processing", and it can complete. In between the
  Exports tab says "Failed". The tab reads the list only when it is opened, so it keeps showing "Failed" until the
  user opens it again. Later the user gets an "Export ready" message for an export that was shown as failed.
- **Trigger:** A short storage or database error during a background export, while the user looks at the Exports tab.
- **Evidence:** the spec below. The import handler avoids the same thing on purpose: its failure hook says that an
  import is marked failed only once no retry is left. Exports have such a hook too (`:710`), so the write in the
  handler is not needed for the final failure.
- **Attempts to disprove:** The worker does retry export jobs (three attempts). `updateStatus` refuses only
  "failed" to "completed", and the retry passes through "processing" first. Nothing is lost, so P3.
- **Reproduction:** `apps/backend/src/app/jobs/handlers/export-retry-status.audit02.spec.ts`, 1 failed, 1 passed
  (control). Message: `expected 'failed' not to be 'failed'`.
- **Suggested regression test:** the failing test of that spec.
- **Direction of repair:** Leave the final status to the failure hook. `export.handlers.failures.spec.ts` expects
  "failed" directly after one attempt and has to change with it.

### A02-3. Address lookups that wait on purpose are reported as a stuck queue, and hide a real one for six hours

- **Severity:** P3. **Status:** reproduced. Follows from the recent repair that gave address lookups the lowest
  priority. Not listed in the earlier repair report.
- **Location:** `apps/backend/src/app/jobs/handlers/ops.handlers.ts:97-106` and `:149-153`;
  `apps/backend/src/app/lib/jobs/job-claim.ts:36`; `apps/backend/src/app/lib/gis/geocode-queue.ts:153-179`.
- **What happens:** The watchdog reports a backlog when the oldest due job has waited over 15 minutes. It counts all
  job types. An import queues one address lookup per new household, all due at once, and since the repair they run
  only while nothing else is due. By the code's own figure 50,000 take about two hours, so about 6,000 take
  15 minutes. The operator gets "Queue backlog" although the queue works as intended. The same alert is then held
  back for six hours. If ordinary work gets stuck in that time, no backlog email is sent.
- **Trigger:** An import that adds more than about 6,000 new addresses in a workspace on the plan that includes
  geocoding, or a change to that plan with that many addresses not yet looked up.
- **Evidence:** the spec below.
- **Attempts to disprove:** Start times are spread only when a daily limit is reached; the default limit is 25,000
  a day per workspace, so 6,000 lookups are all due at once. Before the repair the same alert was correct, because
  other work waited behind the lookups too. A worker that stops completely is still found through
  `/healthz/worker`, and failed jobs are always reported. Only the backlog alert is affected, so P3.
- **Reproduction:** `apps/backend/src/app/jobs/handlers/ops-backlog-lookups.audit02.spec.ts`, 2 failed, 1 passed
  (control). Messages: `expected 1 to be +0` (false alert) and `expected +0 to be 1` (real backlog not reported).
- **Suggested regression test:** the two failing tests of that spec.
- **Direction of repair:** Leave jobs with the address lookup priority out of the backlog check, or give them their
  own, much longer limit and their own suppression key.

## 4. Rejected suspicions

- **A company lookup overwrites what staff typed meanwhile.** Real, but it is finding A01-3 of audit 01, which has
  the reproduction (`companies-enrichment.audit01.spec.ts`). Not counted twice.
- **Boundary matching races with a new geocode result.** The window is short, and the following result writes the
  areas again.
- **The unused-upload sweep deletes files in use.** Both upload paths use their own key prefix, and used files are
  named by `data_imports.source_file_key` or `files.storage_key`.
- **The workspace wipe misses a storage folder.** All seven prefixes that the code builds are covered.
- **An import part regularly exceeds 15 minutes.** 20,000 people took 28 seconds locally, plus at most 120 seconds
  for the email domain checks.
- **Demo attachments are not retried after a storage error.** The handler catches the error for each file and says
  that the row stays without a file. It is sample data and a deliberate choice.
- **A repeated reminder after the switch is turned off and on.** `rescheduleReminders` reads the finished jobs and
  leaves out people already reminded of the same start time.
- **`scheduleNextRun` starts a second chain when the job is retried.** The check for a waiting row prevents it.
- **Scheduled newsletters or automation steps block each other in a batch.** Every error that can be reached is
  handled per record, and paused or refused records are moved to a later time.
- **Stored payloads of the previous release are refused.** All new fields are optional, and the old import payload
  still has its handler.
- **Shutdown gives an attempt back, so a job that always stops the process would repeat without end.** No input was
  found that still causes such a stop; the export stream case is repaired.
- **`purge_canvass_pings` stops for all workspaces after one error.** No error that can be reached was found.
- **A recurring job type added by a release can be claimed by the old version during the overlap.** Possible in
  principle, but this release adds no such type. The same risk for trigger jobs is already recorded.
- **Lists that stay "refreshing" and receipts that stay "generating".** Already recorded as open in the repair
  report.
- **The year-end run executed twice.** Only its counters are affected; donors with a document are left out.
- **The task digest is sent twice after a crash.** Known class: a crash between sending and recording.

## 5. Coverage ledger

| Area                                                                                                          | Depth     | Note                                                                       |
| ------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------- |
| Job engine in `lib/jobs/` (claim, worker, reschedule, registry, errors, hooks, unfinished records, reminders) | full read |                                                                            |
| `lib/jobs/webhook-worker.ts`                                                                                  | partial   | Loop, claim and shutdown (lines 1-420). Event handling belongs to audit 03 |
| All handlers in `jobs/handlers/` and `jobs/job-handlers.ts`                                                   | full read |                                                                            |
| `lib/jobs/job-payloads.ts` against older payloads                                                             | full read | Compared with the diff of the last release                                 |
| Imports: intake, records, people importer                                                                     | full read |                                                                            |
| Imports: households, companies, tasks importers                                                               | partial   | Only the compare-and-set and the error path                                |
| Exports: handler and repository                                                                               | full read |                                                                            |
| Geocoding, daily limits, boundary jobs                                                                        | full read |                                                                            |
| Lists refresh, company lookup, usage limits, dashboard statistics                                             | partial   | The parts that jobs run                                                    |
| Reminder and confirmation jobs, with the two event controllers                                                | partial   | Only the parts that queue them                                             |
| Shutdown (`main.ts`, `shutdown.ts`)                                                                           | full read |                                                                            |
| Mailbox sync services                                                                                         | skimmed   | Only how the jobs call them; audit 06                                      |

## 6. Not examined and limits

- Event handling in `webhook-worker.ts` after line 420, invoice shapes and refunds (audit 03).
- The mailbox sync services themselves (audit 06).
- Two real processes running next to each other during a deploy. This was reasoned from the code.
- Timing on production hardware and on PostgreSQL 16. Local tests ran on version 18.
- A02-1 was reproduced by putting the job row back directly, not by stopping a real process.
