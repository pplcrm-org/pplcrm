# G8: Real browser

Commit examined: 6cc9539ea. Database slot: 27.

## 1. Scope and method

A separate backend (port 3101) and development builds of the web app and the phone app ran against a new local database with made-up settings. Chromium 159 (headless, driven by Playwright) used the pages as a person would. Two workspaces were used: one filled by a script, and one made through the real sign-up page with its sample data. Requests to other hosts were blocked; the only ones attempted were for maps and web fonts. Mail was replaced by the built-in mock. All servers were stopped at the end.

Chromium could not start inside the command sandbox (it needs a system port that the sandbox refuses). It was started outside the sandbox, which is the documented alternative.

"Seen" below means seen in the browser. Goal 1 was to see eleven known findings; the result is in section 5. Goal 2 was to walk the main journeys and report what is wrong.

Two steps of the phone journey did not go through mail: the personal link and the verification code are stored only as hashes, and the mock does not log them. The link in the test database was replaced by one with a known value, and the code was found by trying all values against its hash with the made-up secret.

Reproduction specs (they assert the correct behaviour, so they fail today; each file also has controls that pass):

| Spec                                                                                                   | Result             |
| ------------------------------------------------------------------------------------------------------ | ------------------ |
| `apps/frontend/src/app/experiences/persons/ui/people-total-after-refresh.auditG8.spec.ts` (G8-1, G8-2) | 2 failed, 2 passed |
| `apps/backend/src/app/modules/demo/demo-door-results.auditG8.spec.ts` (G8-6)                           | 1 failed, 1 passed |

No existing file was changed.

## 2. Business invariants checked

| Invariant                                                                 | Where enforced                                          | Result                                                                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A person is stored as typed, with the email in lowercase                  | person form, `persons` service                          | Holds, with accents, an apostrophe and a chosen household                             |
| A bulk tag reaches exactly the selected rows                              | data grid, tag service                                  | Holds: 60 matching rows, 60 tag links                                                 |
| The count of a smart list equals the matching people                      | lists module                                            | Holds: 364 on the page and 364 in the database                                        |
| The total above a grid equals the total below it                          | `persons-grid.ts`, `companies-grid.ts`, `grain-tabs.ts` | Fails after a record is added (G8-1)                                                  |
| A page that is opened again shows current data                            | `cached-page-loader.ts`                                 | Holds for pages that use the loader; fails for the data grids (G8-2)                  |
| The number of recipients stated before a send is close to the real number | `newsletter-add.state.ts`                               | Fails when many people are not subscribed (G8-4)                                      |
| An event does not take more registrations than its capacity               | public event routes                                     | Holds: two registered, the third was told that the event is full                      |
| A public form stores the submission and the person                        | public form routes                                      | Holds                                                                                 |
| A gift recorded by hand appears in totals and gets a receipt number       | donations module                                        | Holds                                                                                 |
| A volunteer sees nothing before the code and the approval                 | `companion-gate.ts`, companion access service           | Holds: a wrong code was refused, and the waiting page stayed until staff approved     |
| Results recorded without a connection are sent later, once                | phone app store and queue                               | Holds: one result waited, was sent after the connection returned, and was stored once |
| The phone and the staff page count the same doors as attempted            | `canvass-derive.ts`, turf detail                        | Holds for results from the phone; fails for sample data (G8-6)                        |

## 3. Findings

### G8-1: The totals above People and Companies stay old after a record is added

