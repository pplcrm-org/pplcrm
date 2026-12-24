# 01 Database integrity: PostgreSQL, Kysely, transactions

Audited version: 6cc9539ea. Agent 01.

## 1. Scope and method

Read in full: the base repository and controller, the merge and savepoint helpers, and the repositories, services, controllers and routers of persons, households, companies, tags, lists, teams, tasks and activity (exceptions are in sections 5 and 6). The foreign keys, unique indexes, checks and triggers were read from a database built by all migrations, not only from the migration text.

Method:

- Compared the constraints of the live schema with what the code assumes.
- Three scans of the TypeScript syntax trees: (1) awaited calls inside a function with a required transaction that do not receive it (36 hits), (2) the same for an optional transaction (86 hits), (3) methods with two or more writes outside a transaction. Every hit of scans 1 and 2 was read. For scan 3, the hits in this scope were read.
- For each multi-step write: what happens on a failure between the steps, on a repeat, and when two requests run together.
- Every finding below has a test that asserts the correct behaviour and fails today, with a passing control for the same path.

No defect of severity P0 or P1 was found in this scope.

## 2. Business invariants checked

| Invariant                                                                                | Where enforced                                                | Result                                                                |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------- |
| A row refers only to rows of its own workspace                                           | Foreign keys on (id, tenant_id); checks in the services       | Holds                                                                 |
| Two opposite merges cannot delete both records                                           | `lib/merge-pair.ts`, rows locked in id order                  | Holds for persons, households, companies                              |
| Everything that refers to a merged person, household or company moves to the kept record | The three merge repositories                                  | Holds                                                                 |
| A tag merge keeps every assignment of the source tag                                     | `tags.repo.ts` `mergeTags`                                    | Fails when an assignment is being saved at the same time (A01-6)      |
| A person has a tag at most once                                                          | Primary key `map_peoples_tags_pk`                             | Holds, but the bulk action fails instead of skipping (A01-5)          |
| Team membership follows the volunteer status, not a tag                                  | `persons.volunteer_status`; `teams/controller.ts`             | Fails on removal of a tag or issue called "volunteer" (A01-1)         |
| "Saved" means the row was changed                                                        | `BaseRepository.update` returns undefined when no row matches | Fails: callers do not check it (A01-2)                                |
| Google data fills only blank company fields                                              | `companies-enrichment.service.ts`                             | Fails if the user saves during the lookup (A01-3)                     |
| The address, its fingerprint, slug and map lookup agree                                  | `households.service.ts` `update`                              | Fails when the second step fails (A01-4)                              |
| Deletes and merges are in the activity log                                               | Controllers and services                                      | Partly (A01-7)                                                        |
| The placeholder household cannot be edited, merged or deleted                            | `getPlaceholderIds` checks in households                      | Holds                                                                 |
| Work inside a transaction uses that transaction                                          | Optional `trx` parameter                                      | Holds in this scope                                                   |
| `date`, `numeric` and `bigint` values are converted before arithmetic                    | Conversion at each reader                                     | Holds for the columns checked (files, attachments, shifts, campaigns) |

## 3. Findings

### A01-1 Removing a tag or an issue called "volunteer" removes the person from every team, without a notice

- Severity: P2. Status: reproduced. Partly known: the repair report records the plain tag case as not repaired. New here: it also happens for an issue, and when the person does not have the tag at all.
- Where: `apps/backend/src/app/modules/persons/services/person-tags.service.ts:239`; callers `apps/frontend/src/app/experiences/persons/ui/person-form.ts:659` and `:693`, `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:253`; the tag is added by `apps/backend/src/app/modules/volunteer-events/controller.ts:710`.
- What happens: `detachTag` compares only the name with "volunteer". It then deletes all team memberships of the person and clears the captain of each team they lead. It looks neither at the type nor at whether anything was removed. The person keeps `volunteer_status = 'active'`. The removals are not in the activity log.
- Trigger: a person signs up for a volunteer shift on the public page, which adds the tag "volunteer". Staff later remove that tag on the person's page. The page says nothing about teams. A Zap that removes the tag does the same, also for people who do not have it.
- Evidence: the comment in `person-form.ts:657` says that removing a tag is "the plain path with no team cascade". The server does the opposite. Only the grid reports the removed teams.
- Attempts to disprove: looked for a type check, a check of `removed`, and a later repair of the membership. There is none. The tag is still created by current code, so this does not need old data.
- Reproduction: `apps/backend/src/app/modules/persons/services/person-tags.audit01.spec.ts`, the three tests that start with "A01-1". Failure: `AssertionError: expected { captain: null, members: +0 } to deeply equal { captain: '…', members: 1 }`. Control: removing "donor" keeps the team.
- Suggested regression test: the same three tests.
- Suggested repair: delete the block after the tag removal. Teams follow `volunteer_status`.

