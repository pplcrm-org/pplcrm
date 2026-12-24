# Audit 05: domain events, automations and Zapier

## 1. Scope and method

Commit 6cc9539ea. Read in full: `lib/domain-events.ts`, `modules/event-subscribers.ts`, `modules/workflows` (controller, repositories, router, consent), `jobs/handlers/workflows.handlers.ts`, `triggers.handlers.ts`, `lists.handlers.ts`, `automation-mail.handlers.ts`, `modules/zapier`, the API key services, the automation form and the Zapier app in `tools/zapier-app`. The files that emit events were searched and read around each emit. The earlier reviews and the repair report were searched for each finding.

I wrote 8 spec files with 20 tests: 8 controls pass and 12 tests fail on the behaviour described below. Backend specs ran on the real test database. No external service was called. No existing file was changed. I did not run the full test suites.

Paths below are relative to the repository root. `BE` means `apps/backend/src/app`, `FE` means `apps/frontend/src/app/experiences`.

| Spec                                                               | Findings     | Passing controls        | Failing tests |
| ------------------------------------------------------------------ | ------------ | ----------------------- | ------------- |
| `BE/modules/zapier/webhook-after-key-revoke.audit05.spec.ts`       | A05-1, A05-5 | 1                       | 2             |
| `FE/workflows/ui/workflow-form-paused-elsewhere.audit05.spec.ts`   | A05-2        | 1                       | 1             |
| `BE/jobs/handlers/workflows-steps.audit05.spec.ts`                 | A05-3, A05-6 | 2                       | 3             |
| `BE/jobs/handlers/date-arrives-zone.audit05.spec.ts`               | A05-4        | 1                       | 1             |
| `BE/jobs/handlers/lapsed-automation-mail.audit05.spec.ts`          | A05-7        | control inside the test | 1             |
| `BE/modules/persons/services/merge-person-updated.audit05.spec.ts` | A05-8        | 1                       | 1             |
| `BE/modules/zapier/upsert-same-time.audit05.spec.ts`               | A05-9        | 1                       | 1             |
| `BE/jobs/handlers/trigger-job-failure.audit05.spec.ts`             | A05-10       | 1                       | 2             |

## 2. Business invariants checked

"Read" in the result column means that I read the code and did not run a new test for it.

| Invariant                                                                                     | Where enforced                                                                         | Result                                                        |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| An event inside a rolled-back transaction leaves no enrollment and no webhook job             | `emitDomainEvent` gets the caller's transaction                                        | Holds (read)                                                  |
| A failure to enroll does not undo the caller's transaction                                    | savepoint in `enrollPerson`                                                            | Holds (read)                                                  |
| One active enrollment per person and automation                                               | partial unique index                                                                   | Holds (read)                                                  |
| A repeated job does not enroll a person twice                                                 | unique `trigger_key`                                                                   | Holds (read)                                                  |
| A trigger job that fails for a person is tried again                                          | `triggers.handlers.ts`, `lists.handlers.ts`                                            | Does not hold: A05-10                                         |
| Automations cannot start each other without end                                               | a tag or list membership starts something only when new; `byWorkflowId`; task cooldown | Holds (read)                                                  |
| Editing the steps does not repeat a step for a person inside                                  | `replaceSteps`                                                                         | Holds for insert and delete. Does not hold for reorder: A05-3 |
| A paused automation stays paused until somebody switches it on                                | none for a form opened earlier                                                         | Does not hold: A05-2                                          |
| A date automation starts on the chosen day of the workspace                                   | `handleDetectDateArrivals`                                                             | Does not hold: A05-4                                          |
| Pausing stops new steps and new enrollments                                                   | status checks in the job and in the trigger lookup                                     | Holds (read)                                                  |
| Deleting an automation drops its queued mail                                                  | delivery handler looks up the run                                                      | Holds (read)                                                  |
| Automations stop on a plan without them                                                       | job, date scan                                                                         | Holds (read)                                                  |
| The API stops when the key is revoked or the plan has no API                                  | `validate-api-key.ts` for requests only                                                | Does not hold for webhooks: A05-1, A05-5                      |
| A webhook that answers 410 is removed; one failing webhook does not repeat another's delivery | one job per webhook                                                                    | Holds (read)                                                  |
| `person_updated` is sent when a person changes                                                | `PersonsService.updatePerson` only                                                     | Does not hold for other paths: A05-8                          |
| Steps that name a user refuse a deactivated user                                              | `notify_team`                                                                          | Holds for a chosen user. Does not hold for the owner: A05-6   |

## 3. Findings

### A05-1. Revoking an API key leaves the webhooks that were registered with it running

