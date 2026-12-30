# pplCRM UI and UX review

Date: 29 December 2026. Reviewed at commit `d77b0130f` on `main`. No application code was changed.

Every finding below was seen in the running app (frontend on port 4200, backend on port 3000, volunteer phone app on port 4300) in a new throwaway workspace, first with the demo data and then after removing it, on the Free plan. Sizes: 1440 × 900 (desktop) and 375 × 812 (phone, touch). Screenshots are in [ux-review/](ux-review/). All data in them is generated test data.

Three limits on the evidence, stated first because they affect what the review can claim:

- The backend ran from a bundle built at 16:40 that day. Another session was editing backend files in the same working tree, so the bundle includes that session's uncommitted backend changes. All findings are about frontend behaviour or plan rules that I also confirmed in committed code.
- This machine has no local file storage, no Stripe keys, no SMS provider, no connected mailbox and no valid Google Maps key. The last step of an import, card payments, plan upgrade, a real email send and every map could not be completed. Section 6 lists exactly what was not covered.
- I found no P1 problem. The app is in good shape: no page scrolls sideways at either size, almost every control has a name that assistive technology can read, unsaved work is protected on the forms I tested, and the volunteer phone app is strong.

---

## 1. The five changes I would make first

| #   | Change                                                                                                        | Why first                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Mark features that the plan does not include as locked before the user starts, not at the last button (UX-01) | Free is the default plan. Lists, Automations and others look fully available. A new user builds a list through four steps, or a whole automation, and is refused only on the final button. |
| 2   | Put the cursor in the reply when a reply opens in the Inbox (UX-02)                                           | After pressing `r` or clicking Reply, typed text does not go into the reply. It closes the reply and stars or closes conversations instead.                                                |
| 3   | Give "Mark complete" on a task a confirmation with Undo (UX-03)                                               | One click removes the task with no message. The next task moves under the pointer, so a second click completes a different task.                                                           |
| 4   | Keep the Save button reachable on long forms (UX-06)                                                          | On a phone the "Create person" button is 1,236 px above the bottom of the form. It is the shared page header, so one change repairs every add and edit form.                               |
| 5   | Stop the grid rows moving when the first row is ticked (UX-04)                                                | The shared grid is used on People, Households, Companies and Donations. Ticking one row moves every row down 58 px, so the second tick lands on the wrong row.                             |

---

## 2. Summary table

| ID    | Priority  | Type        | Title                                                                                                | Screen or flow                                                                                 | Effort |
| ----- | --------- | ----------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------ |
| UX-01 | P2        | Issue       | Features outside the plan look available and are refused at the last step                            | Lists, Automations (observed); Forms, Donations, Canvassing, Shifts, Teams (same rule in code) | M      |
| UX-02 | P2        | Issue       | A reply opens without the cursor in it; typed text runs shortcuts and closes the reply               | Inbox                                                                                          | S      |
| UX-03 | P2        | Issue       | "Mark complete" gives no confirmation or Undo, and the list moves under the pointer                  | Tasks list                                                                                     | S      |
| UX-04 | P3        | Issue       | Ticking the first row moves all rows down 58 px                                                      | People, Households, Companies, Donations grids                                                 | S      |
| UX-05 | P3        | Issue       | Changes on the person record save with no confirmation and no Undo                                   | Person record                                                                                  | S      |
| UX-06 | P3        | Improvement | Save buttons scroll out of view on long forms                                                        | New person (measured); New shift and New task use the same header                              | S      |
| UX-07 | P3        | Improvement | Phone number and email on a person record cannot be tapped to call or write                          | Person record, phone                                                                           | S      |
| UX-08 | P3        | Issue       | Phone fields accept any text                                                                         | New person, Edit person                                                                        | S      |
| UX-09 | P3        | Improvement | Three paragraphs of technical help before the first list rule                                        | New list, step 3                                                                               | S      |
| UX-10 | P3        | Issue       | Volunteer cannot correct a mistyped address on the code screen; one sentence is wrong for join links | Volunteer phone app, join flow                                                                 | S      |
| UX-11 | P3        | Improvement | A reload during sign-up empties every field                                                          | Sign-up                                                                                        | S      |
| QW-1  | Quick win | Issue       | A failed sign-in message stays on screen after a successful sign-in                                  | Sign-in, Dashboard                                                                             | S      |
| QW-2  | Quick win | Issue       | The "Add filter" panel does not close on Escape or a click outside                                   | All grids                                                                                      | S      |
| QW-3  | Quick win | Issue       | The locked Inbox shows its explanation and also a red error                                          | Inbox on Free                                                                                  | S      |
| QW-4  | Quick win | Issue       | The record pager says "filtered" when no filter is applied                                           | Person record, Task                                                                            | S      |
| QW-5  | Quick win | Issue       | Empty-state text is cut off on a phone                                                               | Import / export, Approvals                                                                     | S      |
| QW-6  | Quick win | Issue       | Setup ticks "Your people" by counting demo people it is about to delete                              | Set up my workspace                                                                            | S      |
| QW-7  | Quick win | Improvement | The newsletter pre-send list names settings pages but does not link to them                          | Newsletter details                                                                             | S      |
| QW-8  | Quick win | Issue       | The first letter typed after ⌘K is lost                                                              | Top search box                                                                                 | S      |
| QW-9  | Quick win | Issue       | Two pieces of text on every screen are below 4.5:1 contrast                                          | Top bar                                                                                        | S      |
| QW-10 | Quick win | Improvement | "Mark as deceased" and "Mark as do-not-contact" look like plain text                                 | Person record                                                                                  | S      |