- **Severity:** P3. **Status:** reproduced (browser and spec). Households has the same code and was confirmed by reading.
- **Where:** `apps/frontend/src/app/experiences/persons/ui/persons-grid.ts:80` and `loadTotalCount`; `apps/frontend/src/app/experiences/companies/ui/companies-grid.ts:72-84`; `apps/frontend/src/app/experiences/households/ui/households-grid.ts:299,381,401`; `apps/frontend/src/app/shared/components/grain-tabs/grain-tabs.ts` (`loadCounts`).
- **What happens:** The sentence beside the title ("379 people total") and the numbers in the People, Households and Companies tabs are loaded when the page is created and after a delete in the grid. They are not loaded again when the rows are. The pages stay in memory between visits, so the old numbers stay until the browser is reloaded. The Refresh button does not correct them either.
- **Trigger:** Open People, add a person, return to People.
- **Evidence:** After one person was added, the rows were loaded again, but the title still said "379 people total" and the tab "People 379"; a reload gave 380. After Refresh the page said "1–25 of 382" below and "380 people total" above. For companies, "19 people in 11 companies" and "Companies 11" stayed after a company was added; a reload gave 12.
- **Attempts to disprove:** The comment of the tabs says that a count is "never a fake or stale one", so the old number is not intended. The delete path does load the counts again, so only the other changes were left out.
- **Reproduction:** spec named above, test "G8-1". Failure: `AssertionError: expected 'People1Households0Companies0Filters F…' to contain '2 people total'`. The same output shows "1 person total" and "1–2 of 2".
- **Suggested regression test:** the spec, and the same for companies and households.
- **Direction of repair:** Load the sentence and the tab counts again each time the grid loads its rows because of a change or the Refresh button.

### G8-2: People, Households, Companies, Lists and Donations show the rows of the first visit when they are opened again

- **Severity:** P3. **Status:** reproduced for People (browser and spec). The other grids were confirmed by reading.
- **Where:** `apps/frontend/src/app/shared/components/datagrid/datagrid.ts:919-927`; `apps/frontend/src/app/routing/cached-page-loader.ts` (comment on grids); `apps/frontend/src/app/dashboard.routes.ts:33,67,136,279,284,600`.
- **What happens:** These pages are kept in memory. When one is shown again, the data grid does not ask the server. It only listens to a counter of saves made in the same tab. People added by a public form, an event registration, a colleague or a volunteer stay missing until Refresh is pressed or the browser is reloaded.
- **Trigger:** Open People, go to the dashboard, let somebody register through a public page, open People again from the menu.
- **Evidence:** After two public registrations, People still said "1–25 of 380". Refresh gave 382, and so did a reload.
- **Attempts to disprove:** The other cached pages do load again. The comment in their loader gives this reason: the counter "counts saves made in this tab only, not those of colleagues, public forms or background jobs". The same comment says that grids do not need the reload because of that counter, which contradicts its own reason. The Refresh button is a recovery, but nothing tells the user that rows are missing.
- **Reproduction:** spec named above, test "G8-2". Failure: `AssertionError: expected 1 to be greater than 1` (number of row requests). The control shows that a save in the same tab does load the rows again.
- **Suggested regression test:** the spec.
- **Direction of repair:** Let the data grid also load its rows when its page is shown again, without losing page, filters and selection.

### G8-3: The currency code in the "Record donation" window is hidden behind the amount field

- **Severity:** P3. **Status:** reproduced in the browser.
- **Where:** `apps/frontend/src/app/experiences/donations/ui/record-donation-dialog.html:75-86`.
- **What happens:** The code (for example "CAD") is placed before the field, and the background of the field covers it. The user sees an empty space at the left of the amount and no currency anywhere near it.
- **Trigger:** Donations, "Record donation".
- **Evidence:** Screenshot, and the topmost element at the centre of the label is the input `rd-amount`, not the label.
- **Attempts to disprove:** The room left for the code (`pl-16`) shows that it is meant to be visible. The text is in the page, so a test that only reads text does not notice this.
- **Reproduction:** Open the window and call `document.elementFromPoint` at the centre of the label: it returns the input. No spec was written, because the test environment does not draw the page.
- **Suggested regression test:** a browser test with the same check.
- **Direction of repair:** Raise the label above the input, or place it after the input.

### G8-4: The number of recipients stated for a newsletter includes people who are not subscribed

