# 11 Companion offline storage and synchronisation

Agent 11. Code examined: commit `6cc9539ea`. `CO/` means `apps/companion/src/app/`; `BE/` means
`apps/backend/src/app/modules/`.

## 1. Scope and method

The volunteer app (stored queue, held results, stored copy of the turf, service worker, sign-in gate, canvass and
delivery pages) and the server modules `canvassing`, `companion-access` and `deliveries`.

Method: the invariants in section 2 were written first. The code was read from the tap on the phone to the stored row
and back, for normal work, no signal, lost answers, partly accepted batches, server faults, two tabs, two volunteers,
wrong phone clocks, revoked and expired access, and turfs or records changed by the office. The change of the recent repair
to `canvass-store.ts` was read line by line; the rest of the repaired code was read as it is now. Each suspicion was
checked against callers, comments, tests, Help Center text, the project skills and the earlier reviews.

Paths the earlier reviews do not mention: clearing a door result when the door also has a household survey; a record merged
in the office while results for it wait on a phone; the numbers of the field report after a survey is corrected; progress of
an outing when staff change the request.

Tests written (each has passing controls):

- `apps/backend/src/app/modules/canvassing/door-results.audit11.spec.ts`: 12 tests, 7 fail as described below, 5 controls pass.
- `apps/companion/src/app/canvass/clear-keeps-household-survey.audit11.spec.ts`: 1 control, passes.

## 2. Business invariants checked

| Invariant                                                                                                                     | Where enforced                                                                   | Result                                                         |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| A recorded result is stored on the phone before it is sent, and leaves only when accepted, held or discarded by the volunteer | `CO/canvass/canvass-store.ts` (`persistQueue`, `persistBlocked`)                 | Holds                                                          |
| A result sent twice is applied once                                                                                           | `companion_ops` key (tenant, op id), same transaction as the result              | Holds; ledger 60 days, phone stops sending after 50 days       |
| One refused result does not stop the others                                                                                   | one transaction for each result, one answer for each result                      | Holds                                                          |
| One turf that is refused or busy does not stop the other turfs                                                                | `flush` and `drainTurf`                                                          | Holds                                                          |
| No connection, a sign-in page of a public network, 4xx, 429 and 5xx are told apart                                            | `classifyResultsResponse`                                                        | Holds                                                          |
| Results of a door are applied in the order in which they were recorded                                                        | queue order, `recorded_at` comparisons on server and phone                       | Holds, except the known case of one result with a server fault |
| Clearing a door result takes back that result and nothing else                                                                | phone: `applyLocalOps`; server: `knockStands`                                    | Broken: A11-1                                                  |
| A result recorded in good faith reaches the CRM although the office changed the record                                        | `companion-results.service.ts`                                                   | Broken for merged records: A11-2                               |
| Counts in the field report agree with what volunteers recorded                                                                | `turf-knocks.repo.ts` `getFieldReport`                                           | Broken: A11-1, A11-3                                           |
| Progress shown to staff agrees with progress shown on the phone                                                               | server: results at the door; phone: `isAttempted`                                | Holds for canvassing; broken for delivery outings: A11-4       |
| A delivery closes the request once; a volunteer takes back only an own delivery                                               | `delivery-requests.service.ts`                                                   | Holds                                                          |
| Revoked, ended or expired access shows no resident data and keeps unsent results                                              | session check on each request, `expireSession`, stored copy limit of 24 hours    | Holds                                                          |
| Results of one volunteer are never sent under another volunteer's session                                                     | `separateOthersResults`                                                          | Holds                                                          |
| Only one browser tab writes the queue                                                                                         | tab key, `ownsStorage`                                                           | Holds                                                          |
| A person added at a door without signal gets the later results recorded for that person                                       | temporary id replaced from the server's answer, also from the ledger on a repeat | Holds                                                          |

## 3. Findings

### A11-1. Clearing "Nobody home" also removes the household survey recorded before it

