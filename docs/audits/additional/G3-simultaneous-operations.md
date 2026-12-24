# G3 — Simultaneous operations

Commit examined: 6cc9539ea. Date: 2026-12-23. Paths are relative to the repository root. `BE` is `apps/backend/src/app`, `FE` is `apps/frontend/src/app`.

## 1. Scope and method

The question was what happens when two or more operations run at the same time on separate database connections with committed rows. I looked for deadlocks (Postgres error 40P01), missing or duplicate key errors (23503, 23505) that reach a user, duplicates, and lost changes.

- Exploration: temporary specs started the real controllers and job handlers together, 12 to 40 times per combination, with random start differences of 0 to 100 ms, and counted every outcome. These specs had no assertions and were removed. Their counts are quoted below.
- Reproduction: the confirmed defects have specs that assert the correct behaviour and fail today. Each file has at least one control that passes.
- Four existing specs were run as well: `job-claim.concurrency`, `turf-and-shift-races`, `list-refresh-races`, `seats` (35 tests, all pass).

Specs that are part of this report:

| Spec                                                              | Fails | Passes | Findings         |
| ----------------------------------------------------------------- | ----- | ------ | ---------------- |
| `BE/modules/tags/tag-merge-races.auditG3.spec.ts`                 | 2     | 1      | G3-1             |
| `BE/modules/persons/services/import-collisions.auditG3.spec.ts`   | 4     | 3      | G3-2, G3-6, G3-7 |
| `FE/experiences/persons/ui/person-form-overwrite.auditG3.spec.ts` | 1     | 1      | G3-3             |
| `BE/jobs/handlers/automation-during-merge.auditG3.spec.ts`        | 1     | 1      | G3-4             |
| `BE/modules/duplicates/merge-collisions.auditG3.spec.ts`          | 4     | 3      | G3-5, G3-8, G3-9 |

There is no general retry after 40P01, 23503 or 23505. A request answers "Something went wrong". Jobs and Stripe events are tried again by their worker, and a phone sends a door result again when it got no answer for it.

## 2. Business invariants checked

| Invariant                                                         | Where enforced                                             | Result                                         |
| ----------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| A tag merge moves people to a tag that stays                      | `BE/modules/tags/repositories/tags.repo.ts:508`            | Fails with a second merge (G3-1)               |
| Every valid row of a file is stored                               | `persons-import.service.ts`, `importChunkInOneTransaction` | Fails on a deadlock or removed record (G3-2)   |
| A save changes only what the user changed                         | `person-form.ts`, `household-form.ts`                      | Fails (G3-3)                                   |
| A due automation step is carried out                              | `workflows.handlers.ts`                                    | Fails during a merge of the person (G3-4)      |
| What a visitor sends is saved                                     | Public form, event and volunteer services                  | Fails in two cases (G3-5, G3-8)                |
| One address, one household                                        | `submitted-address.ts` for forms                           | Holds for forms, fails for imports (G3-7)      |
| An event never has more places taken than its capacity            | `lockEvent`                                                | Holds, 40 rounds of 2 events and a form        |
| One newsletter is queued once                                     | `claimForSending`                                          | Holds, 25 rounds of two sends and a save       |
| Cancelling a schedule: either not sent, or the user is told       | Conditional writes                                         | Holds, 25 rounds                               |
| Archiving a campaign: its scheduled newsletter is sent or a draft | `lockForArchiving`, `holdWritable`                         | Holds, 25 rounds with a public form            |
| One gift has one live receipt and one live acknowledgement        | Counter lock and second check                              | Holds, 25 rounds of 5 issuers, no number gap   |
| A refunded gift has no live receipt                               | Lock on the gift                                           | Holds, 25 rounds                               |
| One checkout is one gift, with one acknowledgement job            | Unique session id                                          | Holds, 25 rounds                               |
| Refund and partial refund together end as refunded, amount 0      | Lock on the gift                                           | Holds, 25 rounds                               |
| A due automation step is carried out once by several workers      | `SKIP LOCKED` on the enrollment                            | Holds: 80 people, 3 runs, 80 tasks, 1 next job |
| One volunteer has one active link per turf                        | Unique index                                               | Holds, 25 rounds of 4 requests                 |
| A deleted workspace leaves no rows, also during an import         | Lock on the workspace row                                  | Holds in the one run made                      |