- Severity P2. Status: reproduced. New.
- Locations: `apps/backend/src/app/modules/settings/services/api-keys.service.ts:84`, `apps/backend/src/app/modules/zapier/zapier.service.ts:66`, `apps/backend/src/app/modules/zapier/zapier.service.ts:130`, `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:290`, `libs/common/src/lib/help/articles/engagement.ts:494`, `apps/frontend/src/app/experiences/settings/api-keys/api-keys-settings.ts:206`
- What happens: `POST /api/zapier/subscribe` stores a webhook address for the workspace. The row does not record which key made it. `revokeApiKey` deletes the key only. After that, every created, changed, deleted or tagged person is still posted to the address, with name, email and phone. No screen lists the webhooks, and removing one over REST needs a working key.
- Trigger: a key leaks and somebody registers a webhook with it. An administrator then chooses Revoke, as the Help Center advises. The same happens for an old integration that the administrator wants to cut off.
- Evidence: after the revoke, `GET /me` answers 401, and one new person still queues one webhook delivery. The Help Center says of a leaked key that it "stops working instantly". The confirmation says the key "stops working immediately".
- Attempts to disprove: there is no plan or key check in `queueZapierTriggers` or `fireTrigger`. The tRPC router can list and remove subscriptions, but no page calls it. The dead-webhook check removes only addresses that fail.
- Reproduction: "stops sending people to the webhook once the key is revoked". `AssertionError: expected 1 to be +0 // Object.is equality`.
- Suggested regression test: the same test.
- Direction of repair: store the key with the subscription and delete its subscriptions on revoke, or show the webhooks beside the keys with a way to remove them. Two keys can be in use during a rotation, so the owner should decide what happens to the webhooks of the old key.

### A05-2. Saving an automation form that was opened earlier switches a paused automation on again

- Severity P2. Status: reproduced. New.
- Locations: `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:705`, `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:742`, `apps/frontend/src/app/experiences/workflows/ui/workflows-grid.ts:112`, `apps/backend/src/app/modules/workflows/controller.ts:151`
- What happens: the form loads the status once and sends it with every save, also when the user changed only a subject. `updateWithSteps` stores it. If the automation was paused after the form was opened, the save sets it back to active. The next run of the automation job then sends the waiting emails.
- Trigger: one user has the automation open. A colleague, or the same user in another tab, pauses it from the list because something is wrong. The first user saves a text change.
- Evidence: `const data = { ...raw, ... }`, where `raw` is the whole form including `status`. The server has no version check, and the page does not reload the status.
- Attempts to disprove: the form shows "Active" from its own old copy, so the user gets no sign of the pause. The server check on save looks only at whether the emails are fit to send.
- Reproduction: "saving a new subject leaves the automation paused". `AssertionError: expected 'active' to be 'paused' // Object.is equality`. The test uses a stand-in for the server that stores the status it receives, as `updateWithSteps` does.
- Suggested regression test: the same test, and a backend test for the chosen rule.
- Direction of repair: send the status only when it was changed on this page, or refuse a save based on an older version.

### A05-3. Changing the order of the steps repeats a step for people who already had it, or leaves one out

- Severity P2. Status: reproduced. New.
- Locations: `apps/backend/src/app/modules/workflows/controller.ts:247`, `apps/backend/src/app/modules/workflows/controller.ts:311`, `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:538`
- What happens: an enrollment stores only the number of its next step. After a save, the person is moved to the new number of that step. Everything below it then runs, also a step the person already had. If email A was sent and is dragged below the next email B, the person gets A again. If a later step C is dragged above B, the person never gets C.
- Trigger: a user drags steps in the form while people are inside the automation, and saves.
- Evidence: the comment in `replaceSteps` says that the remap exists so that nobody is sent a step again, and that it handles "pure reorders".
- Attempts to disprove: the send step has no check for an earlier run of the same email. `send_email` writes a new run and queues a new delivery each time. The form warns that "edits apply to them immediately", but not that emails can be repeated. The existing remap spec covers insert and delete, not reorder.
- Reproduction: two tests. The specs use the "Notify team" step, which takes the same path as the other steps; I did not run the reorder with a real email step. "does not run A again when A is dragged below B": `AssertionError: expected [ 'A', 'A' ] to deeply equal [ 'A' ]`. "still runs C when C is dragged above B": `AssertionError: expected [] to deeply equal [ 'C' ]`.
- Suggested regression test: the same tests, and one with an email step.
- Direction of repair: give steps a lasting identity and skip a step that this enrollment already ran. For the left-out step, a warning in the form may be enough.

### A05-4. "Campaign date arrives" can start on the evening before the chosen day