- **Severity:** P2. **Status:** reproduced.
- **Location:** `BE/canvassing/lib/standing-knock.ts:41-51` (`knockStands`), read by
  `BE/canvassing/repositories/turf-knocks.repo.ts:169`, `:391`, `:440`, `:564`; `BE/canvassing/services/companion-results.service.ts:407`;
  phone: `CO/canvass/canvass-store.ts:960-966`, `CO/canvass/canvass-derive.ts:772-776`.
- **What happens:** The server treats a clearing as taking back every result without a named resident that was recorded for
  the door on that turf before it. That includes a survey of the household, by the same or another volunteer, and it includes
  "Nobody home" of earlier days. The door returns to "not yet", its survey note leaves the turf page, and the conversation and
  support answer leave the turf totals and the field report. The rows stay in the database and the household's history still
  shows the note. The phone follows a different rule: it removes only the door result and keeps the household survey, until the
  next refresh replaces the door with the server's version.
- **Trigger:** In a household with several residents, a volunteer taps "Supporter" on the list row (this records a household
  survey), or saves a "This household" survey. Later somebody taps "Nobody home" on that door by mistake and taps it again to
  clear it.
- **Evidence:** Tests "leaves the household survey recorded before it" and "leaves the household survey of another volunteer".
  Failure: `expected { ... } to match object { status: 'conversation', ... }`, received `"status": "not_yet", "survey_notes": []`;
  and `expected { doors: 0, conversations: 0 } to deeply equal { doors: 1, conversations: 1 }`. Controls pass: one result is taken
  back, and the survey of a named resident stays.
- **Attempts to disprove:** The comment in `standing-knock.ts` states the wide rule, and
  `companion-door-answers.spec.ts` ("leaves out the note of a household survey that was undone") clears a household survey
  directly. Neither covers a survey followed by another result. The app offers no control that clears a household survey: the only
  sender of this operation is a second tap on the shown door outcome, so the volunteer never asks for the survey to be removed.
  The comment also says that the server decides "the way the volunteer's phone decides it", which is not so here. The settled
  decision that the report leaves out undone results does not apply, because the survey was not undone.
- **Reproduction:** `door-results.audit11.spec.ts`, group "clearing one door result"; phone rule in
  `clear-keeps-household-survey.audit11.spec.ts`.
- **Suggested regression test:** the two failing tests, plus one with "Nobody home" on two different days.
- **Direction of repair:** let a clearing take back only the latest standing door outcome (`no_answer`, `inaccessible`,
  `refused`, `moved`) before it, and never a `conversation`. Apply the same rule to the clean-up in the household merge.

### A11-2. Results waiting on a phone for a merged household or person are refused and can never be saved

- **Severity:** P2. **Status:** reproduced.
- **Location:** `BE/canvassing/services/companion-results.service.ts:192-193` and `:592`;
  `BE/households/repositories/households-merge.repo.ts:364-406`; `BE/persons/repositories/persons-merge.repo.ts:486`.
- **What happens:** A merge moves results that the server already has to the surviving record. A result that is still on a phone
  carries the id of the removed record. The server refuses it with "That household is not part of this turf." or "That person is
  not at this door.", although the surviving record is on the same turf or at the same door. No link from the removed id to the
  surviving id is kept, so "Try again" is refused each time. The survey, contact details, do-not-contact wish or sign request does
  not reach the CRM. The held list shows the name, address and reason, but not the answers, so nobody can type them in.
- **Trigger:** A volunteer works without signal (or loaded the turf before the merge) while staff merge duplicate households or
  people of that turf.
- **Evidence:** Tests "is saved at the surviving household" and "is saved for the surviving person". Failure in both:
  `expected { op_id: ..., ... } to match object { status: 'applied' }`, received `"status": "rejected"`. Control passes: the same
  survey sent before the merge is kept at the surviving household.
- **Attempts to disprove:** Searched for a stored link between the two ids, in the merges and in the results service: none. The
  Help Center says that an address may have been removed while the volunteer was offline and that the result is then listed. That
  text is about an address taken off the turf; here the address is still on it. The result stays on the phone, so it is not
  silently lost, which is why this is P2 and not P1.