## 3. Findings

### G3-1 — Two tag merges at the same moment can take the tag away from everybody

- Severity P2. Status: reproduced. New.
- Where: `BE/modules/tags/repositories/tags.repo.ts:508-645`.
- What happens: `mergeTags` reads both tags without a lock. If A is merged into B while B is merged into A, and the same people have both tags, both tags are deleted. If A is merged into B while B is merged into C, the people of A are moved to B, and B is then deleted with these new rows. They end with no tag. Both users are told that the merge succeeded. A merge cannot be undone.
- Trigger: two people tidy the tags of one workspace at the same time and their merges share a tag. The time window is as long as the merge, which grows with the number of people who have the tag.
- Evidence: in 40 opposite merges both tags were gone 39 times. In 40 chains every merge reported success, and people of A were left without a tag.
- Attempts to disprove: the insert of the moved rows locks the target tag only against deletion by others until the commit; the other merge then waits, and the delete removes the new rows by `ON DELETE CASCADE`. When people have to be moved in both directions a deadlock saves the data, but the test shows the other cases. Finding A01-6 has the same missing lock, but there a person is being tagged during one merge. The merges of people, households and companies were repaired for this; the tag merge was not.
- Reproduction: `tag-merge-races.auditG3.spec.ts`. `AssertionError: expected 10 to be +0` (opposite merges). The chain test fails in the same way.
- Regression test: the same file.
- Repair: lock both tag rows `FOR UPDATE` in id order at the start and refuse when one is missing. This also repairs A01-6.

### G3-2 — An import loses up to 100 rows when one batch collides with other work

- Severity P2. Status: reproduced. New.
- Where: `BE/modules/persons/services/persons-import.service.ts:415-450`, and the order of the writes in `persons-import.writes.ts:78` (households read without a lock), `:401` and `:461` (people written in file order). The importers of households (`households-import.service.ts:327`), companies (`companies/controller.ts:385`) and tasks treat a failed batch in the same way.
- What happens: 100 rows are one transaction. When the database cancels it for a deadlock, or because a household or person was merged away or deleted a moment earlier, all rows of the batch are counted as errors and the import goes on. Nothing is tried again, although a second try would succeed.
- Trigger: (a) two files that contain some of the same people in a different order, or the same new tags, are imported at once; the wizard allows this and the worker runs up to three jobs of one workspace; (b) staff merge or delete a household or person that the current batch names. An import of a large file runs for minutes.
- Evidence: two updating imports in opposite order: one of the two lost its batch in 12 of 12 rounds. Two imports of the same new people: 10 of 12. With new tags in opposite order: 11 of 12. Import and household merge: 2 and 5 of 12 in two runs. Import and person merge: 1 and 3 of 12.
- Attempts to disprove: the History page shows the error count, names the lost rows (at most 500) and says "Import only those rows again", so recovery is possible by hand. This is why it is not P1. Repair 247 covers a record that was removed between two batches, not during one.
- Reproduction: `import-collisions.auditG3.spec.ts`, "two files that update the same people in a different order lose no rows": `expected 400 to be +0`; "a file with one person at an address that staff are merging away loses no rows": `expected { inserted: +0, merged: +0, …(1) } to match object { inserted: 100, errors: +0 }`.
- Regression test: the same file.
- Repair: run the batch again a few times after 40P01, 23503 and 40001, in all four importers. Writing people and tags in id or name order would avoid most deadlocks.

### G3-3 — Saving the person or household form puts back old values over what others changed meanwhile