- Severity P2. Status: reproduced. Previously known (recorded in the repair report as a remaining risk of the date scan).
- Locations: `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:686`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:730`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:793`
- What happens: the scan uses the UTC day. In Toronto the UTC day begins at 19:00 or 20:00 of the evening before, in Vancouver at 16:00 or 17:00. If the daily scan runs in those hours, the whole list is enrolled a day early, and an email in the first step goes out that evening.
- Trigger: an automation set to run on the end date of the campaign ("election-day sends" in the Help Center), in a workspace in North America. It depends on the hour at which the daily scan runs. That hour is not fixed: each run is planned 24 hours after the previous one ended. I do not know the present hour in production.
- Evidence: `Date.UTC(now.getUTCFullYear(), ...)`; the workspace time zone is not read. Other schedules use `loadTenantTimeZone`. The moving hour can also skip a UTC day. With 0 days before, no later day is allowed, so nobody would be enrolled. That second part is read in the code only.
- Attempts to disprove: the two days of tolerance only allow a later start, not a check for an early one. No setting fixes the hour of the scan.
- Reproduction: "does not enroll on the evening before the end date", at 20:30 on 14 June in Toronto with the end date 15 June. `AssertionError: expected [ '2' ] to deeply equal []`.
- Suggested regression test: the same test, and one for a zone east of UTC.
- Direction of repair: compare days in the workspace time zone and scan more often than once a day. The check for a recent enrollment already prevents a second start.

### A05-5. Webhooks keep receiving people after the workspace loses the API

- Severity P3. Status: reproduced for the plan; code-confirmed for suspension. New.
- Locations: `apps/backend/src/app/modules/zapier/zapier.service.ts:66`, `apps/backend/src/app/modules/zapier/zapier.service.ts:175`, `apps/backend/src/app/lib/validate-api-key.ts:46`, `libs/common/src/lib/help/articles/administration.ts:270`
- What happens: requests with the key are refused on a plan without the API, but webhooks are still called. Switching off the Zap does not remove its webhook, because the unsubscribe request is refused too.
- Trigger: a workspace with an active Zap goes down to the Free plan.
- Evidence: the plan check is only in `validate-api-key.ts`. The Help Center says that API keys stop working on the downgrade.
- Attempts to disprove: neither the queueing nor the delivery reads the plan or `suspended_at`. The billing code does not touch the subscriptions.
- Reproduction: "stops sending people to the webhook once the plan has no API". `AssertionError: expected 1 to be +0 // Object.is equality`.
- Suggested regression test: the same test.
- Direction of repair: apply the same plan and suspension check when an event is queued, and keep the unsubscribe request open for a known key.

### A05-6. A notification for the automation owner is counted as delivered when the owner is deactivated

- Severity P3. Status: reproduced. New.
- Locations: `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:1387`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:1405`, `apps/frontend/src/app/experiences/workflows/models/automation-recipes.ts:159`
- What happens: the step refuses a chosen user who is no longer active. For the default choice "Automation owner" it uses the creator of the automation without that check. The notification goes to an account that nobody can open, and the run says Success.
- Trigger: the staff member who made the automation leaves and is deactivated. The recipe "Re-engage quiet supporters" uses this default.
- Evidence: the check on `deactivated_at` is inside `if (chosenUserId)`.
- Attempts to disprove: deactivating a user does not change the owner of the automations.
- Reproduction: "a deactivated owner makes the run fail too". `AssertionError: expected 'success' to be 'failed' // Object.is equality`. The control shows that a chosen user in the same state gives `failed`.
- Suggested regression test: the same test.
- Direction of repair: use the same check for the owner, or notify the workspace owner instead.

### A05-7. "Supporter goes quiet" ignores opens and clicks of automation emails

- Severity P3. Status: reproduced. New.
- Locations: `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:586`, `apps/backend/src/app/modules/newsletters/routes/newsletters-webhook.route.ts:238`, `apps/frontend/src/app/experiences/workflows/models/automations.model.ts:89`
- What happens: the scan looks at newsletter opens and clicks. Opens and clicks of automation emails are stored on `workflow_runs`, which the scan does not read. A supporter who clicked an email of a welcome series yesterday can be treated as quiet and get the win-back email.
- Trigger: a subscriber of more than 90 days who has not opened a newsletter in that time clicks an automation email. The daily scan runs.
- Evidence: the two conditions in the scan read `person_newsletter_engagements` and `newsletter_events` only.
- Attempts to disprove: the mail webhook does not copy automation opens or clicks to either table.
- Reproduction: "does not enroll a person who clicked an automation email yesterday". `AssertionError: expected [ '1', '2' ] to deeply equal [ '2' ]`. Person 2 has no activity and is the control.
- Suggested regression test: the same test.
- Direction of repair: also leave out people with a recent `opened_at` or `clicked_at` in `workflow_runs`.