Effort: S = under a day, M = one to three days, L = more.

---

## 3. P2 findings

### UX-01 Features outside the plan look available and are refused at the last step

**What happens.** In a workspace on the Free plan, with the demo data removed:

1. Open Lists. The page shows a "New list" button and no notice. ![Lists on Free](ux-review/04-free-plan-lists-screen-no-lock.png)
2. Press New list, choose People list, Smart list, Next, Next, type a name, press "Create smart list (3 now)".
3. A red message appears: "Lists (segments) requires the Grassroots plan or higher. Upgrade on the Billing page to unlock it." The wizard stays open with the work in it and no way to keep it. ![List refused](ux-review/02-free-plan-list-refused-at-last-step.png)

The same happens in Automations: choose the "Welcome new supporters" recipe, the full designer opens, press "Save draft", and the save is refused with "Automations requires the Grassroots plan or higher." ![Automation refused](ux-review/03-free-plan-automation-refused-on-save.png)

On the same plan I opened "Cut new turfs" in Canvassing (two steps in), "New form", "Record donation" and "New shift" without seeing any lock notice. I did not press their final buttons. The plan table in `libs/common/src/lib/billing/plans.ts` (lines 491 to 511) puts Forms, Donations, Automations, Lists and Volunteer management on Grassroots and Canvassing and Deliveries on Movement.

Only Inbox is treated differently: it is dimmed in the sidebar and its page explains the plan.

**Who it affects.** Every workspace on Free, which is what every new workspace is after the demo. The sidebar shows eleven working areas, and about seven of them cannot save anything. The user learns this only after doing the work. The setup screen does say "Grassroots or Movement: Forms, lists, automations, donations, and field tools", but that is one sentence on one step.

**Fix.**

- In `applyPlanGates` in `apps/frontend/src/app/layout/sidebar/sidebar.ts` (line 221), mark every item whose feature is above the plan as `planLocked`, not only `/inbox`. The dimmed look, tooltip and Billing message already exist.
- On each locked page, show the same notice the Inbox shows and disable the create button. Suggested wording, per feature:
  - Title: "Lists are part of the Grassroots plan."
  - Body: "You can look around. To create a list, choose a plan that includes it."
  - Button: "See plans"
  - Disabled create button tooltip: "Needs the Grassroots plan"
- If a save is still refused (plan changed in another tab), replace the red error with a dialog that offers "See plans" and "Keep editing".

**Files.** `apps/frontend/src/app/layout/sidebar/sidebar.ts`, `libs/common/src/lib/billing/plans.ts`, the list, automation, forms, donations, canvassing, shifts and teams pages under `apps/frontend/src/app/experiences/`.

**Basis.** Observed for Lists and Automations. For the other five areas, observed that no lock is shown; the refusal itself is read from the plan table in code.

### UX-02 A reply opens without the cursor in it; typed text runs shortcuts and closes the reply

**What happens.**

1. Inbox, open any conversation.
2. Press `r` (or click the Reply button). The reply opens with the quoted email.
3. Start typing.

Keyboard focus is still on the conversation row in the list, not in the reply. I measured it 1.5 seconds after the reply opened: the focused element was the row button. ![Focus on the row](ux-review/01-inbox-reply-focus-on-list.png)

