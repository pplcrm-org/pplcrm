# 08 Migration and deployment compatibility

Audit of commit 6cc9539ea (main and production). Agent 08.

## 1. Scope and method

Read in full: every dated migration and the baseline, the migration runner, the deploy, infrastructure and verify workflows, the Dockerfile, the Bicep files, the three edge Workers and their settings, `env.ts`, the start and stop code of the backend, the job worker, the health routes, the offline storage and service worker of the volunteer app, and the go-live and production checklists.

Checks that were run, all on a local test database (Postgres 18):

- All 43 migrations on an empty database.
- Demo data in four workspaces, then all migrations after 2026-09-08 reversed and applied again.
- The December 23 and 24 migrations on generated data: 100,000 people, 40,000 households, 200,000 door results, 400,000 activity rows, 1.5 million newsletter events, 250,000 engagement rows, 100,000 automation enrollments, 50,000 gifts, 2,000 open shifts, 20,000 delivery requests.
- The whole backend test suite of the previous large release (0e8397e0e) against the current database schema. The scratch copy of that release used the current migrations.
- A comparison of procedures, REST routes, input schemas, job payloads, signed tokens and browser storage between 0e8397e0e and 6cc9539ea.
- The input that the current web and volunteer apps send, given to the schemas and services of 0e8397e0e.

## 2. Business invariants checked

| Invariant                                                                | Where enforced                                                       | Result                                                                                                                                                       |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every migration works on an empty database                               | `verify.yml`, Postgres 16                                            | Holds. Local run: 0.8 s                                                                                                                                      |
| Every migration works on a database with data, and keeps that data       | Migration files                                                      | Holds. Schema equal after down and up; data differs only where a migration fills a new column or table                                                       |
| A failed migration changes nothing and blocks the release                | One transaction for all pending files; `migrate` job before `deploy` | Holds                                                                                                                                                        |
| Migrations do not lock tables for long                                   | `lock_timeout` 10 s, slowest copy first                              | Holds. 7.3 to 8.4 s in total on the generated data, of which 6.2 to 6.4 s is the copy of newsletter addresses, which blocks only the deletion of newsletters |
| The previous release works on the new schema                             | Additive migrations, defaults on new NOT NULL columns                | Holds. 4,765 of 4,769 old tests pass. Three failures only compare column or table lists; the fourth passes when run again                                    |
| Jobs queued by the previous release are understood by the new one        | `job-payloads.ts`                                                    | Holds. Only new job types and optional fields were added                                                                                                     |
| Results stored on a phone by an older volunteer app are accepted         | `canvassing.schema.ts`, `canvass-queue-storage.ts`                   | Holds                                                                                                                                                        |
| Open pages of an older web app keep working or say what to do            | Router input schemas, `stale-bundle.ts`                              | Holds, except the known cases in section 4                                                                                                                   |
| New tables are closed to other workspaces and usable by the runtime role | Policy in each migration, default privileges                         | Holds. As the runtime role: 0 rows without a workspace, 0 rows for another workspace, all rows for its own. All 81 sequences are usable                      |
| A release is reported as done only when the new build answers            | Smoke test compares the commit                                       | Holds                                                                                                                                                        |
| The documented way back to an earlier build leaves a working system      | `deploy/PROD-CHECKLIST.md` section 9                                 | Does not hold, see A08-1                                                                                                                                     |
| A migration name that would stop the release is found before the merge   | `check-migration-names.mjs` in `verify.yml`                          | Holds for pull requests only, see A08-2                                                                                                                      |

## 3. Findings

### A08-1 The documented rollback of the backend leaves the newer web and volunteer apps on an API that misreads them

- Severity: P3. Status: reproduced.
- Places: `deploy/PROD-CHECKLIST.md:341`, `apps/frontend/src/app/shared/components/datagrid/controllers/bulk-actions.controller.ts:247`, `apps/companion/src/app/canvass/canvass-survey.ts:574`, `apps/frontend/src/app/experiences/emails/services/emails-service.ts:157`, `apps/frontend/src/app/services/api/donations-service.ts:109`.

What happens. The checklist says how to go back to an earlier backend image, and says that an earlier build normally runs on the newer schema. That is true for the database. It does not say that the CRM app, the public forms site and the volunteer app stay on the newer version, because they are published separately to Cloudflare. Input fields that the older backend does not know are removed without an error. With the current apps and the backend of 0e8397e0e:

1. "Export selected" exports the whole list whenever the file is made by the server and not in the browser. The app sends the ticked rows in `selectedIds`; the older backend drops that field and receives no filter.
2. A door survey of a resident recorded as 65 or older sets that answer to "no". The app leaves `senior` out when the volunteer did not touch it; the older backend reads a missing value as "no" and clears the stored answer.
3. Deleting an email for good and reading a donor's gift totals fail with an input error.

Trigger. An operator follows the rollback step with an image from before commit 0db6efbdb. Then a staff member exports ticked rows, or a volunteer saves a survey. An ordinary release is not affected, because it publishes the backend first.

Evidence. Old schema with the new export input returns `{entity, options}` without `selectedIds`. A copy of the old canvassing test, changed to send the survey as the current app does, fails:

```
AssertionError: expected false to be true // Object.is equality
expect(corrected.senior).toBe(true)
```