- Severity P2. Status: reproduced. New.
- Where: `FE/experiences/persons/ui/person-form.ts:463-469` and `:894-916`; `FE/experiences/households/ui/household-form.ts:398`; the server stores whatever it is sent (`BE/modules/persons/services/persons.service.ts:274-312`). The newsletter composer (`newsletter-add.ts:732`) and the event form (`event-form.ts:385-405`) also send every field.
- What happens: the form sends all of its 15 fields, also those nobody touched, with the values from the moment the page was opened. A phone number, email, note or owner that was stored in the meantime is replaced by the old value or by nothing. The message names only the field the user changed, and nobody is told that something was erased.
- Trigger: staff have a person open. A volunteer at the door saves the person's phone and email (`companion-side-effects.service.ts:323-341`), a colleague edits the person, or an import fills in blank fields. Staff then correct the spelling of the name and save.
- Evidence: after a save with an old form, the stored person had the new first name, an empty phone and email, and no owner.
- Attempts to disprove: neither the page nor the server compares a version or a time of change, and the page does not load the person again before saving. The page already knows which fields changed (`changedFieldLabels`), but uses this only for the message. Editing one field on the person page sends only that field and is safe. The activity log keeps the old and new values, so staff who notice it can restore them. Repair-report line 2378 records the same problem for settings only; A05-2 for the status of an automation only.
- Reproduction: `person-form-overwrite.auditG3.spec.ts`: `expected [ 'email', 'mobile', 'notes', …(1) ] to deeply equal []`.
- Not proven by a test: household form, event form and composer (read in the code).
- Regression test: the same file, with a case for the household form.
- Repair: send only the fields that differ from the loaded values. For the newsletter text, refuse a save when the stored newsletter changed after it was loaded.

### G3-4 — An automation skips a step for good when the person is merged at that moment

- Severity P3. Status: reproduced. New.
- Where: `BE/jobs/handlers/workflows.handlers.ts:380-480`; `BE/modules/persons/repositories/persons-merge.repo.ts:73-110`.
- What happens: the job locks the enrollment and then needs the person. The merge locks the person and then needs the enrollment. The database ends one of the two. When it ends the step, the step is recorded as failed ("deadlock detected") and the automation continues with the next step. The person never gets the tag, or the list, task or email of that step. In the other case the merge fails and staff see a general error.
- Trigger: staff merge two people while an automation is due for one of them.
- Evidence: 80 rounds: 14 tag steps recorded as failed, 19 merges refused.
- Attempts to disprove: going on after a failed step is intended for a step that cannot work, such as a deleted list. A deadlock is not such a case. The next run does not go back to the step.
- Reproduction: `automation-during-merge.auditG3.spec.ts`: `expected { …(2) } to deeply equal { Object (runs, tagged) }` (run `failed: deadlock detected`).
- Regression test: the same file.
- Repair: treat 40P01, 40001 and a lock timeout in a step as "try again later", or lock the person before the enrollment.

### G3-5 — A form or event registration is lost when the visitor's record is merged away at that moment

- Severity P3. Status: reproduced. Known before as a risk (repair report, line 2676: the callers were not checked).
- Where: `BE/modules/web-forms/services/public-submission.service.ts`; `BE/modules/events/controller.ts` (`rsvpPublic`); `BE/modules/volunteer-events/controller.ts` (`signupVolunteerPublic`, read in the code).
- What happens: the person is found by email without a lock. The next insert waits for the merge and fails, because the person is gone. The visitor sees "Something went wrong on our side. Please try again." and nothing is stored.
- Trigger: staff merge a duplicate while its owner submits a form.
- Evidence: 21 of 40 forms and 8 of 40 registrations failed when started together with the merge.
- Attempts to disprove: a second try by the visitor works. The time window is the duration of the merge.
- Reproduction: `merge-collisions.auditG3.spec.ts`: `expected 'error 23503 fk_csub_person' to be 'saved'` and `expected 'error 23503 fk_event_registrations_pe…' to be 'saved'`.
- Regression test: the same file.
- Repair: read the person with `FOR KEY SHARE`, or run the transaction once more after 23503.

