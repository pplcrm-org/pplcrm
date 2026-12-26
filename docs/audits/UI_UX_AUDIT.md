# pplCRM UI/UX audit

Date: 23 December 2026. Code reviewed: branch `main`, commit `6cc9539ea`. No application code was changed.

The ordered work plan is in [UI_UX_IMPLEMENTATION_PLAN.md](UI_UX_IMPLEMENTATION_PLAN.md). Screenshots are in [UI_UX_AUDIT_SCREENSHOTS](UI_UX_AUDIT_SCREENSHOTS). All data in them is generated test data.

## Contents

1. [Executive summary](#1-executive-summary)
2. [Scorecard](#2-scorecard)
3. [How to read the findings](#3-how-to-read-the-findings)
4. [P0 findings](#4-p0-findings)
5. [P1 findings](#5-p1-findings)
6. [P2 findings](#6-p2-findings)
7. [P3 findings](#7-p3-findings)
8. [Design preferences](#8-design-preferences-not-defects)
9. [Prioritized roadmap](#9-prioritized-roadmap)
10. [Things that should not change](#10-things-that-should-not-change)
11. [Comparison with other products](#11-comparison-with-other-products)
12. [Coverage and limitations](#12-coverage-and-limitations)

---

## 1. Executive summary

### Overall assessment

pplCRM looks finished and is consistent at the level of page layout, color, grids and dialogs. It explains its own state better than most products of its size: filter chips with counts, capped selections, stale data and unsaved changes are all described on screen. It stays fast with 50,000 people.

The main problems are in completing common tasks. Several controls promise something the product does not do. Some frequent tasks require leaving the record. Most form fields have no name that a screen reader can announce. The causes are few, and many sit in shared components, so a small number of changes fixes many screens.

### Major strengths

- One visual theme shared by the CRM and the volunteer app, with working light and dark versions.
- A strong shared data grid: keyboard movement, removable filter chips, honest selection counts, retry on failure.
- Good protection of unsaved work on the main record forms. The prompt names the changed fields and offers Save, Discard or Keep editing.
- Fast responses. With 50,378 people, next page took 82 ms, last page 172 ms and sorting 176 ms on a local machine.
- A volunteer app that records a door result in two taps, with 44 px buttons and visible offline states.

### Major weaknesses

- Controls that do not do what they say: bulk "Add tag" on Companies saves nothing, "Record a donation" on a person opens a card payment, and static lists cannot be edited although the product says they can.
- Form labels are shown but not connected to their fields. On the New person form, 17 of 22 fields have no label that assistive technology can read.
- The daily screens are weaker than the record screens. The inbox message list is 192 px wide, finishing an email returns to the top of the folder, and tasks are not in due-date order.
- Links between features are missing: a task cannot be attached to a person on screen, and a list cannot be sent to directly.
- The read-only Viewer role is offered create, edit and delete controls on most lists and records, and is refused only after filling in a form.

### Five highest-impact improvements

| #   | Improvement                                                                                                               | Findings            |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 1   | Make every promise true: Companies tagging, static list membership, recording a gift from a person                        | UX-01, UX-02, UX-06 |
| 2   | Connect labels and errors to fields in the three shared field components, the grid and the public form                    | UX-03, UX-04        |
| 3   | Rework the inbox layout and what happens after an email is finished                                                       | UX-10, UX-11, UX-12 |
| 4   | Make lists reliable to work through: correct empty message, scroll position kept, search text cleared, tasks in due order | UX-08, UX-09, UX-13 |
| 5   | Apply one rule for Save buttons, unsaved text and dialogs in the shared components                                        | UX-16, UX-18, UX-21 |

### Design maturity

**Between "consistent" and "systematic".** The project has a written design standard, shared components and a shared theme. What it lacks is enforcement and full adoption. There are 338 one-off text sizes, about 209 hand-written panels beside about 204 shared ones, and six hand-built dialogs or drawers. Nothing in the build detects a new deviation (UX-50).

---

## 2. Scorecard

Scores are whole numbers and are the reviewer's judgment, not a measurement. 5 means usable with regular friction. 7 means good with clear gaps. 9 means comparable to the best products in the category.

| Area                  | Score | Reason                                                                                                                                                                             |
| --------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visual design         | 7     | Clean and calm in both themes. Reduced by faint grey text and many 9 to 11 px labels.                                                                                              |
| Design consistency    | 6     | Shared layout, tables and tabs are applied widely. Dates, small text, panels, chips and some dialogs differ by screen.                                                             |
| Navigation            | 7     | Clear sidebar, breadcrumbs and shortcuts from one source. Tabs and filters are not in the address, scroll position is lost, and some links land on the wrong page.                 |
| Workflow efficiency   | 5     | Logging a call takes 3 clicks. A follow-up task, a single tag, list editing, event check-in and shift attendance all need extra steps or a different page.                         |
| Forms and data entry  | 5     | Strong unsaved-change handling. Save buttons follow two opposite rules, labels are not connected, prices are entered in cents, and a new address cannot be typed for a new person. |
| Data presentation     | 6     | Very good grid. Weaker task list, a misleading "no people" message, a hidden Tags column, and hand-built tables without search.                                                    |
| Interaction design    | 6     | Good loading and conflict handling. Little undo outside grid cells, a list that is narrow in the inbox, and one-click cell editing.                                                |
| Accessibility         | 4     | Good keyboard model, focus ring and skip link. Unnamed fields, dialogs that do not manage focus, and faint text affect nearly every screen.                                        |
| Responsive design     | 6     | No page scrolled sideways at 390 px in the 12 pages measured. On phones the grid toolbar uses about half the screen and the pager is cut off.                                      |
| Onboarding            | 6     | Useful demo data, tour and setup checklist. The first sign-up step does not say what is wrong when Continue is pressed on empty fields, and the import link loses the setup bar.   |
| UX writing            | 6     | Mostly plain and specific. Several internal terms, three names for a donation page, and "event" used for shifts.                                                                   |
| Perceived performance | 8     | Fast at 50,000 people, no loading flicker, stale replies are dropped. Exports and newsletter sending do not update on screen.                                                      |
| **Overall UX**        | **6** | A solid product with specific, fixable gaps in daily tasks and accessibility.                                                                                                      |

---

## 3. How to read the findings

**Path prefixes**

| Prefix | Folder                                              |
| ------ | --------------------------------------------------- |
| `A/`   | `apps/frontend/src/app/`                            |
| `E/`   | `apps/frontend/src/app/experiences/`                |
| `G/`   | `apps/frontend/src/app/shared/components/datagrid/` |
| `U/`   | `libs/uxcommon/src/components/`                     |
| `C/`   | `apps/companion/src/app/` (volunteer app)           |
| `B/`   | `apps/backend/src/app/`                             |

**Severity.** P0: prevents a task, loses data, or is a severe accessibility barrier. P1: significantly harms an important or frequent task. P2: a meaningful improvement. P3: polish.

**Evidence.** _Live_ means it was seen in the running application. _Source_ means it was read in the code and not reproduced. _Both_ means both.

**Effort.** S: a contained change in a few files. M: several files, or a new endpoint plus screen work. L: work across many screens.

**Numbering.** Numbers are identifiers, not a ranking. UX-49 is not used. UX-05 was withdrawn in the final check: it said a volunteer could not be added to a shift with the keyboard, but each suggestion contains a real "Add" button.

**Type.** Findings in sections 4 to 7 are usability or accessibility problems, or departures from the project's own design standard (`.claude/skills/pplcrm-design-principles`). Matters of taste are kept apart in section 8.

---

## 4. P0 findings

### UX-01: Bulk "Add tag" on Companies reports success and saves nothing

- **Where:** Companies grid, select rows, Add tag.
- **Files:** `E/companies/services/companies-service.ts:18` (`attachTag` returns `Promise.resolve()`), `A/services/api/abstract-api.service.ts:97`, `G/ui/datagrid-bulk-bar.html:27`, `G/controllers/tag-cell.controller.ts:53`
- **Current behaviour:** The message says "Added auditcheck to 1 company". The database held no such tag afterwards.
- **Evidence:** Both. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/companies-false-tag-success.jpg)
- **Why it matters:** Users believe their segmentation is recorded. The work is lost without any sign.
- **Confidence:** High.
- **Recommendation:** Show "Add tag" only on grids whose records support tags (People and Households). Add a `supportsTags` value to the base service, false by default and true for People and Households. The bulk bar reads it, and the base `attachTagToMany` throws when it is false. `attachTag` is abstract and about 14 services have the same empty version, so those stay but can no longer be reached from the bulk bar.
- **Effort:** S. **Risk:** Low. Adding real company tags is a separate product decision.
- **Accept when:** The Companies bulk bar has no Add tag. People and Households still have it. A test covers the base-class failure.

### UX-02: Static list members cannot be added or removed, and the list page offers "Delete person" instead

- **Where:** Lists, any static list, Members tab. People and Households bulk bars.
- **Files:** `B/modules/lists/trpc.router.ts` (no add or remove procedure), `E/lists/ui/list-view.html:123`, `E/persons/ui/persons-grid.html:18`, `E/households/ui/households-grid.ts:47-48`, `G/ui/datagrid-bulk-bar.html:67`. Existing code that adds a member and fires the trigger: `B/jobs/handlers/workflows.handlers.ts:1331-1339`. Text that promises it: `E/lists/ui/list-form.html:228`, `E/lists/ui/lists-grid.ts:70`, `libs/common/src/lib/help/articles/segmentation.ts:97`
- **Current behaviour:** Selecting a member shows Add tag, Export, Merge, Clone and "Delete 1 person", which deletes the person from the CRM. No screen lets a user add a chosen person to a list. Only an automation step can ("Add to list").
- **Evidence:** Both. [List page](UI_UX_AUDIT_SCREENSHOTS/static-list-page.jpg), [bulk bar](UI_UX_AUDIT_SCREENSHOTS/static-list-delete-person.jpg)
- **Why it matters:** A hand-picked list is the purpose of a static list. A user who wants to remove someone from the list is offered permanent deletion of the contact.
- **Confidence:** High.
- **Recommendation:** Add `lists.addMembers` and `lists.removeMembers`. Add "Add to list" to the shared bulk bar for People and Households. On a static list page, show "Remove from list" and remove Delete, Merge and Clone from that embedded grid. Smart lists show neither Add nor Remove, and their embedded grid also loses Delete, Merge and Clone. Both grid components fix `disableDelete` and `disableMerge` to `false`, so each needs an input for this.
- **Effort:** M. **Dependencies:** Adding members must fire the existing "joined a list" automation trigger. Changing three texts can be done first.
- **Accept when:** Three people can be added to a static list and one removed from the list page, and the removed person still exists.

### UX-03: Public forms have unlabelled fields and silent errors

- **Where:** Published web forms at `/f/:slug`, filled in by the public.
- **Files:** `E/forms/ui/public-form.ts:53` (label with no `for`), `:62`, `:70`, `:109`, `:117`, `:125`
- **Current behaviour:** On the sample volunteer form, four of eight controls (name, email, phone, comments) had no connected label. Submitting it empty showed red messages, but nothing was announced and the cursor did not move. No field is marked required for assistive technology.
- **Evidence:** Both.
- **Why it matters:** A blind supporter cannot complete the form reliably. These pages represent the customer to the public. WCAG 1.3.1, 3.3.1, 3.3.2, 4.1.2, 4.1.3.
- **Confidence:** High for the markup. Not tested with a screen reader.
- **Recommendation:** Give each field an id and connect its label. Set `aria-required`, `aria-invalid` and `aria-describedby`. Put `role="alert"` on errors, group checkboxes in a `fieldset`, and focus the first invalid field. `E/events/ui/public-event.ts` already connects its labels and can be copied.
- **Effort:** S. **Risk:** Low.
- **Accept when:** Every field is announced by its visible label. An empty submit moves focus to the first invalid field and announces the message.

### UX-04: Most CRM form fields and grid checkboxes have no accessible name

- **Where:** All forms built with the shared field components, many hand-written fields, and every data grid.
- **Files:** `U/input/input.ts:11,23,35`, `U/select/select.ts:10,15`, the matching textarea component, `G/datagrid.html:133,395,506,519,529,538`
- **Current behaviour:** The visible label is not connected to the control. Assistive technology falls back to placeholder text, so several fields on New person are named "Optional". Errors are not connected either. Measured live, visible controls with no label:

  | Page                | Without a label | Total |
  | ------------------- | --------------- | ----- |
  | People grid         | 27              | 27    |
  | New person          | 17              | 22    |
  | New donation page   | 15              | 19    |
  | New campaign        | 12              | 12    |
  | New event page      | 8               | 22    |
  | New volunteer shift | 8               | 23    |
  | New company         | 7               | 7     |
  | New team            | 4               | 17    |
  | New task            | 0               | 6     |

- **Evidence:** Both. The table counts a placeholder as "no label", because a placeholder disappears once text is entered.
- **Why it matters:** Screen reader users cannot tell fields apart or know which row they are selecting. Clicking a label does not focus its field, which affects everyone. WCAG 1.3.1, 3.3.1, 3.3.2, 4.1.2.
- **Confidence:** High.
- **Recommendation:** In the three shared components, generate an id, connect the label, and set `aria-invalid` and `aria-describedby` to the error. In the grid, name the checkboxes "Select all rows on this page" and "Select {record name}", and name inline editors after their column. Then correct the hand-written fields page by page.
- **Effort:** S for the shared components and grid. M for the hand-written fields.
- **Accept when:** The table above reads 0 in the first column for every page.

---

## 5. P1 findings

### Money and records

#### UX-06: "Record a donation" on a person opens a card payment

- **Where:** Person page, Donations tab.
- **Files:** `E/persons/ui/person-view.html:461,476,481`, `E/persons/ui/person-view.ts:692`. The correct dialog is used only in `E/donations/ui/donations-grid.html:123`.
- **Current behaviour:** The hint reads "Record a gift you took offline". The button opens "Collect donation", which has only an amount field and then sends the staff member to the card payment page. There is no method, date or cheque option.
- **Evidence:** Both. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/record-donation-opens-card-payment.jpg)
- **Why it matters:** Staff holding a cheque are led to a card payment. They must find Donations and search for the same donor again. This is P1 and not P0 because that other route works.
- **Confidence:** High.
- **Recommendation:** Open `pc-record-donation-dialog` from the person page with the donor already chosen. Show it for every person, not only those without gifts. Rename the existing action "Take a card payment" and shorten its text to "We check residency and giving limits, then open the card payment page."
- **Effort:** M. **Risk:** The dialog replaces the whole address, so prefill must follow that rule.
- **Accept when:** From a person with no gifts, a cheque can be recorded without leaving the page or choosing the donor.

#### UX-07: Recording gifts does not support new donors or several gifts in a row

- **Where:** Donations, Record donation.
- **Files:** `E/donations/ui/record-donation-dialog.html:27,144`, `E/donations/ui/record-donation-dialog.ts:309,341`
- **Current behaviour:** Searching for an unknown donor shows an empty result with no text and no "new person" action. The dialog closes after every gift. Address fields have placeholders only.
- **Evidence:** Source.
- **Why it matters:** First-time donors and stacks of cheques are normal work for a treasurer.
- **Confidence:** High.
- **Recommendation:** Show "No match. Add {typed name} as a new person". Add "Record and add another". Label the address fields.
- **Effort:** M.
- **Accept when:** Two gifts, one from a new donor, can be recorded without reopening the dialog.

#### UX-19: Ticket prices are typed in cents

- **Where:** Edit event page, Ticket types.
- **Files:** `E/events/ui/event-form.html:209-213`, `:184`, `E/events/ui/event-form.ts:116`
- **Current behaviour:** To charge $25 the user must type 2500. Typing 25 creates a $0.25 ticket. A ticket type cannot be edited, only deleted and added again. A half-typed row is not covered by the unsaved-changes prompt.
- **Evidence:** Source.
- **Why it matters:** It invites a pricing mistake that attendees see on the public page.
- **Confidence:** High.
- **Recommendation:** Use a currency field like the one in the donation dialog and convert to cents on save. Add row editing. Include the row in the unsaved-changes check.
- **Effort:** S for the price field, M with row editing.
- **Accept when:** Typing 25 shows 25.00 in the workspace currency.

#### UX-20: A new person cannot be given a new address

- **Where:** New person and Edit person, Address.
- **Files:** `E/persons/ui/person-form.html:130,329`
- **Current behaviour:** "Assign household" searches existing households only. When nothing matches it says "No households found" with no action.
- **Evidence:** Source for the drawer. The form itself was seen live.
- **Why it matters:** Adding a new supporter with a new address is a core task. The user must leave the form, create a household and return.
- **Confidence:** High.
- **Recommendation:** Add "New household at this address" to the drawer, using `pc-address-autocomplete`. The household create call already reuses an existing address.
- **Effort:** M.
- **Accept when:** A person with an address not yet in the system can be created without leaving the form.

#### UX-25: Donations cannot be exported, although the app tells users to export them there

- **Where:** Donations; Import and export page.
- **Files:** `E/donations/ui/donations-grid.html:115`, `E/imports/ui/imports-page.html:199,299`
- **Current behaviour:** The Donations grid has Export turned off. The Exports tab says "Filter the People grid or Donations and use Export in the toolbar."
- **Evidence:** Source.
- **Why it matters:** Treasurers need the gift list for bookkeeping and election filings.
- **Confidence:** High that the control is missing. Whether filings need specific columns requires a conversation with a treasurer.
- **Recommendation:** Add donations to the export job with the current filters. Until then, correct both sentences.
- **Effort:** M, or S for the text only. **Decided:** owners, admins and editors may export donations. Viewers may not, because they are read-only.
- **Accept when:** A filtered gift list exports the same rows.

### Lists and tasks

#### UX-08: A search with no match says "No people yet", and the search text follows the user to other pages

- **Where:** Every data grid.
- **Files:** `G/datagrid.ts:249-255,266,275`, `G/datagrid.html:641,660`, `A/services/api/search-service.ts:48`, `G/datagrid.ts:214`
- **Current behaviour:** Searching "zzzz" on People shows "No people yet" and a New person button. Opening Donations next shows "No gifts yet", because the text still applies there.
- **Evidence:** Both. [People](UI_UX_AUDIT_SCREENSHOTS/search-no-match-says-no-people.jpg), [Donations](UI_UX_AUDIT_SCREENSHOTS/search-text-carried-to-donations.jpg)
- **Why it matters:** Users may think records are missing, or create a duplicate.
- **Confidence:** High.
- **Recommendation:** Use the existing `anyFilterActive()` for the empty message: "No people match 'zzzz'" with "Clear search and filters". Clear the search when moving to a different list. Keep it when returning from a record.
- **Effort:** S. **Decided:** People, Households and Companies do not share a search text.
- **Accept when:** Both cases above show the correct message, and Donations opens unfiltered.

#### UX-09: Returning from a record loses the scroll position

- **Where:** All cached list pages (17 routes).
- **Files:** `A/routing/route-reuse-strategy.ts:60-75`, `G/datagrid.html:117-124`
- **Current behaviour:** The list keeps its page and filters, but the scroll position returned to 0 from 400.
- **Evidence:** Both.
- **Why it matters:** Staff who work down a list find their place again after every record. The project's design standard requires scroll to be restored.
- **Confidence:** High.
- **Recommendation:** Save the scroll offsets of marked containers when the page is detached and restore them when it is attached. Restore before the background refresh replaces rows.
- **Effort:** S to M.
- **Accept when:** Scroll down and right on People, open a record, press Back: the same rows and columns are visible.

#### UX-13: The task list is ordered by creation and cannot be searched, filtered or edited in bulk

- **Where:** Tasks list and board.
- **Files:** `E/tasks/ui/tasks-list.ts:94-101,111`, `B/modules/tasks/repositories/tasks.repo.ts:129,238-244`, `E/tasks/ui/tasks-list.html`, `libs/common/src/lib/help/articles/grids.ts:14`
- **Current behaviour:** Inside "Overdue" and "Coming up", tasks are in the order they were created. In the demo data, "Coming up" read Saturday, Friday, Monday, Tuesday, Dec 31, Jan 3, Sunday. With 314 tasks the page is one list about 15,700 px tall with no search. There is no assignee or priority filter and no multi-select. At 390 px the due date is hidden. The help article describes a toolbar the page does not have.
- **Evidence:** Both. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/tasks-large-dataset.jpg)
- **Why it matters:** This is a daily screen, and the most urgent task is not first.
- **Confidence:** High.
- **Recommendation:** Sort by due date, then priority, with undated tasks last. The server must do this too: the page loads at most 1,000 tasks, open ones first and then newest first, so in a larger workspace the oldest overdue tasks are never loaded. Then add a search box plus assignee and priority filters shared by list and board. Then add bulk assign, complete and reschedule. Show the due date on phones. Correct the help article.
- **Effort:** S to M for the order, M for the rest.
- **Accept when:** The earliest due task is first in each group, and a task can be found by typing part of its name.

#### UX-14: A follow-up task cannot be linked to a person

- **Where:** Person page, New task, inbox "Create task".
- **Files:** `libs/common/src/lib/schemas/tasks.schema.ts:66` (`person_id` is accepted), `B/modules/tasks/controller.ts:117,130,240`, `E/tasks/ui/task-add.ts:90`, `E/emails/ui/email-create-task-dialog/email-create-task-dialog.ts:93`
- **Current behaviour:** The data model and backend accept a person. No screen sets or shows one. The person page has no "Add task" and shows no open tasks. The inbox dialog knows the person but does not pass them on. The backend checks that the assignee belongs to the workspace but does not check the person, and the database key does not check it either.
- **Evidence:** Both. No tasks appear on the person page.
- **Why it matters:** Logging a call, setting a follow-up and tagging currently takes about 12 to 14 clicks across three pages, and the follow-up does not say who it concerns except in typed text.
- **Confidence:** High.
- **Recommendation:** First, make create and update refuse a person from another workspace, as they already do for the assignee. Then add "Add task" beside "Log an interaction" on the person page, with the person fixed and the current user as owner. Pass the person from the inbox. Show the person on tasks and open tasks on the person.
- **Effort:** M.
- **Accept when:** A task due tomorrow can be created from a person in three clicks and appears on both the person and the task. A person from another workspace is refused.

### Inbox

#### UX-10: The inbox message list is 192 px wide and the folder rail moves the page on hover

- **Where:** Inbox at 768 px and wider.
- **Files:** `E/emails/ui/email-list/email-list.html:1` (`md:w-48`), `E/emails/ui/email-folder-list/email-folder-list.ts:12-14,53`, `E/emails/ui/email-client/email-client.ts:95-112`
- **Current behaviour:** Subjects are cut to about three words while the reading pane is mostly empty. The folder rail starts as icons only, and two of the icons are the same. Hovering widens it from 48 to 192 px and pushes the list sideways. The expand button also moves away from the pointer.
- **Evidence:** Both. [Default](UI_UX_AUDIT_SCREENSHOTS/inbox-default.jpg), [open email](UI_UX_AUDIT_SCREENSHOTS/inbox-open-email.jpg), [rail expanded](UI_UX_AUDIT_SCREENSHOTS/inbox-rail-expanded.jpg), [1024 px](UI_UX_AUDIT_SCREENSHOTS/people-and-inbox-1024px.jpg)
- **Why it matters:** Users cannot scan subjects, which is the main action in an inbox.
- **Confidence:** High.
- **Recommendation:** Widen the list to about 256 px at `md`, 320 px at `lg` and 384 px at `xl`, keeping the reading pane's 340 px minimum. Make the hover state float above the list so nothing moves. Start the folder rail expanded at `xl`. The person panel is 236 px wide and open by default, and it does not fit beside these widths below about 1,330 px. Start it as its existing 48 px strip below 1440 px. Use a different icon for each folder.
- **Effort:** S to M. **Risk:** The columns must add up. With the person panel as a strip they need 732 px at 768, 932 px at 1024 and 1,140 px at 1280. With it open they need 1,328 px at 1440.
- **Accept when:** At 1440 px a 45-character subject is readable in full, and hovering the rail does not move the list.

#### UX-11: Finishing an email jumps to the top, and there is no undo, search or multi-select

- **Where:** Inbox.
- **Files:** `E/emails/ui/email-list/email-list.ts:174` (`selectEmail(emails[0]!)`), `E/emails/services/store/email-actions.store.ts:148-162`, `libs/uxcommon/src/components/alerts/alert-service.ts:8-26`
- **Current behaviour:** Pressing `e` on the sixth email selected the first one. There was no confirmation message and no undo. Deleting moves an email to Trash without any message. Emails cannot be selected in groups, and the inbox has no search.
- **Evidence:** Both for the jump. Source for delete.
- **Why it matters:** Staff who leave some emails open are returned to the top after each one. In a shared inbox, a mistaken key press looks like lost mail.
- **Confidence:** High.
- **Recommendation:** Select the email now in the removed one's position. Add an optional action button to the shared message component, and use it for "Marked done. Undo" and "Moved to Trash. Undo". Then add row checkboxes with Assign, Done and Delete, and "Send and mark done" on replies. Inbox search needs its own design.
- **Effort:** S for the selection, S to M for undo, M for multi-select.
- **Accept when:** `e` on the sixth of ten emails selects the former seventh, and Undo restores the sixth.

#### UX-12: Email compose has no visible labels and no recipient suggestions

- **Where:** Inbox compose and reply.
- **Files:** `E/emails/ui/email-compose/email-compose.html:100,106,112,118`
- **Current behaviour:** To, Cc and Bcc sit side by side with placeholders only. Once filled, nothing says which is which. Addresses must be typed in full.
- **Evidence:** Source.
- **Why it matters:** Putting addresses in the wrong box can reveal recipients who should be hidden.
- **Confidence:** High.
- **Recommendation:** Stack the fields with fixed left labels. Show Cc and Bcc on request. Then add suggestions from People using the person search in the donation dialog.
- **Effort:** S for labels, M for suggestions.
- **Accept when:** Every filled field still shows its name.

### Forms and unsaved work

#### UX-16: The Save button follows two opposite rules, and refused saves often do not show the problem

- **Where:** Company, household, campaign, donation page, list, user, profile and settings forms, compared with person, task, team, event, shift and automation forms.
- **Files:** `U/form-actions/form-actions.ts:76-86`, `E/households/ui/household-form.ts:231`, `E/companies/ui/company-form.ts:137`, `E/campaigns/ui/campaign-form.html:21,329`, `A/services/focus-first-invalid-field.ts:6`, `E/campaigns/ui/campaign-form.ts:426`. Own buttons, not the shared component: `E/users/ui/user-view.html:104`, `E/profile/profile-page.html:187`, `E/settings/settings-page.html:42`
- **Current behaviour:** On about eight forms Save is greyed out with no reason. Cloning a company fills in the form, but "Create company" stays disabled until something is edited. On New campaign, Save is grey because of an empty name field far down the page. Elsewhere Save is always enabled. The helper that moves focus to the first error is used by three forms and ignores dropdowns and text areas.
- **Evidence:** Both for the clone. Source for the rest.
- **Why it matters:** Users cannot tell what is missing. The design standard says Save stays enabled and guides the user.
- **Confidence:** High.
- **Recommendation:** Make "enabled unless saving" the default in `pc-form-actions`. The user, profile and settings pages have their own Save buttons and must be changed separately. Every `save()` marks fields as touched and calls one improved focus helper that covers inputs, dropdowns and text areas and scrolls to them. Move the campaign name to the top.
- **Effort:** M. **Risk:** Check each `save()` for a validity check first. Household has none, and the server also accepts a household with no address. **Decided:** a household needs an address. Only the placeholder household of each workspace has none.
- **Accept when:** Pressing Save on an empty create form that has a required field shows and focuses the first missing field. A household without an address is refused by the form and by the server. A clone can be saved without editing.

#### UX-17: Choosing a suggested office title is not counted as a change

- **Where:** Edit campaign, "Common here" title suggestions.
- **Files:** `E/campaigns/ui/campaign-form.ts:418-419`
- **Current behaviour:** The field shows the new title, but Save stays disabled and leaving the page discards it without a prompt.
- **Evidence:** Source.
- **Why it matters:** The screen shows a value that will not be saved.
- **Confidence:** High.
- **Recommendation:** Mark the field dirty in `useOfficeTitle`.
- **Effort:** S.
- **Accept when:** Choosing a suggestion enables Save and leaving prompts.

#### UX-18: Typed work is discarded without a prompt in several places

- **Where and files:**
  - Import wizard: clicking a matched person opens them in the same tab and discards the file, column mapping and choices. `E/imports/ui/import-wizard.html:291`, `A/dashboard.routes.ts:574`
  - Volunteer app settings (door scripts): clicking outside closes it. `E/canvassing/ui/companion-settings-dialog.ts:126`
  - Add connection drawer, up to 1,000 characters: `U/side-drawer/side-drawer.ts:11`, `E/persons/ui/add-connection-drawer.ts:318`
  - Log an interaction note: `E/activity/ui/log-interaction/log-interaction.html:39`
  - Task description and comment: route `tasks/:id` has no leave check.
- **Evidence:** Source.
- **Why it matters:** One click loses typed work. The import case is the worst, because that step invites the user to check matches.
- **Confidence:** High for the code paths.
- **Recommendation:** Open import matches in a new tab and add the leave check to the wizard and the task page. Give `pc-modal-shell` and `pc-side-drawer` one `hasUnsavedWork` input that asks before closing.
- **Effort:** S for import, M for the rest.
- **Accept when:** In each place, typing and then clicking away shows a prompt.

#### UX-21: Six dialogs and drawers do not manage focus or close with Escape

- **Where:** Personal settings; canvassing survey settings, assign volunteers and join code; turf code; the side drawer.
- **Files:** `E/settings/personal-settings-dialog/personal-settings-dialog.html:2`, `E/canvassing/ui/companion-settings-dialog.ts:23`, `E/canvassing/ui/assign-turf-dialog.ts:53`, `E/canvassing/ui/canvassing-page.html:563`, `E/canvassing/ui/turf-detail-page.html:393`, `U/side-drawer/side-drawer.ts:9`. Missing names: `U/modal-shell/modal-shell.ts:19`, `U/confirm-dialog-host.html:1`
- **Current behaviour:** In personal settings and survey settings, focus stayed behind the dialog and Escape did nothing. The standard dialogs handle focus correctly but are not announced by name.
- **Evidence:** Live for those two, source for the others. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/settings-popup.jpg)
- **Why it matters:** Keyboard users operate controls hidden behind the dialog. WCAG 2.4.3, 4.1.2.
- **Confidence:** High.
- **Recommendation:** Move the four canvassing dialogs and personal settings to `pc-modal-shell`. Build `pc-side-drawer` on the browser's native modal dialog. Add `aria-labelledby` to the two shared dialogs. The command palette needs the same focus handling and must announce the highlighted result.
- **Effort:** M. **Risk:** Menus inside the drawer and the code panel need checking.
- **Accept when:** In each, focus moves inside, Tab stays inside, Escape closes, focus returns to the opener, and the title is announced.

### Roles, events and public pages

#### UX-15: Viewers are offered most controls they are not allowed to use

- **Where:** Most lists, records and forms, signed in as a Viewer.
- **Files:** `apps/backend/src/trpc.ts:354`, `E/persons/ui/persons-grid.html:17-19`, `A/layout/dashboards/dashboard.html:43-50`
- **Current behaviour:** A banner says "You are in read-only viewer mode". New person, Create, Save and even "Remove demo data" are still shown. A few places already check the role, such as the profile page and the household do-not-contact control. After filling in the form, the Viewer sees "Viewers are not allowed to make changes."
- **Evidence:** Both. [Form](UI_UX_AUDIT_SCREENSHOTS/viewer-sees-create-form.jpg), [refusal](UI_UX_AUDIT_SCREENSHOTS/viewer-refused-on-save.jpg)
- **Why it matters:** Every Viewer wastes effort before being refused. The server does enforce the rule, so this is not a security problem.
- **Confidence:** High.
- **Recommendation:** Add one `canWrite` value to the sign-in service. The data grid, record header, form buttons and page headers read it and hide create, edit, delete, import and merge. It replaces the separate role checks that exist today. Send Viewers from `/add` and `/edit` addresses to the list or record, with a message.
- **Effort:** M. **Risk:** Personal settings that Viewers may change must stay available.
- **Accept when:** A Viewer sees no control whose only result is that refusal.

#### UX-24: The "export ready" link opens the Imports tab, and the Exports tab never updates

- **Where:** Notification bell, export email, Import and export page.
- **Files:** `B/jobs/handlers/export.handlers.ts:624,642`, `B/lib/base.controller.ts:363,374`, `A/dashboard.routes.ts:589-591`, `E/imports/ui/imports-page.ts:65,247,483`, `E/imports/ui/imports-page.html:238-242`
- **Current behaviour:** `/exports` opened "No imports yet". On the Exports tab, "Processing" stays until the page is reloaded.
- **Evidence:** Live for the address, source for the update. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/exports-address-opens-imports.jpg)
- **Why it matters:** The user follows "ready" and does not find the file. This happens on every background export.
- **Confidence:** High.
- **Recommendation:** Read and write `?tab=exports`, redirect `/exports` to it, and extend the existing import polling to exports.
- **Effort:** S.
- **Accept when:** The link opens Exports with the file listed, and a running export becomes downloadable without a reload.

#### UX-27: Event check-in has no search, no walk-in option and no Publish button

- **Where:** Event page.
- **Files:** `E/events/ui/event-view.html:101,153,283`
- **Current behaviour:** Checking someone in means scrolling the table. A walk-in who is not in the CRM cannot be added there. A warning says to publish the page but offers no button.
- **Evidence:** Source.
- **Why it matters:** It is slowest when a queue is waiting.
- **Confidence:** High for what is missing. How staff run event doors needs observation.
- **Recommendation:** Add a filter above the attendee table with a labelled "Check in" button per row, "Add new person" in the registration search, and "Publish" in the warning.
- **Effort:** M.
- **Accept when:** A registrant can be checked in by typing three letters and pressing one button, and a walk-in registered without leaving the page.

#### UX-28: Shift attendance can be recorded only inside the edit form

- **Where:** Volunteer shift page.
- **Files:** `E/shifts/ui/shift-view.html:9,130`, `E/shifts/ui/shift-form.html:138`
- **Current behaviour:** The Roster tab is read-only and does not say where to change it. In the edit form, each person needs a status, hours and a separate save.
- **Evidence:** Source.
- **Why it matters:** This follows every shift.
- **Confidence:** High.
- **Recommendation:** Move the roster controls to the shift page. Add "Mark all attended", with hours prefilled from the shift length.
- **Effort:** M.
- **Accept when:** Attendance for ten volunteers can be recorded without opening the edit form.

#### UX-31: Starter public forms show instructions written for staff

- **Where:** Published starter forms.
- **Files:** `B/modules/auth/onboarding-seed.ts:281,307,323,334,447` and the neighbouring starter definitions; shown by `E/forms/ui/public-form.ts:44-45`
- **Current behaviour:** After publishing the starter "Volunteer sign-up" form, the public page says "Volunteer sign-up form for your website. Customize the fields, then publish to get a public link." The yard sign form mentions "the Deliveries page", which has been merged into Canvassing. The prayer request form says requests "arrive as tasks the care team can pick up".
- **Evidence:** Both. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/public-form-staff-text.jpg)
- **Why it matters:** Supporters see internal instructions. Every new workspace receives starter forms. The editor does label the field "Public description", but nothing warns about the text.
- **Confidence:** High.
- **Recommendation:** Rewrite the seeded descriptions for the public, for example "Tell us how you'd like to help and we'll be in touch." Move staff guidance to the form template cards.
- **Effort:** S. **Dependencies:** Existing workspaces keep their old text. The project has no real data yet, so no correction of old rows is needed.
- **Accept when:** No starter description mentions publishing, customizing, tasks or pplCRM pages.

### Readability

#### UX-22: Secondary text is too faint in the light theme

- **Where:** Whole CRM and volunteer app.
- **Files:** `libs/uxcommon/src/styles/themes.css`, about 1,050 uses of `text-base-content/60` or lower, for example `E/donations/ui/donations-grid.html:47`
- **Current behaviour:** Contrast on white, where 4.5:1 is the minimum for small text:

  | Opacity | Light theme | Dark theme (page background) |
  | ------- | ----------- | ---------------------------- |
  | 40%     | 2.35        | 3.40                         |
  | 50%     | 3.05        | 4.65                         |
  | 60%     | 4.06        | passes                       |
  | 70%     | passes      | passes                       |

  Placeholder text is 2.54:1 and field borders are 1.48:1 in the light theme (3:1 needed for borders).

- **Evidence:** Both. Ratios are calculated from the theme colors. The 40% and 50% values were also measured in the running volunteer app.
- **Why it matters:** Counts, hints and explanations are hard to read for many people and outdoors. WCAG 1.4.3, 1.4.11.
- **Confidence:** High for the ratios. Some of the 1,050 uses are decorative.
- **Recommendation:** Define two named secondary text colors per theme, both at least 4.5:1. First, correct the 40, 45, 50, 55 and 60% text classes in the shared theme file, as is already done for success and warning text. Icons use the same classes. Exclude them with `:not(pc-icon)`; icons that inherit the color from a parent will also become darker, which is acceptable. Then replace them gradually. Raise the placeholder and field border colors.
- **Effort:** S for the first step, M for the rest. **Risk:** Less visual difference between primary and secondary text. Use weight and size for that difference.
- **Accept when:** A script run in the browser, as in this audit, finds no text below 4.5:1 on the dashboard, a person, Donations and a newsletter report.

#### UX-23: Status text in the volunteer app is nearly unreadable outdoors

- **Where:** Volunteer app, light theme.
- **Files:** `C/canvass/canvass-household.ts:78,94,412`, `apps/frontend/src/styles.css:808-811`
- **Current behaviour:** The CRM replaces the pale green, amber and blue with readable shades for text. That rule exists only in the CRM stylesheet, so the volunteer app shows them at 1.86, 1.95 and 2.14:1.
- **Evidence:** Source and calculation.
- **Why it matters:** Volunteers read this in daylight on a phone.
- **Confidence:** High.
- **Recommendation:** Move that block of rules to the shared theme file.
- **Effort:** S. **Risk:** It must load after the utility classes.
- **Accept when:** "Sign delivered" uses the readable shade in the volunteer app.

---

## 6. P2 findings

### Navigation and finding things

#### UX-29: Dates ignore the workspace date setting on most screens

- **Files:** `E/settings/settings.config.ts:126`, `E/teams/ui/team-view.html:52`, `E/donations/ui/donations-grid.ts:251`, `E/activity/ui/activity-feed.html:223`, `E/lists/ui/lists-grid.ts:23`, `G/datagrid.ts:1701`
- **Current behaviour:** One person page showed "11/24/2026" and "Dec 20, 2026". There are 82 uses of the plain date formatter and about 18 of the workspace one. Several screens also use the viewer's time zone instead of the workspace's.
- **Evidence:** Both.
- **Why it matters:** The setting appears not to work. A gift near midnight can show different days on two screens.
- **Confidence:** High.
- **Recommendation:** Add named date styles to `DateFormatService`, replace the plain formatter, and add a check that rejects new uses. Date-only values must keep their current handling.
- **Effort:** M.
- **Accept when:** With dd/MM/yyyy selected, person, donation, team and activity pages all use that order.

#### UX-30: Tabs and filters are not in the page address

- **Files:** `E/canvassing/ui/canvassing-page.ts:201,325,616-622`, `E/persons/ui/person-view.ts:328`, `E/tasks/ui/tasks-list.ts:74`, `G/services/grid-store.service.ts:166-176`, `E/persons/ui/persons-grid.ts:351`
- **Current behaviour:** Twelve pages keep the current tab in memory only. Canvassing reads `?tab=` when it opens but never updates it. Opening a turf from the Canvassing report and going back returns to the first tab. After a reload, column filters return but tag, issue, list and advanced filters do not. People reads `?tag=` and `?issue=` from a link, but filters chosen on the page are not written to the address, so a filtered view cannot be copied to a colleague.
- **Evidence:** Source.
- **Why it matters:** "Back" goes to the wrong place, and a partly restored filter shows a different group of people from the one the user left.
- **Confidence:** High.
- **Recommendation:** Add one shared helper that keeps a tab in `?tab=`, starting with Canvassing. Then store all filter kinds by one rule in the address, and offer "Save as smart list" beside the filter chips.
- **Effort:** M for tabs, M for filters. **Risk:** Cached pages must react to address changes.
- **Accept when:** Back and reload restore the tab. A copied address shows the same rows.

#### UX-26: There is no direct step from a list to sending a newsletter

- **Where:** List page, import summary, newsletter wizard.
- **Files:** `E/lists/ui/list-view.html:45`, `E/newsletters/ui/parts/newsletter-add-audience-step.html:93`, `E/imports/ui/import-wizard.ts:834-836`, `E/imports/ui/import-wizard.html:538`
- **Current behaviour:** The user remembers the list name, opens Newsletters and picks it again on the audience step. The import summary has "View imported people", but it opens the whole People list and not the imported people, list or tag.
- **Evidence:** Source.
- **Why it matters:** "Choose people, then write to them" is a main reason to use the product.
- **Confidence:** High.
- **Recommendation:** Add "Send newsletter" on the list page, opening `/newsletters/add?list={id}` with the list included. On the import summary, make "View imported people" open the new list, or People filtered by the new tag (`?tag=` already works), when the import made one.
- **Effort:** S to M.
- **Accept when:** One click on a list opens the newsletter wizard with that list selected. After an import with a tag, "View imported people" shows only those people.

#### UX-33: Some links move users to the dashboard without explanation

- **Files:** `A/auth/role-guard.ts:21`, `E/emails/ui/email-client/email-client.html:16`, `A/services/keyboard-shortcuts.service.ts:57`, `A/services/command-palette.service.ts`, `E/settings/personal-settings-redirect.ts:22`
- **Current behaviour:** A Viewer opening `/workspace/billing` landed on the dashboard with no message. Editors get the same from the inbox upgrade button and some shortcuts. "Open settings" in the command palette also leaves the current page for the dashboard.
- **Evidence:** Live for the redirect, source for the rest. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/viewer-redirected-to-dashboard.jpg)
- **Confidence:** High.
- **Recommendation:** Show "Only workspace admins can open that page." Hide admin shortcuts from other roles. On the inbox screen show "Ask a workspace admin to upgrade" to non-admins. Open personal settings in place.
- **Effort:** S.
- **Accept when:** No click or shortcut moves an Editor or Viewer to the dashboard without a message.

#### UX-38: The command palette finds only people, households and help

- **Files:** `A/layout/command-palette/command-palette.ts:132,139,208-209`, `A/services/command-palette.service.ts:135`
- **Current behaviour:** Company, task, list and event names return nothing. "New person" and "Record donation" are not offered. Two people with the same name and no email look identical.
- **Evidence:** Source. Person search was seen working well.
- **Confidence:** High.
- **Recommendation:** Add companies, tasks and lists, three results each. Add the main "New" commands, filtered by role. Show address or phone under each person. Put exact matches first.
- **Effort:** M.
- **Accept when:** Typing a company name opens it, and "new person" opens the form.

#### UX-52: The dashboard and Tasks do not lead to the user's own work

- **Files:** `E/summary/summary.html:11,124`, `E/tasks/ui/tasks-list.ts:74,329`
- **Current behaviour:** "3 conversations need an owner" opens the default folder, not Unassigned. Tasks opens on All. The dashboard has no "assigned to me" list, and its opening sentence repeats the cards below it. "Email response is under pressure" and "SLA" are not explained. One card read "first response due in 0m" for an email 9 days old.
- **Evidence:** Both.
- **Confidence:** High for the links. Which content belongs on the dashboard needs user research.
- **Recommendation:** Link to the exact folder and tab. Add a short "Your tasks" card. Replace "SLA" with "response target", and show "overdue" instead of "due in 0m".
- **Effort:** S to M. **Dependencies:** UX-30 for the tab address.
- **Accept when:** The link shows exactly those conversations.

#### UX-65: Browser tab titles never name the record

- **Files:** `A/services/tab-title.service.ts:117-123`, `A/app.routes.ts:11-26`
- **Current behaviour:** Every open person is titled "People — pplCRM". The sign-in page is titled "Signin — pplCRM".
- **Evidence:** Both for records, source for sign-in.
- **Confidence:** High.
- **Recommendation:** Use the last breadcrumb in the title. Set titles on the sign-in pages.
- **Effort:** S.
- **Accept when:** Two people in two tabs have different titles.

### Grids and tables

#### UX-34: People columns hide tags and use internal wording

- **Files:** `E/persons/ui/persons-grid.ts:154,162,213,312`
- **Current behaviour:** Headings read "Support (context)" and "Zip/Province". Tags are hidden by default and Notes are shown. At 1440 px Notes does not fit. The toolbar icons have no visible labels.
- **Evidence:** Both. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/people-50000-rows.jpg)
- **Confidence:** High for the wording. The best default columns should be confirmed with users.
- **Recommendation:** Use "Support level", "Voting status" and "Postal code". Show Tags and hide Notes.
- **Effort:** S.
- **Accept when:** Name, contact, support and tags are visible at 1440 px without scrolling.

#### UX-35: On phones the grid loses the name column and cuts off the pager

- **Files:** `G/datagrid.ts:1125,1434`, `G/datagrid.html:693`
- **Current behaviour:** Scrolling sideways hides the name. At 390 px the pager runs off the right edge, tabs wrap to two rows, and about half the screen is used before the first row.
- **Evidence:** Both. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/people-390px.jpg)
- **Confidence:** High.
- **Recommendation:** Pin the name column. The positioning code already exists. Let the pager wrap, and hide page size and first/last below 640 px. Put filters behind one button on phones.
- **Effort:** S to M.
- **Accept when:** At 390 px the name stays visible while scrolling and "next page" can be reached.

#### UX-36: One click opens a cell for editing, but help says double-click

- **Files:** `G/directives/editable-cell.directive.ts:67,90-112`, `libs/common/src/lib/help/articles/grids.ts:43`
- **Current behaviour:** Clicking an email to select or copy it opens an editor. Leaving the cell saves. Undo exists.
- **Evidence:** Both.
- **Why it matters:** It allows accidental changes to contact details.
- **Confidence:** High.
- **Recommendation:** Edit on double-click or Enter, as documented.
- **Effort:** S. **Risk:** Touch devices need another way in. Use the record page there.
- **Accept when:** One click selects and a double-click edits.
- **Owner decision, 25 December 2026:** One click stays. The help text and the product tour now say one click.

#### UX-37: The bulk tag box does not suggest existing tags, and bulk actions are limited

- **Files:** `G/ui/datagrid-bulk-bar.html:12,27`
- **Current behaviour:** The tag name is free text, so a typing mistake creates a second tag. Tags cannot be removed in bulk.
- **Evidence:** Both.
- **Confidence:** High.
- **Recommendation:** Suggest existing tags. Then add "Remove tag" and "Create task". "Add to list" is in UX-02.
- **Effort:** S for suggestions, M for the rest.
- **Accept when:** Typing "vol" offers "volunteer".

#### UX-39: Pledges, volunteers and newsletters have no search or sorting

- **Files:** `E/donations/ui/pledges-grid.html:47`, `E/volunteer-access/ui/volunteer-access-page.html:34`, `E/newsletters/ui/newsletters-page.html:89`
- **Current behaviour:** These tables are plain. Finding one pledge or volunteer means scrolling.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Add a filter box and sortable headings to the shared `pc-table`. Apply them to these three first.
- **Effort:** M.
- **Accept when:** Typing a donor's name on Pledges leaves one row.

### Feedback

#### UX-40: A failed load on a person says the record has nothing

- **Files:** `E/persons/ui/person-view.ts:572-584`, `E/persons/ui/person-view.html:258,376,470-474,554`, `E/persons/ui/person-connections.ts:100-101`
- **Current behaviour:** If donations fail to load, the tab says "No donations yet" and the Donor label disappears.
- **Evidence:** Source.
- **Why it matters:** It is rare, but the screen states something false. Staff could tell a donor they have never given.
- **Confidence:** High.
- **Recommendation:** Record which sections failed. Show "We couldn't load donations" with "Try again".
- **Effort:** S.
- **Accept when:** Blocking that request shows the failure message.

#### UX-41: One failure often produces two messages

- **Files:** `A/services/api/trpc-service.ts:76-125` (the report is made at line 119), `A/services/error.service.ts:68`, `E/settings/storage/storage-settings.ts:95`, `E/emails/ui/email-list/email-list.ts:453`, `G/controllers/fetch.controller.ts`, `G/controllers/editing.controller.ts:83`
- **Current behaviour:** The shared error handler shows the server's text, then the page adds its own. When both match, one failure shows "×2".
- **Evidence:** Source. About 70 places match the pattern. They were not all checked by hand.
- **Confidence:** High for the listed files, medium for the total.
- **Recommendation:** Correct it once in the shared handler: a page that reports the same error suppresses the general message. Remove the grid's extra message, because the table already offers "Try again".
- **Effort:** M. **Risk:** Do not leave any failure without a message.
- **Accept when:** Each listed failure shows exactly one message.

#### UX-42: Error messages disappear on a timer and cannot be copied

- **Files:** `U/alerts/alert-service.ts:6`, `U/alerts/alerts.html:35-47`
- **Current behaviour:** Errors last 10 seconds and other messages 3. Any click closes them, there is no close button, and text is cut at three lines. Unexpected errors include a support reference that cannot be selected.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Pause while hovered or focused. Keep errors until closed. Add a close button and "Copy reference". Do not cut errors.
- **Effort:** S. **Dependencies:** Do this with the action button in UX-11.
- **Accept when:** An error stays until closed and its reference can be copied.

#### UX-43: A sending newsletter does not update on screen

- **Files:** `E/newsletters/ui/newsletter-detail.ts:216,484-488`, `E/newsletters/ui/newsletters-page.ts:266-267`
- **Current behaviour:** The page shows "Sending" and the counts from when it loaded. There is no refresh button.
- **Evidence:** Source. Sending is blocked in demo mode, so it was not seen live.
- **Confidence:** High.
- **Recommendation:** Reload every 5 to 10 seconds while sending. Stop when finished or when the browser tab is hidden.
- **Effort:** S.
- **Accept when:** The count and final status change without a reload.

#### UX-44: Test send and password reset can be pressed twice

- **Files:** `E/newsletters/ui/parts/newsletter-add-content-step.html:26-30`, `E/users/ui/users-page.ts:311-314`, `E/newsletters/ui/newsletter-detail.html:18-19`
- **Current behaviour:** Test send and password reset (on the users list) show no progress and stay enabled, so a double-click sends twice. "Send now" and "Cancel schedule" ask for confirmation first, so a double-click is harmless, but they show no progress after it.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Disable the button and show progress while waiting, as "Resume sending" already does.
- **Effort:** S.
- **Accept when:** A double-click on test send or password reset sends one request. All four show progress.

### Workflows

#### UX-51: A door result cannot be undone in the volunteer app, and a finished street does not lead to the next

- **Files:** `C/canvass/canvass-store.ts:394,998`, `C/canvass/canvass-quick-actions.ts:35,50,84`, `C/canvass/canvass-list.ts:260,314,489`
- **Current behaviour:**
  - Sign delivery has an Undo button. Door results do not, although the code for it exists and also works after the result has been sent. After one tap on the row, the quick buttons disappear.
  - The button says "Not home" and the confirmation says "Nobody home".
  - The confirmation covers the Map button at the bottom.
  - When a street is finished, the text says "Pick the next street", but the only button is "Show every door here", for the same street.
- **Evidence:** Both. [Quick actions](UI_UX_AUDIT_SCREENSHOTS/companion-door-quick-actions.png), [finished street](UI_UX_AUDIT_SCREENSHOTS/companion-street-finished.png)
- **Why it matters:** Volunteers tap while walking, and a wrong answer goes to the CRM.
- **Confidence:** High.
- **Recommendation:** Add "Undo" to the confirmation. Show it above the bottom bar. Use "Nobody home" in both places. Add "Go to {next street} (N left)" as the main button.
- **Effort:** S to M. **Dependencies:** The message action from UX-11. Show Undo only when the existing `canUndo` value allows it: survey answers already sent cannot be undone.
- **Accept when:** A wrong quick result, such as "Nobody home", can be reversed in one tap, and a finished street offers the next one.

#### UX-53: Canvassers are assigned one turf at a time

- **Files:** `E/canvassing/ui/canvassing-page.html:188`, `E/canvassing/ui/assign-turf-dialog.ts:198`
- **Current behaviour:** Each turf takes about four clicks in a dialog. The search covers everyone, not volunteers first, and does not show who already has a turf.
- **Evidence:** Source.
- **Confidence:** High. How organizers divide turfs needs research before design.
- **Recommendation:** After cutting turfs, show an "Assign turfs" list with one volunteer picker per row and each person's current turf. Allow printing several walk sheets at once.
- **Effort:** M.
- **Accept when:** Ten turfs can be assigned on one screen.

#### UX-54: Public pages do not use phone keyboards or autofill

- **Files:** `E/forms/ui/public-form.ts:109`, `E/events/ui/public-event.ts:208`, `B/modules/web-forms/routes/web-forms-public.route.ts:1143`
- **Current behaviour:** Name, email, phone and address fields have no autofill hints. Phone fields use the text keyboard.
- **Evidence:** Both for the web form, source for the other two.
- **Confidence:** High.
- **Recommendation:** Add one shared mapping from field to input type and autofill value.
- **Effort:** S.
- **Accept when:** A phone offers saved contact details and a number pad for phone numbers.

#### UX-55: A new automation is saved but not running, and nothing says so clearly

- **Files:** `E/workflows/ui/workflow-form.ts:730`, `E/workflows/ui/workflow-form.html:24,500`
- **Current behaviour:** The only main button is Save. Turning it on is a toggle in the side panel. A new automation is described as "Paused".
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Offer "Save draft" and "Save and activate". Show "Draft, not running yet".
- **Effort:** S.
- **Accept when:** After saving, the page says whether it is running and can start it in one click.

#### UX-56: Changing one tag needs the full edit form

- **Files:** `E/persons/ui/person-view.html:134,155`; working example in `E/emails/ui/email-header/email-header.html`
- **Current behaviour:** Adding a tag or issue to a person opens the edit form. The inbox does it in place.
- **Evidence:** Both.
- **Confidence:** High.
- **Recommendation:** Make the tag control editable on the person page, using the inbox's calls.
- **Effort:** S.
- **Accept when:** A tag can be added without leaving the page.

#### UX-32: Pressing Continue on an empty sign-up step gives no message at the fields

- **Where:** Sign-up steps 1 and 3; set new password.
- **Files:** `A/auth/signup-page/signup-page.html:41,58,74,313`, `A/auth/signup-page/signup-page.ts:475-477,610-616,666`, `A/auth/new-password-page/new-password-page.html:21`
- **Current behaviour:** Pressing Continue on an empty step gives red borders and the message "Please enter all information before continuing." The fields do have messages, but they appear only after the user has typed in the field, because the page checks `dirty()` and Continue only marks fields as touched. The message was still visible on step 2. Fields have placeholders only. The password counter showed "18/8". A short password has no message of its own.
- **Evidence:** Both.
- **Why it matters:** This is the first interaction with the product.
- **Confidence:** High.
- **Recommendation:** Show the existing messages when a field is touched or changed (`touched() || dirty()`), focus the first problem, add visible labels, and replace the counter with "At least 8 characters". Remove the general message.
- **Effort:** S.
- **Accept when:** Continue on an empty step shows one message per field and focuses the first.

#### UX-66: Setup steps lose the user

- **Files:** `E/go-live/go-live-page.html:391`, `E/imports/ui/imports-page.ts:305`, `A/layout/setup-return-bar.ts:9,37`, `G/datagrid.html:668-673`, `A/auth/signup-page/signup-page.ts:151`
- **Current behaviour:** The import step opens the import history, not the wizard, and the "Back to setup" bar disappears on the next click. An empty People page offers only "New person", not import. Browser Back during sign-up leaves the page and loses the answers.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Link to `/imports/new?setup=1&type=people` and keep that value. Add "Import CSV" to the empty People page. Put sign-up steps in browser history.
- **Effort:** S.
- **Accept when:** The setup bar stays through a complete import, and Back in sign-up returns to the previous step.

### Words

#### UX-64: One thing has several names

- **Files:** `E/donations/ui/donations-grid.html:19`, `E/forms/ui/forms-page.ts:110-112`, `E/fundraising/ui/fundraising-form.html:8`, `E/shifts/ui/shifts-grid.ts:51`, `E/shifts/ui/shift-form.ts:100,264`, `E/shifts/ui/shift-view.ts:158`, `E/newsletters/ui/newsletters-page.html`
- **Current behaviour:** A donation page is also a "donation form" and a "fundraising form", and it can be found again only under Forms. "New volunteer shift" opens "New volunteer event" with the button "Create event", the same as a public event. The newsletter list calls newsletters "campaigns", which elsewhere means an election campaign.
- **Evidence:** Both. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/shift-form-called-volunteer-event.jpg)
- **Why it matters:** On a delete prompt the user cannot tell what will be deleted.
- **Confidence:** High.
- **Recommendation:** Use "donation page", "shift", "event page" and "newsletter" only. Add a link from Donations to the donation pages.
- **Effort:** S to M.
- **Accept when:** The seven files above no longer show "donation form" or "fundraising form" for a donation page, "event" for a shift, or "campaign" for a newsletter. Those words stay where they are correct.

#### UX-67: Specific texts to replace

Evidence: source; rows marked * were also seen live. Confidence: high. Effort: S for all rows together.

| File                                                             | Current                                                                                                       | Replacement                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `E/persons/ui/persons-grid.html:41-49`                           | "Addresses can only be edited in the Households Component. Would you like me to take you there?" Yes / Cancel | "An address belongs to a household and is shared by everyone in it." Open household / Cancel |
| `E/shifts/ui/shift-form.ts:264`, `E/shifts/ui/shift-view.ts:158` | "Are you sure you want to delete this event? This will also delete all signed up shifts."                     | "Delete this shift? Everyone's sign-ups for it are deleted too. You can't undo this."        |
| `E/events/ui/event-form.ts:372`, `E/shifts/ui/shift-form.ts:516` | "This URL slug is already in use. Please choose a different one."                                             | "That address is in use. Try adding the date."                                               |
| `E/settings/settings-page.ts:532`                                | "Background job queued to recompute address fingerprints."                                                    | "Checking addresses for duplicates. This can take a few minutes."                            |
| `E/settings/settings-page.ts:536`                                | "Failed to trigger address fingerprint recomputation."                                                        | "We couldn't start the address check. Try again."                                            |
| `E/duplicates/duplicates-households.html:4` *                    | "sharing the exact same address fingerprint"                                                                  | "Review and merge households recorded at the same address."                                  |
| `E/settings/settings.config.ts:76` *                             | "Tenant branding, contact details, and campaign defaults."                                                    | "Organization name, contact details and defaults."                                           |
| `E/settings/settings.config.ts:229`                              | "tenant-wide MFA enforcement"                                                                                 | "whether everyone must use two-step sign-in"                                                 |
| `E/lists/ui/list-view.ts:119`                                    | "Refresh job scheduled in background"                                                                         | "Refreshing this list. New members appear shortly."                                          |
| `E/workflows/ui/workflow-form.html:461`                          | "Workflow settings"                                                                                           | "Automation settings"                                                                        |
| `E/settings/billing/billing-settings.ts:827`                     | "Failed to cancel mock plan."                                                                                 | "We couldn't cancel the plan."                                                               |

About 40 further "Failed to..." and "Unable to..." messages should follow the "We couldn't..." form used elsewhere.

### Design system and accessibility

#### UX-45: In the dark theme, Cancel looks the same as a secondary save button

- **Files:** `libs/uxcommon/src/styles/themes.css:107,109`, `U/form-actions/form-actions.html:8`
- **Current behaviour:** "Cancel" and "Save & add more" have the same text and border color, `rgb(62, 166, 255)`.
- **Evidence:** Live. [Screenshot](UI_UX_AUDIT_SCREENSHOTS/dark-cancel-same-as-save-and-add.jpg)
- **Confidence:** High.
- **Recommendation:** Change the dark accent to a neutral grey-blue with at least 4.5:1 contrast, about `#9aa6bd`.
- **Effort:** S. **Risk:** Check other uses of the accent color.
- **Accept when:** In the dark theme the two buttons have different text and border colors, and Cancel has at least 4.5:1 contrast with the page.

#### UX-46: About twelve menus may not work in Safari

- **Files:** `U/detail-header/detail-header.ts:145`, `E/emails/ui/email-header/email-header.html:20`, and about ten others
- **Current behaviour:** These menus stay open only while they hold focus. The project's design standard forbids this pattern, because Safari does not focus a clicked button, and records that the resulting defect shipped twice.
- **Evidence:** Source. **Not reproduced: Safari was not available.**
- **Confidence:** Medium. If reproduced, this is P1, because the record menu contains Delete.
- **Recommendation:** Test the record "Actions" menu and the Reply menu in Safari on Mac and iPhone first. Then change the menus to `pc-row-actions` or the popover pattern.
- **Effort:** M.
- **Accept when:** Every menu opens, acts and closes in Safari.

#### UX-47: "Cancel" sometimes means "destroy"

- **Files:** `E/donations/ui/donation-view.html:254`, `E/workflows/ui/workflow-form.html:690`
- **Current behaviour:** On a receipt, "Cancel" voids a tax receipt. In an automation, "Cancel" removes a person from it. Everywhere else, Cancel is safe.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Use "Cancel receipt" and "Stop for this person", styled as destructive actions.
- **Effort:** S.
- **Accept when:** No destructive button is labelled only "Cancel".

#### UX-48: Whole sentences are set at 9 to 11 px

- **Files:** `E/summary/summary.html:219`, `E/newsletters/ui/newsletter-detail.html`, `E/fundraising/ui/fundraising-form.html`
- **Current behaviour:** There are 338 one-off text sizes in 97 files, and 122 of them are 10 px or smaller. They do not follow the browser's text size setting.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Add one named small size of 11 px in relative units. Use 12 px for sentences and nothing smaller than 11 px.
- **Effort:** M. Check dashboard tiles for cut-off text.
- **Accept when:** No text is smaller than 11 px and no one-off size below 17 px remains.

#### UX-50: Nothing prevents new departures from the shared styles

- **Files:** `apps/frontend/eslint.config.cjs`; examples in `E/settings/donations/parts/donations-periods-card.html:20`
- **Current behaviour:** Panels use three border colors, and 66 small headings are written by hand. No test or lint rule notices a new one.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Add one test that counts known patterns in templates and fails when a count goes up: one-off text sizes, the plain date formatter, hand-built dialogs, focus-based menus, retired button styles. No new dependency is needed. Correct old uses only when a page is being changed anyway.
- **Effort:** S.
- **Accept when:** Adding one new violation makes the test fail.

#### UX-57: The shared text field lacks common features, and there is no save shortcut

- **Files:** `U/input/input.ts:42-45`, `E/profile/profile-page.html:122`, `E/users/ui/user-view.html:55`, `U/form-actions/form-actions.ts`
- **Current behaviour:** `pc-input` cannot pass on autofill, required, keyboard type or initial focus. Seven autofill settings placed on it have no effect. Required fields are marked in at least four ways. Cmd/Ctrl+S opens the browser's save window, and Enter does not save the main record forms.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Add those settings to the three shared field components, with one required mark. Turn autofill off on forms about other people. Handle Cmd/Ctrl+S once in `pc-form-actions`.
- **Effort:** M. **Dependencies:** Do this with UX-04, in the same files.
- **Accept when:** The settings reach the real input, and Cmd/Ctrl+S saves every record form.

#### UX-58: The form editor shows errors while the user is typing

- **Files:** `E/forms/ui/forms-page.ts:295,748`
- **Current behaviour:** Pausing for 0.4 seconds partway through a redirect address raises an error message.
- **Evidence:** Source.
- **Confidence:** Medium.
- **Recommendation:** Check the value on leaving the field and show the message under it.
- **Effort:** S.
- **Accept when:** Slow typing raises no message.

#### UX-59: Tag chips use white text on light colors

- **Files:** `U/tags/tagitem.ts:73`
- **Current behaviour:** Green, yellow and orange chips have white text. Amber measures about 2:1.
- **Evidence:** Both.
- **Confidence:** High.
- **Recommendation:** Calculate both contrast ratios and use the higher.
- **Effort:** S.
- **Accept when:** Any chosen color gives at least 4.5:1.

#### UX-60: Four editors can be reordered only by dragging

- **Files:** `E/forms/ui/forms-page.html:556`, `E/tasks/ui/task-view.html:132`, `E/workflows/ui/workflow-form.html:291,327`, `E/events/ui/event-form.html:163`, `G/datagrid.html:147`
- **Current behaviour:** The drag handle can be focused but does nothing from the keyboard. WCAG 2.5.7 requires another way.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Add Move up and Move down, copied from the newsletter editor. Add Move left and Move right to the column menu.
- **Effort:** M.
- **Accept when:** Every reorder can be done with single clicks and with the keyboard.

#### UX-61: Some status is shown only by color or an unlabelled icon

- **Files:** `C/canvass/canvass-list.ts:237,240`, `C/canvass/canvass-building.ts:82,85`, `C/canvass/canvass-map.ts:175-180,235`, `A/layout/navbar/navbar.html`
- **Current behaviour:** On the volunteer map, supporter, undecided and not supporting differ only by green, amber and red. "Owed a yard sign" is an icon whose name appears only on mouse hover. The bell does not announce unread items.
- **Evidence:** Source.
- **Confidence:** High.
- **Recommendation:** Add a letter or shape to map pins. Give `pc-icon` an optional label. Include the unread count in the bell's name.
- **Effort:** S to M.
- **Accept when:** A greyscale image of the map still shows the difference.

#### UX-62: Page structure is not announced

- **Files:** `U/tabs/tabs.ts:33-35,63-69`, `A/layout/dashboards/dashboard.html:80`, `A/layout/sidebar/sidebar.html:55`, `G/datagrid.html:9-11`
- **Current behaviour:** Eleven of the 12 pages measured at 1440 px had no main region. The only navigation region found is the breadcrumb; the sidebar is not marked. People and the inbox had no main heading. Tabs that are links, such as People, Households and Companies, never report which one is selected.
- **Evidence:** Both.
- **Confidence:** High.
- **Recommendation:** Use `<main>` and a labelled `<nav>` in the page frame. Add a hidden heading to the grid pages. Use `aria-current="page"` on link tabs. Announce the new title after navigation.
- **Effort:** S. **Risk:** Five templates inside the page frame already contain a `<main>`: `E/settings/settings-page.html:128`, `E/newsletters/ui/newsletter-add.html:57`, `E/emails/ui/email-details/email-details.html:9`, `E/go-live/go-live-page.html:26` and `E/fundraising/ui/fundraising-form.html:25`. Change each to a `<div>` or `<section>`.
- **Accept when:** Every page has one main region, one navigation region for the sidebar and one main heading.

#### UX-63: Some controls appear only on hover or are too small

- **Files:** `G/datagrid.html:177`, `U/tags/tagitem.ts:25`
- **Current behaviour:** The column menu button is invisible until hovered, so touch users cannot see it. The remove button on a tag is about 16 by 12 px. WCAG 2.5.8 asks for 24 by 24 or enough spacing.
- **Evidence:** Source.
- **Confidence:** Medium. Sizes on a real touch device were not measured.
- **Recommendation:** Show the column button faintly at all times on touch devices. Enlarge the tag button's clickable area.
- **Effort:** S.
- **Accept when:** Both controls have a clickable area of at least 24 by 24 px, and the column button is visible without hover on a touch device.

---

## 7. P3 findings

| ID    | Problem                                                                                              | Files                                                                                                                                                                                                | Recommendation                                                                                               | Evidence | Confidence | Effort | Accept when                                 |
| ----- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------- | ---------- | ------ | ------------------------------------------- |
| UX-68 | The person page moves down when donation data arrives, so a user can press the wrong tab.            | `E/persons/ui/person-view.html:186`                                                                                                                                                                  | Reserve the space while loading, or place Giving below the tabs.                                             | Source   | Medium     | S      | Tabs do not move after first display.       |
| UX-69 | Three in-app links reload the whole application.                                                     | `A/layout/dashboards/dashboard.html:51`, `E/fundraising/ui/fundraising-form.html:49,62`                                                                                                              | Use `routerLink`. The donation page form then shows its own unsaved-changes prompt instead of the browser's. | Source   | High       | S      | No reload.                                  |
| UX-70 | Task priority colors are defined in five files, and receipt states look different from other states. | `E/tasks/ui/tasks-list.ts:272`, `E/tasks/ui/tasks-board.ts:238`, `E/tasks/ui/task-view.ts:661`, `E/teams/ui/team-form.ts:538`, `E/teams/ui/team-view.ts:205`, `E/donations/ui/donation-view.html:49` | One shared definition, and `pc-status-badge` for states.                                                     | Source   | High       | S to M | Each mapping is defined once.               |
| UX-71 | "No emails" gives no reason and no next step.                                                        | `E/emails/ui/email-list/email-list.html:126`                                                                                                                                                         | Use `pc-empty-state`, name the folder and offer one action.                                                  | Source   | High       | S      | The message names the folder and an action. |
| UX-72 | One person has different initials on different screens.                                              | `E/tasks/ui/tasks-board.ts:211`, `E/tasks/ui/tasks-list.ts:235`, `E/donations/ui/record-donation-dialog.ts:219`                                                                                      | Use `pc-user-avatar`.                                                                                        | Source   | High       | S      | Initials match everywhere.                  |
| UX-73 | Two component documents describe files that no longer exist.                                         | `docs/UX_COMMON.md`, `docs/COMPONENTS.md`                                                                                                                                                            | Delete them, point to the design skills, and update the links in `README.md:37,157,158`.                     | Source   | High       | S      | No broken file references.                  |

---

## 8. Design preferences, not defects

These are opinions. They should not be scheduled ahead of the findings above.

- **Body text of 12 px.** It is a deliberate standard and is not an accessibility failure. For people who use the product all day, 13 px in tables and body text is worth a trial. Test this with users before changing it.
- **Cancel as an outlined button.** A plain text Cancel would give Save more weight.
- **Due date on New task.** Today, Tomorrow and Next week are fast. A date field beside them would avoid editing the task afterwards.
- **Toolbar position.** Actions are on the right of People and on the left of Events and Donations.
- **Empty space at 1920 px.** Record pages stop at a fixed width and leave the right side empty. This is acceptable for reading.
- **Default tab on a person.** Household opens first and Activity is seventh. For casework, Activity may be the better default. Check with users.
- **First tab on Events & shifts.** It opened on an empty "Event pages" tab while a shift was coming up.

---

## 9. Prioritized roadmap

Order inside each group is the recommended order. Details are in the implementation plan.

| Group                                          | Findings                                                                                                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Quick wins** (small, independent)            | UX-01, UX-31, UX-17, UX-08, UX-23, UX-45, UX-24, UX-47, UX-32, UX-44, UX-59, UX-67, UX-13 (order only), UX-11 (selection only), UX-18 (import link only) |
| **High-impact improvements**                   | UX-02, UX-04, UX-03, UX-10, UX-11, UX-12, UX-06, UX-07, UX-14, UX-13, UX-15, UX-09, UX-19, UX-20                                                         |
| **Design system improvements**                 | UX-50, UX-22, UX-16, UX-21, UX-57, UX-42, UX-41, UX-29, UX-62, UX-63, UX-46, UX-48, UX-60, UX-61                                                         |
| **Larger workflow or structural improvements** | UX-30, UX-27, UX-28, UX-26, UX-25, UX-38, UX-39, UX-53, UX-51                                                                                            |
| **Optional refinements**                       | UX-34, UX-35, UX-36, UX-37, UX-33, UX-40, UX-43, UX-52, UX-54, UX-55, UX-56, UX-58, UX-64, UX-65, UX-66, UX-68 to UX-73                                  |

### Shared changes that resolve several findings

| Change                                                          | Resolves or helps                                                    |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| Three shared field components (`U/input`, `U/select`, textarea) | UX-04, UX-57, and required marks everywhere                          |
| Data grid                                                       | UX-01, UX-02, UX-04, UX-08, UX-15, UX-35, UX-36, UX-37, UX-62, UX-63 |
| `pc-form-actions` and one focus helper                          | UX-16, UX-57                                                         |
| `pc-modal-shell` and `pc-side-drawer`                           | UX-18, UX-21                                                         |
| Shared message component (action, close, pause)                 | UX-11, UX-42, UX-51                                                  |
| Shared theme file                                               | UX-22, UX-23, UX-45                                                  |
| One `canWrite` value                                            | UX-15, UX-33, UX-38                                                  |
| One helper for tabs in the address                              | UX-24, UX-30, UX-52                                                  |

---

## 10. Things that should not change

- **The grid's honesty about scale.** Filter chips, "first N of M", totals, and separate empty and failed states.
- **The unsaved-changes prompt** on record forms. It names the fields and offers three choices.
- **Loading behaviour.** No indicator on fast responses, a skeleton on first load, and the previous record dimmed during a reload.
- **Messages about uncertain saves.** "Could not be confirmed" is shown instead of a false failure.
- **Log an interaction.** Three clicks without leaving the person.
- **Command palette person search** and the single source for navigation, shortcuts and titles.
- **Volunteer app door list.** Two taps for a result, large buttons, clear offline states, and simple link and code entry.
- **Turf cutting preview** and its explanation of turfs that have no boundary.
- **Newsletter creation on desktop only**, with a clear message on phones.
- **Dark theme structure**, including raised surfaces. Only the accent color needs changing.
- **Confirmation for irreversible actions**, with the safe choice as the default.
- **Compose not sending on Enter.**
- **Setup checklist** based on real account state, and demo data for new workspaces.
- **Off or locked sidebar entries** that say why and who can change them.

---

## 11. Comparison with other products

Verified items come from the vendors' own help or release pages, read through search results on 23 December 2026. Assumptions come from general knowledge and were not checked. Copying another product is not a goal here. The table only supports findings that already stand on their own evidence.

| Product   | Verified                                                                                                                                                                                                    | Relevance    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Attio     | [Cmd/Ctrl+K searches, and single keys create notes, tasks and emails](https://attio.com/help/reference/productivity-collaborating/navigating-your-workspace)                                                | UX-38, UX-14 |
| HubSpot   | [Selected records can be added to a static segment, and tasks created for them, in bulk](https://knowledge.hubspot.com/records/bulk-edit-records). Adding to a segment is limited to 100 records at a time. | UX-02, UX-37 |
| Pipedrive | An activity linked to a person appears on that person's page, and [activities can be edited in bulk](https://support.pipedrive.com/en/article/bulk-editing-and-filtering)                                   | UX-14, UX-13 |
| Linear    | [Undo covers most operations and returns to the page where the action was made](https://linear.app/changelog/undo-actions)                                                                                  | UX-11, UX-51 |

**Assumptions, not verified:** Notion and Linear keep filtered views in shareable addresses (UX-30). HubSpot and Pipedrive use a wide message list in their inboxes (UX-10).

**Where pplCRM already does well:** the volunteer app, turf cutting along official boundaries, and stating capped or stale data. The general CRMs above were not checked for equivalents.

---

## 12. Coverage and limitations

### How the review was done

- The application was run locally in development mode against a new, separate test database. Email, text messages and payments used the built-in test substitutes. No production system was contacted.
- Seven source reviews were done, by area. The lead reviewer read all of them, merged overlaps, corrected severities, and rechecked the quoted code behind the most serious findings.
- A separate reviewer, who had not seen the reasoning, then checked the finished findings against the code. The lead reviewer checked each objection. One finding was withdrawn, two were lowered from P1 to P2, and about 20 were corrected.
- Live checks used Chrome. Contrast was calculated from the theme colors. Unnamed fields, headings and regions were counted by script in the running pages.

### Reviewed live

| Area          | Coverage                                                                                                                                                                                                                                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pages         | Sign-up, dashboard, People, person, Households and Companies grids, inbox, tasks, lists, list page, newsletters, forms, events, donations, automations start, canvassing, duplicates, imports, workspace settings list, personal settings, new person, company, shift, event, campaign and donation page forms, a public form |
| Volunteer app | Link check, code entry, turf start, door list, quick result, door page                                                                                                                                                                                                                                                        |
| Roles         | Owner and Viewer. Editor limits were read in source. Admin was not tested separately.                                                                                                                                                                                                                                         |
| Widths        | 390, 768, 1024, 1432 and 1920 px. People, a person, inbox and tasks were viewed at 390 px. A further set of pages was only measured at that width.                                                                                                                                                                            |
| Themes        | Light on all pages above. Dark on the new person form, dashboard, person, People, inbox, imports and the event, shift and automation forms.                                                                                                                                                                                   |
| Data size     | 378 people and 14 tasks, then 50,378 people and 314 tasks                                                                                                                                                                                                                                                                     |

### Reviewed in source only

Newsletter editor and report, automation builder, import wizard steps after upload, donation recording, receipts, event and shift pages, turf assignment, boundaries, billing, users, go-live wizard, donation page builder.

### Not reviewed

- The marketing website, email templates, donor portal, public donation page flow, and printed walk sheets.
- Real payments, real mailbox connection and real newsletter sending.
- Safari, Firefox, real phones and tablets. Narrow widths used embedded frames, so touch and hover differences were not tested.
- Screen readers. Findings come from markup and names, not from listening.
- Browser zoom at 200% and 400%.
- Offline behaviour of the volunteer app.
- Maps. The map service showed an error in the test environment, probably because of the test key. This is not reported as a finding.
- Production speed. The timings above come from one local machine in development mode.

### Assumptions

- Owner decisions on record were respected and not reported as problems. Examples: the current search method, staff access to the volunteer list, and hidden sidebar entries.
- Frequency statements such as "daily" come from the type of task. No usage data exists yet.
- Click counts were read from the screens' source and exclude typing.

### Questions that need real users

1. Which columns do staff need first on People (UX-34)?
2. What should a user see first each morning (UX-52), and which person tab should open first?
3. How do organizers divide turfs among volunteers (UX-53)?
4. How is check-in run at a busy event (UX-27)?
5. Which columns does a treasurer need in a donation export (UX-25)?
6. Is 12 px text comfortable for a full day of work?
7. Can a first-time administrator reach a first sent newsletter without help? Watching five people would show more than this review can.