Attempts to disprove. The deploy order was read: no release puts a new app before the new backend. The smoke test stops the publication of the apps when the backend does not start, so that case is safe as well. No other rollback instruction for the apps was found in `deploy/` or the skills. The value `senior: true` was stored and checked earlier in the same test (the control).

Reproduction. In a scratch copy of 0e8397e0e: `rollback-senior.spec.ts`, test "records deceased, a data-error task, and the senior band from the door". It is not in the repository, because the defect needs the older source.

Suggested regression test. None in code. Rehearse the written steps once.

Suggested direction of repair. Add to the checklist: put the CRM app (Pages), the forms Worker and the volunteer Worker back to the deployment of the same commit, before the backend. The forms and volunteer Workers and Pages keep earlier deployments for this.

### A08-2 A push straight to main can carry a migration name that stops the release

- Severity: P3. Status: reproduced. Already in the repair report as an open item.
- Places: `.github/workflows/verify.yml:60`, `apps/backend/src/app/_migrations/2026-12-24-drop-unused-search-indexes.ts:1`.

What happens. The name check runs only for pull requests. The newest migration has a later date than the day of this audit (2026-12-23). A migration that follows the naming rule and carries today's date therefore sorts before one that production has run. All other checks pass, because they start from an empty database. The `migrate` job then stops, and no release goes out until the file is renamed.

Trigger. A developer adds a migration named `2026-12-23-...` and pushes to main without a pull request.

Evidence. On a database that has run all migrations, a copy of the folder with one more file:

```
corrupted migrations: expected previously executed migration 2026-12-24-drop-unused-search-indexes to be at index 42 but 2026-12-23-tasks-note was found in its place.
```

The same file named `2026-12-25-tasks-note` runs (the control).

Attempts to disprove. The pre-commit hook does not run the check. `verify.yml` has no other step that compares with main. The failure is safe: nothing in the database changes and the running version stays. That is why the severity is P3.

Reproduction. Scratch script `mig-copy.mts` with the folder `migcopy`.

Suggested regression test. Run the check in `verify.yml` for a push as well.

Suggested direction of repair. On a push, compare with the commit before the push (`github.event.before`).

## 4. Rejected suspicions

- The new unique indexes and checks refuse writes of the previous release: the old suite passes on the new schema. Two simultaneous first results of one volunteer can fail in the old release; the phone sends them again.
- Dropping `search_vector` breaks the previous release: that release names the column only in types, comments and tests.
- Newsletters sent while an older build runs have no saved recipients: "Resend to people who did not open" also uses the delivery events.
- Confirmation links in emails sent before the release stop working: the older link already carries the address that the new code needs.
- Upload handles, sender verification links, sessions and volunteer sessions changed format: they did not.
- A new job type claimed by the older worker is lost: the overlap is seconds long and jobs are tried again later; `trigger_donation_recorded` has eight attempts for this.
- The email of a paid donation form stays held when the older worker handles the payment: needs a payment that starts on the new version and is claimed by the old worker while it shuts down. No path longer than the overlap was found.
- `schema.sql` contains `SET transaction_timeout`, which Postgres 16 does not know: the baseline removes that line.
- `UPDATE` followed by `ALTER TABLE` in one transaction fails on waiting trigger events: there is no deferrable key in the schema.
- Lost chunks after a release: the web app reloads, and the volunteer app keeps the files of the previous release.
- Database connections during the overlap of two revisions: at most 30 of 35.
- An empty Container App id removes the alerts: the deployment is incremental and only skips them.
- The Zapier app no longer fits the API: fields, routes and answers agree.
- Known from the repair report and not reported again: open pages of the older app get an input error for a donor's gift totals; deleting an email that is already in Trash does nothing there; a household "do not contact" answer saved by the older release during the rollout marks nobody (a past, single event).

## 5. Coverage ledger

| Area                                                           | Depth        | Note                                                                            |
| -------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------- |
| Dated migrations and baseline loader                           | full read    | Run on empty, demo and generated data                                           |
| `schema.sql`                                                   | partial      | Checked through the resulting database: policies, privileges, keys, constraints |
| Migration runner and command line                              | full read    |                                                                                 |
| `deploy.yml`, `deploy-infra.yml`, `verify.yml`, `tools/deploy` | full read    |                                                                                 |
| Dockerfile, Bicep, Worker settings and code                    | full read    |                                                                                 |
| `env.ts` against the deployed settings                         | partial      | Only names in the checklists; the settings themselves were not read             |
| Start, stop, health and job worker                             | full read    |                                                                                 |
| Changes to job payloads and webhook handling since 0e8397e0e   | full read    |                                                                                 |
| Changes to routers and shared schemas since 0e8397e0e          | full read    |                                                                                 |
| Volunteer app: offline data and service worker                 | full read    |                                                                                 |
| Web app: stale files and stored state                          | partial      | Files that use browser storage and changed since 0e8397e0e                      |
| Zapier app                                                     | full read    |                                                                                 |
| `tools/ops`                                                    | not examined |                                                                                 |

## 6. Not examined and limits

- Production, Azure, Cloudflare and GitHub settings were not opened. `.env*` files were not read.
- Migrations were run on Postgres 18 only. A local Postgres 16 could not start in the sandbox. `verify.yml` uses Postgres 16.
- Times come from a development computer. The production server is smaller, so they will be longer there.
- The older release was tested by its own backend suite. Its web and volunteer apps were compared by reading, not run.
- The overlap of two running revisions was read and not simulated with two processes.