I then typed "yes see". The space pressed the focused row, which closed the reply without asking. The letters that followed ran as shortcuts: `s` starred a conversation and `e` marked conversations as done. The counts changed from Open 7, Closed 9 to Open 5, Closed 11, and nothing was typed into any reply. A "Marked done. Undo" message does appear for the last one.

When I clicked inside the editor first, typing worked.

**Who it affects.** Anyone who answers email from the keyboard, and anyone who clicks Reply and types without first clicking in the editor. Answering email is the main daily task in the Inbox. The harm is a conversation closed without an answer.

**Fix.** When a reply, reply-all or forward opens, put the cursor in the message body at the top, above the quoted text. For a new email, put it in the To field. While a reply is open, a key press on a list row should not select another email without the existing "Leave without saving?" question.

**Files.** `apps/frontend/src/app/experiences/emails/ui/email-client/email-client.ts` (`openCompose`, `handleDocumentKeydown`), `apps/frontend/src/app/experiences/emails/ui/email-compose/email-compose.ts`.

**Basis.** Observed, three runs.

### UX-03 "Mark complete" gives no confirmation or Undo, and the list moves under the pointer

**What happens.**

1. Tasks, List view. Each row has a square checkbox (select) and a faint circle with a tick (title "Mark complete").
2. Click the circle on the first task.

The task disappears at once. No message appears and there is no Undo. The line at the top still says "12 open tasks" until the page is reloaded. The next task is now under the pointer, with its own "Mark complete" circle in the same place. ![After one click](ux-review/05-task-mark-complete-no-feedback.png)

In the screenshot the urgent task "Replace the damaged sign at 153 James Street" is gone after one click and the pointer is on "Call Marc Tremblay…".

To reverse it, the user has to open the Done filter, find the task, open it and change its status.

**Who it affects.** Everyone who uses the task list. A double-click, or a click meant for the checkbox 32 px to the left, completes a task that someone else may be waiting on. The Inbox already handles the same action well ("Marked done. Undo").

**Fix.**

- Show the standard message with Undo: "Marked done: Replace the damaged sign at 153 James Street. Undo".
- Keep the completed row in place, struck through, for about three seconds before it leaves, so the rows do not move under the pointer.
- Update the summary line when a task is completed.
- Make the circle easier to tell apart from the checkbox: use the normal icon colour, not 50% grey.

**Files.** `apps/frontend/src/app/experiences/tasks/ui/tasks-list.html`, `apps/frontend/src/app/experiences/tasks/ui/tasks-list.ts`.

**Basis.** Observed, two runs.

---

## 4. P3 findings

### UX-04 Ticking the first row moves all rows down 58 px

**What happens.** People, tick the checkbox of the first row. A bar with "1 selected · Add tag · Remove tag · Add to list · Export · Merge · Clone · Delete 1 person" is inserted above the column headers. Every row moves down. I measured the second row: 308 px before, 366 px after. ![Selection bar](ux-review/06-people-selection-bar-shifts-rows.png)

A user who ticks several rows one after another clicks the second time on the row above the one intended.

**Who it affects.** Anyone selecting rows for a bulk action in People, Households, Companies or Donations.

**Fix.** Reserve the space, or show the bar over the filter row (the row with "Add filter · Tags · Issues · Lists"), so the table does not move.

**Files.** `apps/frontend/src/app/shared/components/datagrid/ui/datagrid-bulk-bar.html`, `apps/frontend/src/app/shared/components/datagrid/datagrid.html`.

**Basis.** Observed on People. The other grids use the same component.

### UX-05 Changes on the person record save with no confirmation and no Undo

**What happens.** On a person record, the right column has drop-downs for Support level, Voting status, Yard sign, Volunteer, Staff and Senior. Choosing a value saves it at once. Nothing on screen confirms it: no message, no "Saved" mark, no Undo. I changed Support level from Strong to Leaning, reloaded, and it was saved. ![Inline change](ux-review/09-person-inline-change-no-confirmation.png)

"Log an interaction → Call → Log call" behaves the same way: the dialog closes and nothing says the call was logged. It also accepts an empty note.

**Who it affects.** Staff who update support levels during phone banking. The drop-downs look like plain text with a small arrow, so an accidental change with the scroll wheel or keyboard is easy to make and hard to notice. Support level drives lists and canvassing.

**Fix.** After each inline save show the standard message with Undo, for example "Support level changed to Leaning. Undo". After logging: "Call logged for Marc Tremblay."

**Files.** `apps/frontend/src/app/experiences/persons/ui/person-campaign-facts.ts` and `.html`.

**Basis.** Observed.