- **Severity:** P3. **Status:** reproduced for the stated number; the real audience was confirmed by reading the query and counting in the database. No newsletter was sent.
- **Where:** `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.state.ts:90-98`; `parts/newsletter-add-audience-step.html:217-252`; `parts/newsletter-add-review-step.html:21-22`; `newsletter-add.ts:576-620,720`; real audience: `apps/backend/src/app/modules/newsletters/repositories/newsletters.repo.ts:409-419`.
- **What happens:** The estimate adds up the sizes of the chosen lists and tags. A newsletter goes only to people who are subscribed in its campaign. The page does not say so. It names two reasons for a lower number: overlap and bounced addresses. The confirmation says that the exact number is worked out "after overlapping lists and tags are counted once".
- **Trigger:** Choose a list in which many people have no subscription and go to the review step.
- **Evidence:** With a list of 364 people the page said "about 364 people" and offered "Send to about 364 people". Only 91 people of the campaign were subscribed.
- **Attempts to disprove:** The number is called an estimate, and too many recipients are never mailed, so nobody receives mail without consent. But the stated reasons cannot explain a number that is four times too high. The same number is compared with the monthly allowance, so the allowance can be shown in red without need. REVIEW5 item 19 is only about people counted twice. A04-2 is about lists of another campaign.
- **Reproduction:** the steps above.
- **Suggested regression test:** the wizard states the number that the recipient query returns for the same choice.
- **Direction of repair:** Ask the server for the count of the real recipient query. At the least, say that only subscribed people receive it.

### G8-5: The review step names the template "Empty canvas" for a draft made from another template

- **Severity:** P3. **Status:** reproduced in the browser.
- **Where:** `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.state.ts:62,120-126`; `parts/newsletter-add-review-step.html:8`.
- **What happens:** The chosen template is not stored with the draft. When a draft is opened again, the choice starts at "Empty canvas", and the review step states that as a fact.
- **Trigger:** Start a newsletter from "Weekly digest", leave, open the draft again and go to the review step.
- **Evidence:** The review step showed "Template: Empty canvas", although the content was that of the weekly digest.
- **Attempts to disprove:** The content itself is right and is sent as written. Only the statement is wrong, at the step where the sender checks the facts.
- **Suggested regression test:** open a stored draft and check that the review step names no template, or the right one.
- **Direction of repair:** Leave the line out for a draft that was opened again, or store the choice.

### G8-6: Some sample doors show "Not visited" on the phone although they were tried

- **Severity:** P3. **Status:** reproduced (browser and spec). Sample data only.
- **Where:** `apps/backend/src/app/modules/demo/demo-data-residents.ts:554-560`; `apps/backend/src/app/modules/canvassing/services/companion-turf.service.ts:52,195-207`.
- **What happens:** The sample data records "not home" for a door as a whole. The product records that result only for a named resident; for a door it uses "no answer". The phone app does not know the result for a door, so it treats the door as not visited.
- **Trigger:** Sign up, keep the sample data, assign the Somerset turf and open it on a phone.
- **Evidence:** The door said "Mai N. tried this door 1 day ago" and "Not visited" in the same row. The phone said 22 of 38 doors attempted, the staff page 23 of 38. In the sample workspace 22 results have this value.
- **Attempts to disprove:** The phone app cannot record this value for a door ("Not home" in the list stored `no_answer`), so real results are not affected in this way. Reading suggests one more case: if a resident is deleted, the results that name the resident lose the name. This was not tested.
- **Reproduction:** `demo-door-results.auditG8.spec.ts`. Failure: `AssertionError: expected [ 'not_home' ] to deeply equal []`.
- **Suggested regression test:** the spec.
- **Direction of repair:** Use "no answer" in the sample data for doors without a named resident.

### G8-7: The Donations page says "No donations recorded yet" while the totals are loading

- **Severity:** P3. **Status:** seen once in the browser under heavy load; confirmed by reading.
- **Where:** `apps/frontend/src/app/experiences/donations/ui/donations-grid.ts:86-125,277`.
- **What happens:** Until the totals arrive, missing totals are treated as zero. The title says "No donations recorded yet" and the tiles show $0.00 and 0 gifts, also while gifts are already listed below.
- **Trigger:** Open Donations when the totals take longer than the rows.
- **Evidence:** Seen for more than two seconds with 15 gifts listed. Normally it lasted less than 0.3 seconds.
- **Attempts to disprove:** A failed request has its own message (`summaryFailed`), so only the waiting state was left out. A09-7 is about failed requests on other pages.
- **Suggested regression test:** with an unanswered totals request, the title does not say that there are no donations.
- **Direction of repair:** Leave the title and the tiles without a number until the totals arrive.