### A01-2 Saving a record that was merged or deleted meanwhile is reported as saved

- Severity: P2. Status: reproduced.
- Where: `apps/backend/src/app/modules/persons/services/persons.service.ts:304`; `apps/backend/src/app/lib/base.controller.ts:235` (companies, tasks, households); `apps/frontend/src/app/experiences/persons/ui/person-form.ts:966`.
- What happens: the UPDATE matches no row and the repository returns undefined. No caller checks this, so the request succeeds. The person page shows "Saved ..." with the changed fields named, but nothing was stored. An "update" entry is also written to the activity log for the id that no longer exists.
- Trigger: one user has a person open. A colleague merges that person into another record, or deletes them. The first user saves.
- Evidence: the entered text is lost, and the message says the opposite. `TeamsController.updateTeam` does check and answers "not found", so the intended behaviour exists elsewhere.
- Attempts to disprove: `assertPersonReferencesInTenant` checks only the household, company and campaign, not the person. The read of the original row gives null and the code goes on. The merge leaves no forwarding from the removed id.
- Reproduction: `apps/backend/src/app/modules/persons/services/save-after-merge.audit01.spec.ts`, two tests "A01-2". Failures: `expected { said: 'reported as saved', …(1) } to deeply equal { said: 'refused', …(1) }` (with one log entry for the missing person), and for a company `expected 'reported as saved' to be 'refused'`. Control: a save of an existing person is stored.
- Suggested regression test: the same tests, plus one for a task.
- Suggested repair: throw `NotFoundError` in `updatePerson` and `BaseController.update` when the update returns no row. The router already passes that message on.

### A01-3 The automatic Google lookup overwrites what a user typed in the company during the lookup

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/companies/services/companies-enrichment.service.ts:357-471`; queued by `apps/backend/src/app/modules/companies/controller.ts:104`.
- What happens: the job reads the company, asks Google with two web requests, and then writes the website, phone, description and industry that were blank in the first read. The write has no "still blank" condition. If Google found nothing, the write puts NULL over the user's text.
- Trigger: opening a company page queues this job when there is no Google answer yet. A user who opens the page and at once enters the website can save while the job waits for Google.
- Evidence: `saveEnrichment` filters only on id and tenant_id.
- Attempts to disprove: there is no version check and no lock. The time window is the duration of the two requests, normally about a second and at most their timeouts, which is why this is P3.
- Reproduction: `apps/backend/src/app/modules/companies/services/companies-enrichment.audit01.spec.ts`, "A01-3". Failure: `expected { website: null, phone: null } to deeply equal { …(2) }`. Control: blank fields are filled when nobody edits.
- Suggested regression test: the same test.
- Suggested repair: write each field with `COALESCE(NULLIF(btrim(column), ''), new value)` in the UPDATE.

### A01-4 A household address edit is stored in separate steps, and a failure of the second step is hidden

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/households/services/households.service.ts:260-353`.
- What happens: the first UPDATE stores the new address and clears the coordinates. A second UPDATE stores the slug, the address fingerprint and `geocoding_status`, and after that the map lookup is queued. There is no transaction. An error in the second step is caught and only logged. The household then keeps the old fingerprint, and keeps `geocoding_status = 'success'` with no coordinates. No lookup is queued. The user sees a successful save.
- Trigger: two staff members give two apartments the same street number and street at the same moment. Both choose the same slug, and the unique index `households_tenant_slug_unique` refuses one. A stop of the server between the steps has the same result.
- Evidence: in the test, 9 of 20 households in 10 overlapping pairs ended in this state.
- Effect: until the nightly recalculation of fingerprints, an import or form with the old address puts people into the moved household. The missing map position is not repaired by that job, and "Try again" works only for the status `failed`, so the household stays off the map until its address is edited again.
- Attempts to disprove: the nightly job in `maintenance.handlers.ts` does correct the fingerprint, which limits that part to a day. No job looks for `success` without coordinates.
- Reproduction: `apps/backend/src/app/modules/persons/services/save-after-merge.audit01.spec.ts`, "A01-4". Failure: `expected [ …(9) ] to deeply equal []`, with rows `Main St, geocoding success, lat null`. The number of rows depends on timing. Control: one address edit replaces the fingerprint.
- Suggested regression test: the same test, or a stubbed `slugExists` that returns false for a used slug, which does not depend on timing.
- Suggested repair: calculate slug, fingerprint and status before the write, and do one UPDATE plus the queueing in one transaction. Retry with another slug on a unique violation.