### UX-06 Save buttons scroll out of view on long forms

**What happens.** New person has its Cancel, "Save & add more" and "Create person" buttons in the page header only. The header scrolls away with the form. After scrolling to the last field I measured the "Create person" button 1,236 px above the screen on a phone and 79 px above it on desktop. ![Phone form bottom, right panel](ux-review/10-phone-person-record-and-add-form.png)

**Who it affects.** Anyone adding a person on a phone, for example at an event. They fill in the form, reach the end, and find nothing to press. New shift and New task use the same header.

**Fix.** Make the header's action row stay at the top of the scrolling area (sticky), or repeat the primary button at the end of the form on screens narrower than 768 px.

**Files.** The shared detail layout and header used by the add and edit pages (`pc-detail-layout`, `pc-detail-header`).

**Basis.** Observed and measured on New person. Judgment that the other forms share it, from their screenshots.

### UX-07 Phone number and email on a person record cannot be tapped

**What happens.** On a person record the address is a link, but the mobile number and the email are plain text with a copy icon. The page contains no `tel:`, `sms:` or `mailto:` link. ![Phone person record, second panel](ux-review/10-phone-person-record-and-add-form.png)

**Who it affects.** Staff and organizers using the CRM on a phone. Calling a supporter means copying the number and pasting it into the dialler.

**Fix.** Make the mobile and home numbers `tel:` links and the email a `mailto:` link. Keep the copy icon.

**Files.** The contact panel of the person record under `apps/frontend/src/app/experiences/persons/ui/`.

**Basis.** Observed.

### UX-08 Phone fields accept any text

**What happens.** New person, type "abc" in Mobile phone, press Create person. The person is saved with mobile "abc" (I confirmed the stored value). The email field on the same form does check its format. ![Form with abc](ux-review/19-new-person-phone-not-checked.png)

**Who it affects.** Anyone who later sends that person a text. Canvassing links and volunteer codes are sent by text, so a bad number fails later, away from the place where it was typed. I could not tell from the code whether accepting any text is deliberate.

**Fix.** Check on leaving the field that the value has at least 7 digits and only digits, spaces, `+`, `-`, `(`, `)` and an extension. Message: "Enter a phone number, like 613-555-0101."

**Files.** `apps/frontend/src/app/experiences/persons/` add and edit form, and the shared person schema in `libs/common/src/`.

**Basis.** Observed.

### UX-09 Three paragraphs of technical help before the first list rule

**What happens.** New list, step 3 "Filters". Before any rule exists the page shows three blocks of text, including "“Is set, but not” and “is set, without” leave out people with no value. On tags and issues, “has one …” matches people with at least one other tag or issue, even if they also have the one you name." and a paragraph about "Any electoral boundary". ![List rules](ux-review/13-list-rules-help-text.png)

**Who it affects.** A first-time user building a simple list ("everyone tagged Student"). The text describes edge cases of operators they have not yet seen.

**Fix.** Keep one line: "Add a condition to choose who is in this list. With no conditions, the list holds everyone." Show the operator notes next to the operator they describe, only when that operator is chosen. Show the boundary note only when a geography field is chosen.

**Files.** `apps/frontend/src/app/experiences/lists/ui/list-form.ts`.

**Basis.** Observed; the judgment is that it is too much at that point.

### UX-10 Volunteer cannot correct a mistyped address on the code screen

**What happens.** A volunteer opens a turf join link, types a name and "Email or mobile number", and presses "Send me a code". The next screen says "Enter the 6-digit code sent to v•••@example.com." It offers "Verify code" and "Resend code". There is no way to go back and correct the address. ![Code screen](ux-review/14-volunteer-code-screen.png)

The same screen says "This personal link only works for you, so we verify each new phone once." That is true for a personal link but not here: the volunteer arrived by a shared join link that anyone can open.

**Who it affects.** A volunteer at the door of a campaign office who mistypes an address on a phone keyboard. The rest of the volunteer flow is very good: code, approval, "Start walking", two-tap results with Undo, and a reload that continues the shift. ![Volunteer flow](ux-review/20-volunteer-app-flow.png)

**Fix.** Add a link under the code boxes: "Wrong address? Go back". For join links, change the sentence to "We check each new phone once before it can see any addresses."

**Files.** `apps/companion/src/app/gate/companion-gate.ts`.

**Basis.** Observed.

### UX-11 A reload during sign-up empties every field