### G3-6 — A tag renamed during an import comes back under its old name

- Severity P3. Status: reproduced. New.
- Where: `BE/modules/persons/services/persons-import.writes.ts`, `upsertChunkTags`.
- What happens: each batch finds or creates the tags of its rows by name. After a rename, the next batch creates the old name again. The people of one file are then spread over two tags, and filters and automations for the renamed tag miss the rest. The same follows from a merge of the tag. The import's own static list is found by name again only when a file of more than 20,000 rows continues in its next job; that case was read, not tested. Inside one job the list keeps its members after a rename (tested).
- Trigger: staff rename a tag of the file on the Tags page while a large file is imported.
- Attempts to disprove: a rename changes forms, lists, newsletters and automations that hold the name, but not a running import. The user can repair it by merging the two tags.
- Reproduction: `import-collisions.auditG3.spec.ts`, "everybody in the file ends with the renamed tag": `expected [ Array(2) ] to deeply equal [ 'field team: 300' ]`; received `canvassers: 200`, `field team: 100`.
- Regression test: the same file.
- Repair: remember the ids of the tags for the whole import, as is done for companies, and look by name only when an id is gone.

### G3-7 — Two imports, or an import and a form, create the same new address twice

- Severity P3. Status: reproduced. New.
- Where: `BE/modules/persons/services/persons-import.writes.ts:78-200`. The lock that public forms take is in `BE/modules/households/submitted-address.ts:61`.
- What happens: forms take a lock per address before they look for a household. The import does not. Each operation finds no household and creates one, so the residents of one home are in two or three households.
- Trigger: a list split into two files is imported at once and both files name one address, or somebody at an address of the file submits a form at that moment.
- Evidence: 11 of 12 addresses had two or three households.
- Attempts to disprove: the Duplicates page can show and merge them later. One file after the other gives one household.
- Reproduction: `import-collisions.auditG3.spec.ts`, "at the same time give one household": `expected [ 2, 2, 2, 2, 2, 2 ] to deeply equal [ 1, 1, 1, 1, 1, 1 ]`.
- Regression test: the same file.
- Repair: take the same address lock in the import, in sorted order, and look again after it.

### G3-8 — A new visitor who signs up for two events at the same moment gets an error for one of them

- Severity P3. Status: reproduced. Known before (repair report, lines 2372 and 2537, read only).
- Where: `BE/modules/events/repositories/public-rsvp.repo.ts:67`; `BE/modules/volunteer-events/repositories/public-signup.repo.ts:63` (read in the code).
- What happens: both requests find no person and both add one. The unique email index refuses the second, and the visitor gets a general error. The registration is not stored.
- Trigger: two event pages open in two tabs, or an event page and a form with the same new address.
- Evidence: 10 of 10 pairs had one failure.
- Attempts to disprove: the form service handles the conflict; these two do not. A second try works.
- Reproduction: `merge-collisions.auditG3.spec.ts`, "for two events is registered for both": 10 times `error 23505 idx_persons_tenant_email_unique`.
- Regression test: the same file.
- Repair: `ON CONFLICT DO NOTHING` and read the person again, as in the form service.

### G3-9 — Merging two people and their households or companies at the same moment ends in a deadlock

- Severity P3. Status: reproduced. Known before (repair report, line 2678: "possible but unlikely").
- Where: `persons-merge.repo.ts:73` and `:820`; `BE/modules/households/repositories/households-merge.repo.ts:73`; `BE/modules/companies/repositories/companies.repo.ts:286`.
- What happens: a person merge locks the people and then the household. A household merge locks the households and then the people. One of them waits a second and then fails with a general error. Nothing is half saved, and a second try works. A volunteer's door results that arrive during a household merge cause the same: the phone sends its results again, but the merge fails.
- Trigger: two staff members work through the Duplicates pages for people and for households at the same time and meet the same family.
- Evidence: 17 deadlocks in 40 rounds, 12 in 12 rounds of the reproduction; 3 of 40 with a company merge; 17 of 25 household merges failed while two volunteers sent results for the door.
- Attempts to disprove: the outcome is always complete or not at all.
- Reproduction: `merge-collisions.auditG3.spec.ts`: `expected 12 to be +0`.
- Regression test: the same file.
- Repair: run a merge again after 40P01, or lock households before people in both merges.