### A05-8. The `person_updated` webhook is not sent when a person is changed outside the person page and the API

- Severity P3. Status: reproduced for a merge; code-confirmed for the door and public pages. New.
- Locations: `apps/backend/src/app/modules/persons/services/person-duplicates.service.ts:65`, `apps/backend/src/app/modules/canvassing/services/companion-side-effects.service.ts:333`, `apps/backend/src/app/modules/canvassing/services/companion-side-effects.service.ts:602`, `apps/backend/src/app/modules/web-forms/services/public-submission.writes.ts:131`, `tools/zapier-app/triggers.js:122`
- What happens: only `PersonsService.updatePerson` announces a change. A merge that gives the kept person a mobile number sends only `person_deleted` for the other person. A volunteer who saves a phone or email at the door, and a public form that fills an empty name or mobile, announce nothing. The connected system keeps old data.
- Trigger: staff merge two duplicates while a Zap copies changed people to another system.
- Evidence: the Zapier app says "Fires when a person record is changed." The Help Center says the webhook is called whenever the event happens, and names the exceptions for other events but not this one.
- Attempts to disprove: no other code queues `person_updated`. The merge sends `person_deleted`, so a receiver that removes that person also loses the mobile number.
- Reproduction: "is sent when a merge gives the kept person a mobile number". `AssertionError: expected [ 'person_deleted' ] to deeply equal [ 'person_deleted', 'person_updated' ]`.
- Suggested regression test: the same test, and one each for the door and a public form.
- Direction of repair: announce the change in these paths when a stored value changed, or state the limit in the Help Center and the Zapier app.

### A05-9. Two API requests that add the same new person at once: one answers 500 and its data is lost

- Severity P3. Status: reproduced with the timing forced. New.
- Locations: `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:161`, `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:181`
- What happens: `/persons/upsert` searches for the address and then adds the person. Two requests can both find nothing. The unique index refuses the second one, and the route answers 500 "Failed to upsert person". The fields of that request are not stored.
- Trigger: two Zaps start on the same event and both create or update the same new person.
- Evidence: the log shows `duplicate key value violates unique constraint "idx_persons_tenant_email_unique"`.
- Attempts to disprove: without forced timing the two requests both succeeded in one run, so the window is short. No duplicate person is created. A sender that repeats the request succeeds.
- Reproduction: "together, both are answered with success". The test makes both requests finish their search before either adds the person. `AssertionError: expected [ 201, 500 ] to deeply equal [ 200, 201 ]`.
- Suggested regression test: the same test.
- Direction of repair: on a conflict of the address, read the person again and update it.

### A05-10. A short database fault makes an import or bulk trigger lose a person for good

- Severity P3. Status: reproduced with a simulated fault. Previously known (repair report, remaining findings).
- Locations: `apps/backend/src/app/jobs/handlers/triggers.handlers.ts:46`, `apps/backend/src/app/jobs/handlers/triggers.handlers.ts:78`, `apps/backend/src/app/jobs/handlers/lists.handlers.ts:36`
- What happens: the jobs behind "Person created", "Tag added" and "List joined" log a failed person and end as completed. The worker does not run them again, and the person never enters the automation.
- Trigger: a CSV import, or tagging many people at once, during a lock timeout or a lost connection.
- Evidence: the comments say that a retry would start the automations again for the others. That is no longer so: each enrollment now carries a `trigger_key`. The donation job already fails and is retried.
- Attempts to disprove: no later scan looks for people who were missed. Nothing is shown to staff.
- Reproduction: "enrolls the imported person after one failure": `AssertionError: expected [] to deeply equal [ '2' ]`. "enrolls the tagged person after one failure": `AssertionError: expected [] to deeply equal [ '3' ]`. The list job is read in the code only.
- Suggested regression test: the same tests. The present test "does not throw itself" in `triggers.handlers.spec.ts` states the old rule and would have to change.
- Direction of repair: go through all people, then fail the job if any of them failed.

### A05-11. The billing trigger promises "a subscription change", which never starts it