**What happens.** Sign-up, fill in step 1, press Continue, then reload the page at step 2. The page returns to step 1 with first name, organization, email and password all empty. ![After reload](ux-review/16-signup-reload-empty.png)

**Who it affects.** A new visitor who reloads or whose phone browser discards the tab while they look up their organization's address for step 3. This is the first screen of the product.

**Fix.** Keep first name, organization name and email for the browser session and restore them. Do not keep the password; ask for it again with the note "Enter your password again to continue."

**Files.** `apps/frontend/src/app/auth/signup-page/signup-page.ts`.

**Basis.** Observed. The project's own notes describe this behaviour, so it is known; I list it as an improvement.

---

## 5. Quick wins

### QW-1 A failed sign-in message stays after a successful sign-in

Type a wrong password, then the right one. The Dashboard opens with the red message "Check your email and password, then try again." still on screen. On a first visit it covers the Skip and Next buttons of the tour. ![Stale error](ux-review/07-stale-sign-in-error-on-dashboard.png)
Fix: clear sign-in errors when sign-in succeeds. File: `apps/frontend/src/app/auth/signin-page/signin-page.ts`. Basis: Observed. (Error messages are meant to stay until closed. This one is no longer true once sign-in works.)

### QW-2 The "Add filter" panel does not close on Escape or a click outside

People, press "Add filter". Press Escape: the panel stays. Click on a row: the panel stays and covers the first rows. Only Cancel or Apply closes it. ![Panel stays open](ux-review/08-add-filter-popover-stays-open.png)
Fix: close on Escape and on a click outside, and return focus to the "Add filter" button. File: `apps/frontend/src/app/shared/components/datagrid/ui/datagrid-filter-chips.html`. Basis: Observed. Affects every grid.

### QW-3 The locked Inbox shows its explanation and also a red error

On Free, open Inbox. The page correctly explains "The shared inbox is part of the Grassroots plan." A red error also appears and stays: "Shared inbox (mailbox sync) requires the Grassroots plan or higher. Upgrade on the Billing page to unlock it." ![Banner and error](ux-review/12-free-plan-inbox-banner-and-error.png)
Fix: do not request the inbox when the plan does not include it. File: `apps/frontend/src/app/experiences/emails/ui/email-client/email-client.ts`. Basis: Observed.

### QW-4 The record pager says "filtered" when nothing is filtered

Open a person from the unfiltered People list. The pager reads "1 of 378 filtered". ![Pager](ux-review/18-person-record-pager-filtered.png)
Fix: show "1 of 378" when no filter or search is active, and "1 of 12 filtered" only when one is. File: `apps/frontend/src/app/services/record-navigation.service.ts` and the detail header that prints it. Basis: Observed.

### QW-5 Empty-state text is cut off on a phone

At 375 px, the empty Import / export page shows "Bring in people, companies, households or" with the rest cut off, and Approvals shows "No volunteers yet" and its sentence cut off at the right edge. The text sits inside a table that is wider than the screen. ![Clipped text, first and last panels](ux-review/11-phone-empty-states-clipped.png)
Fix: when a table has no rows, give the empty state the width of the screen, not of the columns. Files: `apps/frontend/src/app/experiences/imports/ui/imports-page.html`, `apps/frontend/src/app/experiences/volunteer-access/ui/volunteer-access-page.html`, and the shared table shell. Basis: Observed.

### QW-6 Setup ticks "Your people" by counting demo people it is about to delete

On "Set up my workspace", step 1 says 378 people will be deleted. On the same screen step 6 "Your people" already has a tick and says "381 in your workspace". ![Setup](ux-review/15-setup-your-people-ticked.png)
Fix: while demo data is present, count only the people the user created ("3 of your own in your workspace"). File: `apps/frontend/src/app/experiences/go-live/`. Basis: Observed.

### QW-7 The newsletter pre-send list names settings pages without linking to them

A draft newsletter lists what is missing: "Sender: Enter who it is from, or set a default sender under Workspace → Communications." and "Mailing address of your organization: Set it under Workspace → Organization." Neither is a link. ![Checklist](ux-review/17-newsletter-checklist-not-linked.png)
Fix: make "Workspace → Communications" and "Workspace → Organization" links, and make "Audience" open the draft at the audience step. File: `apps/frontend/src/app/experiences/newsletters/ui/newsletter-detail.ts`. Basis: Observed.

### QW-8 The first letter typed after ⌘K is lost