### A01-5 A bulk tag fails completely when the same tag is being added to one of the people

- Severity: P3. Status: reproduced for people. Code-confirmed for households (same statement).
- Where: `apps/backend/src/app/modules/persons/services/person-tags.service.ts:47-86`; `apps/backend/src/app/modules/households/repositories/map-households-tags.repo.ts:42`.
- What happens: the INSERT leaves out people who already have the tag, but has no ON CONFLICT. A row that another transaction is saving is not visible, so the insert waits and then fails on the unique index. Nobody in the selection gets the tag.
- Trigger: two users add the same tag to overlapping selections together, or one does it while an import or automation adds the tag.
- Evidence: the paths for one person, for imports and for automations all use ON CONFLICT DO NOTHING.
- Attempts to disprove: the statement is atomic, so nothing is half-saved, and trying again works. That is why this is P3.
- Reproduction: `person-tags.audit01.spec.ts`, "A01-5". Failure: `expected 'error: duplicate key value violates u…' to be 'saved'` (constraint `map_peoples_tags_pk`). Control: other tests in the file add tags in bulk successfully.
- Suggested regression test: the same test.
- Suggested repair: add `.onConflict((oc) => oc.doNothing())` to both statements. RETURNING then still lists only the new rows.

### A01-6 A tag merge loses the tag of people who are being tagged at that moment

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:518-642`.
- What happens: the merge copies the assignments it can see, deletes them, and deletes the source tag last. An assignment another transaction has written but not committed is not seen. The final delete waits for that transaction, and then ON DELETE CASCADE removes the new row. The person ends with neither tag, and the other user was told that the tag was added.
- Trigger: a tag is merged while an import chunk or a bulk tag with the source tag is being saved.
- Evidence: the merges of persons, households and companies lock both records first. The tag merge does not.
- Attempts to disprove: the foreign key check of the other transaction holds only a KEY SHARE lock on the tag, which blocks only the final delete. By then the copy is done.
- Reproduction: `person-tags.audit01.spec.ts`, "A01-6", with the real bulk tag and the real merge. Failure: `expected [] to deeply equal [ 'new' ]`. Control: a merge with a committed assignment moves it.
- Suggested regression test: the same test.
- Suggested repair: lock both tag rows with FOR UPDATE in id order as the first statement about tags. The existing order (automations before tags) has to stay.

### A01-7 Bulk deletes and the merges of households and companies are missing from the activity log

- Severity: P3. Status: reproduced for households and companies. Code-confirmed for the bulk deletes of the other records. Partly known: REVIEW6 names the household merge, and REVIEW9 (DATA-9) named the bulk delete of people, which is repaired.
- Where: `apps/backend/src/app/lib/base.controller.ts:180`; `apps/backend/src/app/modules/households/controller.ts:113`; `apps/backend/src/app/modules/households/services/household-duplicates.service.ts:23`; `apps/backend/src/app/modules/companies/controller.ts:203`; `apps/backend/src/app/modules/tasks/trpc.router.ts:61`; `apps/backend/src/app/modules/teams/controller.ts:101`.
- What happens: deleting one household is logged. Deleting several selected ones is not. The same holds for companies, tasks, tags and lists. Deleting a team is never logged. The merge of two people is logged, the merge of two households or companies is not.
- Trigger: select rows in a list and delete them, or merge two households or companies. Nobody can see later who did it.
- Attempts to disprove: `deleteMany` receives no user id, so it cannot write the entry. No database trigger writes activity.
- Reproduction: `apps/backend/src/app/modules/households/bulk-delete-activity.audit01.spec.ts`, three tests "A01-7". Failures: `expected [] to deeply equal [ 'delete' ]` and twice `expected [] to deeply equal [ 'merge' ]`. Controls: a single delete and a merge of people are logged.
- Suggested regression test: the same tests.
- Suggested repair: pass the user to `deleteMany` and write one entry with the count, as persons does. Write a `merge` entry in both merges.

## 4. Rejected suspicions

- Every address edit writes two activity entries: the second update carries no `updatedby_id`, so it is not logged. Tested.
- A blank household lookup can return a real household: the forms store empty text, not NULL, so only a hand-made request matches.
- Two opposite tag merges: Postgres cancels one of them, and nothing is lost.
- Opposite person merges: both rows are locked in id order.
- Receipts, deliveries and turf rows that collide in a merge: handled in the merge repositories.
- Two creations with the same email, slug or company name: the unique index refuses the second, and a retry works.
- Import that runs twice or uses a household or company deleted between chunks: the cursor is compared and set in one statement, and the stored ids are checked again with a lock.
- Undoing an import removes households in use: only empty households are removed, never the placeholder.
- Saving a team makes a former volunteer active again: only when `volunteer_ids` is left out, and the team form always sends it.
- Deleting a team without a transaction: the foreign keys remove or clear the same rows.
- Two board drags that lock tasks in opposite order: Postgres cancels one, and nothing is lost.
- Size and hours columns arrive as text: every sum is converted, and the comparisons work on numeric text.
- `sendReceiptEmail(db, …)` inside a transaction in `receipts.handlers.ts:278`: uses a second connection. Left to the money audit.
- A list save and its refresh job are not in one transaction: already in the repair report, not reported again.

## 5. Coverage ledger

| Area                                                                                 | Depth        | Note                                                                                                          |
| ------------------------------------------------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------- |
| lib/base.repo.ts, base.controller.ts, crud-router.ts, savepoint.ts, merge-pair.ts    | full read    |                                                                                                               |
| lib/tenant-context.ts, domain-events.ts, event-subscribers.ts, tag-rules.ts, slug.ts | full read    |                                                                                                               |
| persons: repositories, merge, tags, duplicates, controller, router                   | full read    | except the grid query                                                                                         |
| persons import                                                                       | partial      | the last part of persons-import.service.ts was skimmed                                                        |
| households: service, merge, tags, duplicates, submitted address, controller, router  | full read    | except the grid query                                                                                         |
| households import                                                                    | partial      | most of both files                                                                                            |
| households/electoral-areas.ts                                                        | partial      | first 230 lines                                                                                               |
| companies: repository, controller, router, enrichment                                | full read    |                                                                                                               |
| tags, lists, teams, tasks, activity                                                  | full read    |                                                                                                               |
| campaigns: person facts and subscriptions repositories, campaigns.repo.ts            | full read    |                                                                                                               |
| Deletion jobs, imported records, import deletion                                     | full read    |                                                                                                               |
| Schema                                                                               | partial      | foreign keys, unique indexes, checks and triggers from the live database; the text of schema.sql was not read |
| Dated migrations                                                                     | partial      | all from 2026-12-19 on, plus 2026-08-22, 2026-09-07 and 2026-09-08                                            |
| Persons and households grid queries                                                  | not examined |                                                                                                               |
| Writes outside a transaction in other modules                                        | skimmed      | listed by a scan; left to the other audits                                                                    |

## 6. Not examined and limits

- `persons-grid-query.repo.ts` and `households-grid-query.repo.ts` (datagrid audit).
- `campaign-areas.repo.ts`, the wiped-workspace jobs, and migrations 2026-08-20, 2026-08-28 and 2026-09-06.
- The tests ran on PostgreSQL 18. Production has version 16. The findings use only locking and constraint behaviour that is the same in both.
- Rows from old versions were not considered, because there are no customers yet.
- The two frontend messages in A01-1 and A01-2 were read in code, not seen in a browser.