- Severity P3. Status: code-confirmed. New.
- Locations: `apps/frontend/src/app/experiences/workflows/models/automations.model.ts:61`, `apps/backend/src/app/modules/billing/services/billing-webhook.service.ts:466`, `apps/backend/src/app/modules/billing/services/billing-webhook.service.ts:558`
- What happens: the card says "Runs on a Stripe webhook: a payment, a failure, a subscription change." Only `invoice.paid` and `invoice.payment_failed` emit `payment.event`. A change or the end of a subscription starts nothing.
- Trigger: a user builds an automation on this card for a plan change or a cancellation.
- Evidence: a search for `payment.event` finds two emitters. The branches for `customer.subscription.updated` and `customer.subscription.deleted` do not emit it.
- Attempts to disprove: a plan change that creates an invoice starts the automation through the payment. A cancellation and a change without an invoice do not.
- Reproduction: none; no spec was written.
- Suggested regression test: send a `customer.subscription.deleted` event and expect an enrollment, if the owner wants that behaviour.
- Direction of repair: emit the event for subscription changes, or correct the text of the card.

### A05-12. A donation form starts its automations before the donor has paid

- Severity P3. Status: code-confirmed. Previously known (owner decision pending).
- Locations: `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:275`, `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:293`, `apps/backend/src/app/modules/web-forms/services/public-submission.writes.ts:350`
- What happens: the form writes the submission and announces "Form submitted", the tags, the lists and the new person. The checkout is created after that. A donor who leaves the payment page still gets the emails of these automations.
- Trigger: a visitor submits a donation form and closes the payment page.
- Evidence: stage 11 commits the events, stage 12 starts the checkout. The thank-you email of the form itself does wait for the payment.
- Attempts to disprove: "Donation recorded" does wait for the payment, so an automation on that trigger is correct.
- Reproduction: none; no spec was written.
- Suggested regression test: submit a donation form without paying and assert the rule that the owner chooses.
- Direction of repair: owner decision. Either start these automations when the payment arrives, or say in the form that they start on submission.

## 4. Rejected suspicions

- Self-starting automations run without end: a tag or membership starts something only when it is new, an automation is not started by its own tag, and tasks have a cooldown.
- Events stay after a rollback: the enrollment and the webhook job use the caller's transaction.
- A failed enrollment aborts the caller's transaction: `enrollPerson` uses a savepoint.
- A retried delivery sends an automation email twice: an unconfirmed delivery is not sent again.
- Merging two people breaks enrollments: active duplicates and `trigger_key` are handled.
- Renaming or merging tags leaves automations on the old tag: triggers and "Add tag" steps are moved.
- Staff setting the same subscription status starts "New subscriber" again: now repaired, only a change is announced.
- Imports do not notify Zapier: intended and in the Help Center. Import undo and removal of demo data do not announce deletions, but these people were never announced.
- A shift added as "attended" does not start "Volunteer shift status": the page always adds with "signed up".
- "is at least" on a name or email filters nobody: true in the code, but such a rule has no sensible use.
- Quiet-supporter scan enrolls people on a plan without automations: they wait until an upgrade. The code describes waiting enrollments as intended, and I found no clear harm.
- Wait steps move by an hour when the clocks change: a wait is a fixed length, and no text promises a local hour.
- Deleting a household loses its people without an event: people are moved, not deleted.
- "Donation recorded" misses one-time gifts after the first: each one-time gift starts it.
- The goal "They donate" uses the wrong date: repaired, it uses the time of recording.
- Removing old runs breaks the check on the previous email: runs of active enrollments are kept.
- Adding a list member at the same moment makes the "Add to list" step fail: known, recorded in the repair report. The person is on the list in any case, so I did not raise it again.

## 5. Coverage ledger

| Area                                             | Depth   | Note                                                                             |
| ------------------------------------------------ | ------- | -------------------------------------------------------------------------------- |
| Domain events and subscribers                    | full    |                                                                                  |
| Emit call sites and write paths that do not emit | partial | Emitters read around each emit; donor portal, events and shifts not read in full |
| Workflows controller, repositories, router       | full    |                                                                                  |
| Automation job, date, lapsed and task scans      | full    |                                                                                  |
| Trigger and list jobs                            | full    |                                                                                  |
| Automation mail delivery                         | full    | Mail content checks belong to another area                                       |
| Zapier service, inbound API, API keys            | full    |                                                                                  |
| Zapier app (`tools/zapier-app`)                  | full    | Read only, not run                                                               |
| Automation form                                  | full    | The class in full, the template in part                                          |
| Automation list page                             | partial | Status switch and recipe line                                                    |
| Billing emitters                                 | partial | Only the parts that emit                                                         |

## 6. Not examined and limits

- No browser was used. The drag of steps and the pause in a second tab were tested through the controller and the component.
- No real Zapier, SendGrid or Stripe call. Payload shapes were compared with the Zapier app by reading.
- The hour of the daily scans in production is not known to me.
- Several workers running at once were judged from the locks in the code. I ran no load test.
- The full test suites were not run.