## 4. Rejected suspicions

| Suspicion                                                   | Reason                                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| The tag filter finds nothing                                | My script stored tags with capitals; the product stores them in lowercase                                |
| Adding a person fails with 404                              | My script left out the setting for the current campaign; it works in a workspace made by sign-up         |
| Issues are offered as tags for a newsletter audience        | Intended (`newsletter-audience.ts`)                                                                      |
| Built-in lists show 0 people at first                       | Only on the first view after sign-up; the count is worked out in the background and was right afterwards |
| "Cut 0 turfs"                                               | All doors of the list were already in turfs, and the page says so                                        |
| A finished newsletter cannot be sent                        | The unchanged template text scored 45 and was blocked, as intended                                       |
| The turf map counts 39 locations for 38 doors               | It also counts the volunteer who is walking                                                              |
| "Blocked script execution in about:srcdoc" in the console   | The preview of an email deliberately does not run scripts                                                |
| "0 in the field now" beside a turf that says "Knocking now" | The two terms have different time limits in the page; the rule was not traced, so nothing is claimed     |

## 5. Coverage ledger

Known findings (goal 1):

| Finding | Seen in the browser | Note                                                                                                                                                |
| ------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| A04-1   | Yes                 | The reply request carried the office campaign for an email of the election campaign. No mailbox was connected, so the server then refused the send  |
| A04-2   | Yes                 | The chosen list was shown as "List · 0", only office lists were offered, estimate "about 0 people"                                                  |
| A05-2   | Yes                 | An automation paused by an administrator was active again after the owner saved a page opened earlier                                               |
| A07-2   | Partly              | Opening a notification as a Viewer gave 403 and it stayed unread. The passkey question, notification switches and picture were not tried            |
| A07-5   | Yes                 | The hint was shown in the editor, and the public page printed the test remark under its title. The page was published directly in the test database |
| A09-1   | Yes                 | The edit page asked "Told they have died?" for a person already recorded; confirming replaced the date of death with today                          |
| A09-2   | Yes                 | Leaving a task with unsaved text gave no question, and the text was lost                                                                            |
| A09-3   | Yes                 | One click on a template replaced the written text, and autosave stored it                                                                           |
| A10-1   | Yes                 | Tag alone 2 rows, issue alone 2 rows, both together 0, although one person has both                                                                 |
| A10-2   | Yes                 | After Cancel the filter was shown as active; the next page used it                                                                                  |
| A10-3   | Yes                 | "Added Partner to 1 company." was shown, and no tag was stored                                                                                      |

Journeys (goal 2):

| Area                                          | Depth   | Note                                                                                                             |
| --------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| Opening pages (47 empty, 30 with sample data) | Full    | No console error and no failed request except blocked outside hosts                                              |
| Sign-up, waiting for approval, sign-in        | Full    | No defect                                                                                                        |
| Add and edit a person                         | Full    | G8-1                                                                                                             |
| Grid filter, select, bulk tag                 | Full    | G8-2; tags right                                                                                                 |
| Lists                                         | Partial | A smart list was made and checked; a fixed list was not made by hand                                             |
| Newsletter draft                              | Partial | Draft, autosave, audience, review; not sent                                                                      |
| Event and public registration                 | Full    | Times, capacity and staff view right                                                                             |
| Form and public submission                    | Full    | No defect                                                                                                        |
| Donation by hand                              | Full    | G8-3, G8-7                                                                                                       |
| Turf and phone page                           | Full    | Assign, verify, approve, survey with yard sign and email, one result without a connection, staff turf page; G8-6 |

## 6. Not examined and limits

- Only Chromium was used; no Safari, no Firefox and no real phone.
- Maps were not drawn, because the map provider was blocked. Drawing a turf by hand was not tried.
- No newsletter, reply or text message was sent, and no card payment was made.
- Imports, exports, two-step sign-in, passkeys, billing, the donor portal and delivery outings were opened at most, not used.
- The development build was used, not the production build.
- The machine was under heavy load from other work, so no statement about speed is made.