## 4. Rejected suspicions

- **The same Stripe event twice, or two events of one gift at once.** The gift row is locked and checked again; all rounds ended correctly. The worker handles one event at a time, and two processes cannot take the same event.
- **A gift that is paid while the donor is merged has no donor.** True: it fails once and is then recorded with the donor's name but without a person. Repair 19 chose this for a donor who was merged during the payment.
- **An acknowledgement fails during a merge.** The job is tried again and reads the new person. Staff who issue a receipt at that moment get an error and can repeat it.
- **Two receipts for one gift from two staff members and the job.** One is issued; the others are refused with a clear message. No number is lost.
- **Newsletter sent twice, or sent after its schedule was cancelled.** Not possible in the rounds made. Content that is saved between the check and the send is checked again by the send job.
- **Two "Resend" requests at once.** A unique index allows one. The second user would see a general error. By reading; without damage.
- **One volunteer claims a turf twice at once.** The second request answers with an error (23505, 43 of 50), although a comment says that two taps must not look like a failure. The phone disables the button until the answer arrives, and a later repeat succeeds, so a volunteer does not see it. The volunteer has the turf.
- **Two volunteers on one turf.** Allowed on purpose. Results for one door are all kept.
- **Door results lost to a deadlock.** They get no answer and are sent again. A merged household is finding A11-2.
- **A workspace deletion during an import leaves rows or never ends.** The import stops, and nothing was left.
- **Two workers during a deploy run a job or a scheduled task twice.** Jobs are taken with `SKIP LOCKED`; the next run of a scheduled task is added under a lock.
- **An archived campaign still sends or accepts forms.** Each operation was either finished before or refused.

## 5. Coverage ledger

| Area                                                 | Depth     | Note                                                             |
| ---------------------------------------------------- | --------- | ---------------------------------------------------------------- |
| Person, household and company merge                  | Full read | Run against forms, events, gifts, receipts, imports, doors, jobs |
| Tag rename and merge                                 | Full read | Run                                                              |
| People import                                        | Full read | Run; continuation of a large file by reading                     |
| Household, company and task import                   | Partial   | Error handling read, not run                                     |
| Public form, event and volunteer sign-up             | Full read | Form and event run; volunteer event by reading                   |
| Automation job                                       | Partial   | Main loop and steps read; run against merges and itself          |
| Newsletter sending and saving                        | Partial   | Send, save, cancel run; resend by reading                        |
| Receipts and Stripe events                           | Partial   | Services run; the event worker read, not run in two processes    |
| Year-end run against staff receipts                  | Partial   | Same function and lock; by reading                               |
| Turf claims, join codes, door results                | Partial   | Run with two volunteers                                          |
| List refresh                                         | Partial   | Read; existing race spec run                                     |
| Campaign archive                                     | Full read | Run against a form and a scheduled send                          |
| Workspace deletion                                   | Partial   | One run against an import                                        |
| Job worker and claim                                 | Full read | Existing spec run                                                |
| Edit forms of the frontend                           | Partial   | Person form run; household, event, newsletter by reading         |
| Zapier, inbox sync, mail webhooks, billing, settings | None      | Not examined here                                                |

## 6. Not examined and limits

- All operations ran in one Node process with several database connections. Two real processes were not started.
- The tables were small. With large tables the time windows are longer, so the rates above are not rates for production.
- Rates come from operations started within 0 to 100 ms of each other. They show that an outcome can happen, not how often it does.
- Workspace deletion was run once, against an import only.
- "Add to list" in an automation against staff who add the same person was not tested; the repair report lists it (lines 2484 and 2613).
- The limits on payment pages, phone codes and exports, and the change of the gift currency, are listed in the repair report as open and were not tested.