- **Reproduction:** `door-results.audit11.spec.ts`, group "a result recorded before the record was merged in the office".
- **Suggested regression test:** the two failing tests, plus one for a chain of two merges.
- **Direction of repair:** store the surviving id at a merge (for at least the 60 days for which results are accepted) and
  resolve the ids of an incoming result through it before the two checks.

### A11-3. Correcting a sent survey counts as a second door and a second conversation, and the wrong answer still counts

- **Severity:** P3. **Status:** reproduced.
- **Location:** `BE/canvassing/repositories/turf-knocks.repo.ts:584-595` (and the splits by team, day, hour and canvasser below it);
  `CO/canvass/canvass-store.ts:761-791`.
- **What happens:** A survey that was sent cannot be taken back. The way to correct it is to open it again and change it, which
  stores a second conversation. The field report counts rows, so one resident visited once is reported as two doors and two
  conversations, and as one supporter and one non-supporter. The person's current support level is right.
- **Trigger:** A volunteer closes a survey, notices a wrong answer, opens the survey again and corrects it.
- **Evidence:** Test "counts once in the field report, with the corrected answer". Failure:
  `expected [ 2, 2, 1 ] to deeply equal [ 1, 1, +0 ]` (doors, conversations, supporters). The control with one survey passes.
- **Attempts to disprove:** The history of results is append-only by design, and the Help Center says that the report uses synced
  visits, so two real visits must count twice. Two surveys of one resident seconds apart are not two visits, and the report's
  first column is named doors. The repair of the last review treated a double conversation from one visit as a defect (its item
  198). An edit made before the survey screen is closed is stored once.
- **Reproduction:** `door-results.audit11.spec.ts`, group "a survey corrected after it was sent".
- **Suggested regression test:** the failing test, plus a control with the same resident surveyed on two different days.
- **Direction of repair:** let a survey opened from a survey of the same visit say which one it replaces, and leave the replaced
  row out of counts. A smaller step is to count one result for each resident, volunteer and day.

### A11-4. The progress of a delivery outing is wrong after staff change a request

- **Severity:** P3. **Status:** reproduced.
- **Location:** `BE/canvassing/services/turf-reads.service.ts:95-108`, `BE/canvassing/repositories/turf-knocks.repo.ts:169-196`,
  `BE/canvassing/services/turf-lookups.service.ts:203-215`, `BE/deliveries/controller.ts:440-495`; phone:
  `CO/canvass/canvass-derive.ts:92`.
- **What happens:** Staff pages derive progress only from results recorded on the turf.
  (a) When staff mark a request delivered, the phone shows the door as served and offers nothing to record, but the CRM counts it
  as not visited. The outing never reaches 100% and never reads "Complete".
  (b) When staff set a delivered request back to "Approved", the phone shows the door as owed, but the CRM counts it as visited and
  the outing as complete, so staff see no work left.
- **Trigger:** The yard sign control on the household or person page, which offers every status, for a request that is out with
  an outing.
- **Evidence:** Tests "is complete when staff recorded the last delivery" and "is not complete when staff put a delivered request
  back to approved". Failures: `expected { attempted: 0, status: 'assigned' } to deeply equal { attempted: 1, status: 'complete' }`
  and `expected { attempted: 1, status: 'complete' } to match object { attempted: 0, ... }`. The control (delivery by the
  volunteer) passes.
- **Attempts to disprove:** A comment in `deliveries/controller.ts` says that a staff delivery deliberately leaves the door on the
  outing, where the phone shows it as served. It does not speak of the progress staff see. "Declined" and "New" do take the door
  off the outing, so they are right.
- **Reproduction:** `door-results.audit11.spec.ts`, group "progress of a delivery outing".
- **Suggested regression test:** the two failing tests.
- **Direction of repair:** for turfs of mode "delivery", count a door as visited from the state of the requests the outing carries
  (delivered, or a stored reason for a missed delivery), as the phone does.

## 4. Rejected suspicions