On People press ⌘K and type "Lovelace" straight away at 70 ms per key. The box holds "ovelace" and the grid is filtered by that. With a 150 ms pause before typing, all letters arrive.
Fix: move focus to the search box in the same event as the shortcut, not after a delay. File: `apps/frontend/src/app/layout/navbar/` and `apps/frontend/src/app/services/command-palette.service.ts`. Basis: Observed with scripted typing; a fast typist would see the same.

### QW-9 Two pieces of text on every screen are below 4.5:1 contrast

Measured in the light theme: the page title in the top bar (13 px) is 4.03:1, and the "Set up my workspace" link in the demo bar (13 px) is 4.47:1. WCAG 2.2 AA asks for 4.5:1 at that size. No failures were measured in the dark theme on People and Inbox.
Fix: use the full text colour for the title, and the darker link colour for the link. File: `apps/frontend/src/app/layout/navbar/navbar.html`. Basis: Observed (computed from the rendered colours).

### QW-10 "Mark as deceased" and "Mark as do-not-contact" look like plain text

On a person record the two lines "Told they have died? Mark as deceased" and "Asked us to stop contacting them? Mark as do-not-contact" are buttons, but they are grey text with no underline, 18 px high. (Visible in the screenshot for UX-05.)
Fix: style the action part as a link ("Mark as deceased") and give each a 24 px target. File: `apps/frontend/src/app/experiences/persons/ui/person-campaign-facts.html`. Basis: Judgment.

---

## 6. What was covered and what was not

### Flows walked, at 1440 px and 375 px unless noted

| Flow                                    | Covered                                                                                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign up, sign in, first dashboard, tour | Empty and invalid input, wrong password, reload mid-way. Tour seen at desktop only.                                                                                                               |
| People: find, open, add, edit           | Search, filters, row selection, cell editing, add form (empty, invalid, long names, double-click, leaving with unsaved changes by link and by Back), record page, inline changes, logging a call. |
| Inbox                                   | Open, reply by key and by mouse, mark done with Undo, reload. Desktop in depth; phone opened and read. Demo emails only.                                                                          |
| Tasks                                   | Add (empty, long name, double-click), list, complete, record page, board.                                                                                                                         |
| Lists and Newsletters                   | List wizard to the last step; newsletter wizard to the audience step, leaving with unsaved work. Newsletter creation is desktop-only by design.                                                   |
| Canvassing and the volunteer phone app  | Turf list, turf page, assigning, "Review and send links", join link, code, approval, walking a street, recording results, Undo, reload. Phone app at 375 px only.                                 |
| Donations and Forms                     | Record-donation dialog (empty input), donation page record, publishing a form, the public form on a phone (empty, invalid, double-click, thank-you page).                                         |
| Setup                                   | All seven steps of "Set up my workspace", removing demo data, empty states of 18 screens on Free.                                                                                                 |
| Import                                  | Wrong file type, upload, column mapping, review, reload mid-way.                                                                                                                                  |
| Also                                    | Users and invite dialog, Billing page, Profile, 404 page, dark theme on three screens, keyboard tab order on People, measured contrast on seven screens.                                          |

Things that worked well and should stay: the "Leave without saving?" prompt names the changed fields and works for links and the Back button; double-clicks never created a duplicate; the public form moves focus to the first error; the volunteer app's buttons are all at least 44 px; no screen scrolled sideways at 375 px.

### Not covered

- **The last step of an import.** It needs local file storage, which is not installed here. The app showed "We couldn't start the import. Try again." after about 15 seconds.
- **Sending a real newsletter or email, mailbox sync, and replies that are actually sent.** No sending identity, SMS verification or mailbox is available locally.
- **Plan upgrade and card payments.** Stripe is not configured locally ("We couldn't open the Stripe payment page").
- **Every map.** The local Google Maps key is invalid, so maps showed Google's own error.
- **Paid plans.** After the demo, everything was tested on Free only. I did not test Grassroots or Movement screens with real data.
- **Roles other than Owner.** Viewer, Editor and Admin were not tested.
- **Screen readers and Safari.** Accessible names, focus order and contrast were checked by script in Chromium. No screen reader was run.
- **Events, Shifts, Teams, Households, Companies, Duplicates, Tags, Automations runs, Receipts, Workspace settings pages.** Opened and looked at, at both sizes. Not driven through their full flows.
- **Tablet widths** between 375 px and 1440 px.

### Left behind on this machine

- One throwaway workspace in the local development database: "UX Review Org", tenant id 52, owner `uxr-1798580281276@example.com`, with four test people and one published form. It was not deleted, because deleting a tenant by hand does not remove all of its rows.