| Suspicion                                                                               | Reason for rejecting                                                                                                      |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `CanvassStore.undo()` drops a result that the server saved when its answer was lost     | True of the method, but no screen calls it; only specs do. The clear, sign and delivery controls always send an operation |
| A survey corrected after a lost answer is sent under the old id and ignored as a repeat | Edits in place happen only while the survey is held on the phone and was never sent; a later edit gets a new id           |
| A sent result that is held can be discarded although the server saved it                | Results are held only after a refusal or after repeated server faults, in which the transaction was rolled back           |
| Tapping "Nobody home" on a later visit clears the earlier one                           | The button is shown as active and the message says "Cleared"; a designed switch (see A11-1 for its excess effect)         |
| Results sent late open a shift or appear as live work                                   | Only recent results open a shift; tests exist                                                                             |
| A phone clock that is behind makes results lose against older ones                      | Recorded risk of the last review                                                                                          |
| A late do-not-contact result marks a person again after staff removed the mark          | Recorded risk of the last review                                                                                          |
| A result applied after a later one, because of a server fault                           | Already open in the last review                                                                                           |
| Results stay unsent after two volunteer records are merged                              | Already open in the last review                                                                                           |
| A survey for a deleted resident becomes a household survey                              | Already recorded and accepted                                                                                             |
| A name over 120 characters, or more than 20 issues, is refused                          | Refused with a reason and kept; not a realistic input                                                                     |
| Turf retired, assignment expired or removed while offline loses work                    | Kept and listed with a reason; described in the Help Center                                                               |
| After 24 hours the link's turf opens and not the one switched to                        | Unsent results keep their own turf; the volunteer can switch again                                                        |
| A sign-in page of a public network is taken for an acceptance                           | An HTML answer with status 200 is read as no connection                                                                   |
| A stop between storing the held list and the queue duplicates or loses a result         | Both are written in the same step, held list first, and duplicates are removed at start                                   |
| Two tabs send the same result twice                                                     | One tab owns the storage, and the server applies an id once                                                               |
| A person added offline is created twice when the answer is lost                         | The ledger returns the first person's id for the repeat                                                                   |
| Ending a shift or losing the session deletes unsent results                             | They stay, are bound to the volunteer, and are sent after the same volunteer signs in                                     |
| A new version of the app cannot read the stored queue                                   | The stored format is checked entry by entry, and the older key is read                                                    |
| Approving, declining, joining or revoking twice, or at the same time                    | Conditional updates in one transaction; no wrong state found                                                              |

## 5. Coverage ledger

| Area                                                                                       | Depth     | Note                                                                         |
| ------------------------------------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------- |
| Phone: store, stored queue, held list, stored turf copy, response classes                  | full read | the repair's change read line by line                                        |
| Phone: derived state (`canvass-derive.ts`)                                                 | partial   | all state rules read; street and stance helpers read quickly                 |
| Phone: household, GOTV, delivery, survey, "Me", turf picker, building, street picker pages | full read | templates read for actions, not for layout                                   |
| Phone: walk list, drive list                                                               | partial   | actions and claims read, layout not                                          |
| Phone: gate, join, home, approve pages, service worker, location                           | partial   | gate logic read, its first 270 lines (template) not; organizer page not read |
| Server: results, side effects, turf payload, assignments, live board, shifts, settings     | full read | a few helper parts of the turf payload and the turfs repository read quickly |
| Server: turf cutting and refresh                                                           | full read | only the effect on waiting results was judged                                |
| Server: field report, coverage                                                             | full read |                                                                              |
| Server: delivery requests                                                                  | full read | status change and door delivery                                              |
| Server: sessions, volunteers, join codes, approval                                         | full read | token repositories not read                                                  |
| Household and person merge                                                                 | partial   | only the parts that touch canvassing                                         |

## 6. Not examined and limits

- `canvass-map.ts`, `canvass-ui.ts`, `canvass-landing.ts`, `organizer-page.ts`; the repositories for approval and organizer
  tokens and for related records; the tRPC routers of these modules.
- No real phone, browser or service worker was run. Behaviour when a browser deletes stored data was judged from the code.
- Tests ran one at a time against one database; races between two volunteers were judged from locks and conditions in the code.
- No network or real SMS was used.
