# pplCRM UI/UX implementation plan

Based on [UI_UX_AUDIT.md](UI_UX_AUDIT.md), 23 December 2026. Every `UX-nn` number refers to a finding there. Read the finding before starting its task: it holds the file references, evidence and acceptance check.

**Status, 25 December 2026:** phases 1, 2 and 3 are merged, and so are packages 4.3 (tasks linked to people, with search) and 4.4 (gifts from the person page, ticket prices in currency). The rest of phases 4, 5 and 6 is built on the branch `feat/return-to-place-in-lists` and not yet merged. Update, 26 December 2026: that branch is merged, and 5.6 (turf assignment) is built on the branch `feat/assign-turfs-screen`, not yet merged. No organizer was asked first. Not tested in Safari or with a screen reader.

## How to use this plan

- Phases are in order of value. Packages inside a phase can be done in parallel unless a dependency is listed.
- One package is intended to be one pull request, or a few small ones.
- Effort: **S** is a contained change in a few files. **M** is several files, or a new endpoint plus screens. **L** is work across many screens.
- Path prefixes are the same as in the audit: `A/` = `apps/frontend/src/app/`, `E/` = `A/experiences/`, `G/` = `A/shared/components/datagrid/`, `U/` = `libs/uxcommon/src/components/`, `C/` = `apps/companion/src/app/`, `B/` = `apps/backend/src/app/`.

## Rules for every package

1. Read the matching skill in `.claude/skills/` first: `pplcrm-design-principles` for any screen, plus the area skill named in the package.
2. Reuse the shared components. Add no new dependency.
3. Add or update a test that fails without the change.
4. Update the in-app Help Center in the same change when behaviour changes (`libs/common/src/lib/help/articles/`), then run `npx nx test common`.
5. Check light and dark themes, 390 px and 1440 px, and keyboard use.
6. Run the full quality check in `CLAUDE.md` section 6 through `tools/quiet.sh`.
7. Every new backend query must be limited to the current workspace (`pplcrm-tenant-safety`).

## Decisions by the product owner

Answered on 23 December 2026.

| #   | Question                                                   | Decision                                                                                                                                  | Used in |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| D1  | Should companies support tags?                             | No. Hide the button.                                                                                                                      | 1.1     |
| D2  | May an empty household be created?                         | No. Each workspace has one placeholder household, created at sign-up, for people with no address. Every other household needs an address. | 3.1     |
| D3  | Do People, Households and Companies share one search text? | No. Clear it when changing list.                                                                                                          | 1.2     |
| D4  | Which roles may export donations?                          | All users.                                                                                                                                | 5.4     |
| D5  | Should single-click cell editing change to double-click?   | No. Changed on 25 December 2026: keep one click, and correct the help text.                                                               | 6.2     |
| D6  | Do error messages stay until closed?                       | Yes, within the existing limit of three.                                                                                                  | 2.4     |

Viewers are read-only, so "all users" in D4 means owners, admins and editors. This is the rule the other exports already follow.

---

## Phase 1: Correct false or misleading behaviour

All packages are small and independent. This phase corrects the places where the product says something untrue and that can be changed quickly.

### 1.1 Stop the false "Added tag" message on Companies (UX-01), S

- `A/services/api/abstract-api.service.ts`: add `supportsTags`, false by default. `attachTagToMany` (line 96) throws when it is false.
- People and Households services: set `supportsTags` to true.
- `G/ui/datagrid-bulk-bar.html`: show Add tag only when `supportsTags` is true.
- Do not remove the empty `attachTag` methods. The method is abstract, so removing one breaks the build.
- **Test:** `attachTagToMany` rejects on the companies service; the Companies bar has no Add tag; People and Households still have it.

### 1.2 Correct the empty message and the carried-over search (UX-08), S

- `G/datagrid.ts:249-255` and `G/datagrid.html:641,660`: use `anyFilterActive()`. A list chosen by the page itself does not count as a user filter.
- Message: "No people match 'zzzz'" with "Clear search and filters".
- `A/services/api/search-service.ts`: clear the text when the list route changes. Keep it when returning from a record and when the command palette sets it.
- **Skill:** `pplcrm-datagrid`.
- **Test:** the three cases (search, list with no members, truly empty) give three correct messages.

### 1.3 Correct wrong labels and texts (UX-31, UX-47, UX-67), S

- Rewrite the starter form descriptions in `B/modules/auth/onboarding-seed.ts` for the public.
- Rename the two destructive "Cancel" buttons to "Cancel receipt" and "Stop for this person", with the destructive style.
- Apply the text table in UX-67.
- Correct the two sentences that send users to a missing donation export (UX-25) and the static list text (UX-02), unless packages 2.1 and 5.4 are done at the same time.
- **Test:** a test that starter descriptions contain none of: publish, customize, tasks, Deliveries.

### 1.4 Correct small defects in saving (UX-17, UX-44, UX-18 in part), S

- Mark the office title as changed in `E/campaigns/ui/campaign-form.ts:418`.
- Disable and show progress on test send and on password reset in the users list. Show progress on Send now and Cancel schedule after their confirmation.
- Open import matches in a new tab. Add `canDeactivate` to `imports/new` and to `tasks/:id`.
- **Test:** choosing a suggestion marks the form changed; a double-click on test send or password reset sends one request.

### 1.5 Correct the order of tasks and what is selected in the inbox (UX-13 and UX-11, first parts), S to M

- `B/modules/tasks/repositories/tasks.repo.ts:238-244`: the "open tasks first" order accepts only `position` and `created_at` after it. Add `due_at`, with empty dates last.
- `E/tasks/ui/tasks-list.ts:94-101`: ask for open first, then `due_at`, then newest. Without this, a workspace with more than 1,000 tasks never loads its oldest overdue ones.
- `E/tasks/ui/tasks-list.ts:111`: sort the loaded tasks by due date, then priority, then id. Tasks without a due date go last.
- `E/emails/ui/email-list/email-list.ts:174`: remember the removed row's position and select the email now there, otherwise the previous one.
- **Test:** order with mixed due dates, on the server and on the page; `e` on the sixth of ten selects the former seventh; `e` on the last selects the new last.

### 1.6 Make the export link and Exports tab work (UX-24), S

- Read and write `?tab=` in `E/imports/ui/imports-page.ts`. Redirect `/exports` to `/imports?tab=exports`. Extend polling to unfinished exports.
- Write the tab code as a small shared helper, because package 4.1 reuses it.
- **Test:** `/exports` opens Exports; polling stops when nothing is running.

### 1.7 Correct colors in the shared theme (UX-23, UX-45, UX-59, UX-22 first step), S

- Move the readable success, warning and info rules from `apps/frontend/src/styles.css` to `libs/uxcommon/src/styles/themes.css`, after the utility layer.
- Set the dark accent to a neutral grey-blue of at least 4.5:1.
- Raise the 40, 45, 50, 55 and 60% text classes to at least 4.5:1 in the light theme, and 40 and 45% in the dark theme. Exclude icons with `:not(pc-icon)`. Icons that inherit the color from a parent also become darker, which is acceptable.
- Raise the placeholder color to 4.5:1 and the field border to 3:1.
- `U/tags/tagitem.ts:73`: choose the text color with the higher contrast.
- **Test:** a unit test that calculates contrast for the named colors in both themes, and for a range of tag colors.
- **Check by eye:** dashboard, person page, Donations, newsletter report and the volunteer app, because hierarchy will look flatter.

**Phase 1 is complete when** the acceptance checks for UX-01, 08, 17, 23, 24, 31, 44, 45, 47, 59 and 67 pass, along with the named parts of UX-11, 13, 18 and 22.

---

## Phase 2: Remove task blockers and shared accessibility barriers

### 2.1 Edit static list members (UX-02), M

- **Backend:** `lists.addMembers` and `lists.removeMembers` in `B/modules/lists`, for people and households. Refuse smart lists. Limit to the workspace and the user's campaign access. Do both changes in a transaction. Fire the existing "joined a list" trigger once per newly added person only. The automation step at `B/jobs/handlers/workflows.handlers.ts:1331` already does this; share its code.
- **Shared types:** input schemas in `libs/common`, with the same maximum as "select all matching".
- **Frontend:** "Add to list" in the shared bulk bar, offering static lists and "New list". On a static list page, "Remove from list" replaces Delete, Merge and Clone. On a smart list page those three are removed with no replacement. `E/persons/ui/persons-grid.html:18-20` and `E/households/ui/households-grid.ts:47-48` fix these settings, so each component needs a new input.
- **Skills:** `pplcrm-lists`, `pplcrm-trpc-backend`, `pplcrm-tenant-safety`.
- **Tests:** adding twice creates one membership; another workspace's list is refused; removal keeps the person; smart lists are refused.
- **Help:** `libs/common/src/lib/help/articles/segmentation.ts` becomes true. Add the steps.

### 2.2 Connect labels and errors in the shared field components (UX-04, UX-57), M

- `U/input`, `U/select` and the textarea component: generated id, connected label, `aria-invalid`, `aria-describedby`, and new inputs for `required`, `autocomplete`, `inputmode`, `autofocus` and `hint`.
- One required mark for the whole app.
- `G/datagrid.html`: names for row and header checkboxes and inline editors.
- Remove the seven autofill settings that currently have no effect, and pass them through the new input.
- Turn autofill off on person, household and company forms.
- **Test:** component tests that find each field by its label and each error by its description.
- **Risk:** the components are used about 100 times. Check person, company, campaign and event forms by eye.

### 2.3 Make the public form accessible (UX-03, UX-54), S

- `E/forms/ui/public-form.ts`: ids, labels, required state, announced errors, grouped checkboxes, focus on the first error.
- One shared mapping from field to input type and autofill value, used by the public form and event page. Apply the same values to the server-rendered donation page.
- **Skill:** `pplcrm-forms`.
- **Test:** submit the form empty and with one invalid email.

### 2.4 Improve the shared message component (UX-42, first part of undo in UX-11 and UX-51), S to M

- Add an optional `action: { label, run }`, a close button, pause on hover and focus, and "Copy reference".
- Errors stay until closed, within the existing limit of three messages (D6), and are not cut at three lines.
- Messages with an action stay for at least 8 seconds.
- Use it for "Marked done. Undo" and "Moved to Trash. Undo" in the inbox.
- Place messages above the bottom bar in the volunteer app.
- **Test:** timer pauses; the action runs once; undo returns the email to its folder.

### 2.5 Clean up the remaining unnamed fields (UX-04), M

- Follow the table in UX-04. Start with donation page, campaign, event and shift, then sign-up and list forms.
- Move hand-written fields to the shared components where the layout allows. Otherwise add `for` and `id`.
- **Acceptance:** repeat the count in UX-04. Every page reads 0.
- **Depends on:** 2.2.

---

## Phase 3: Consistent forms, dialogs and roles

### 3.1 One rule for Save (UX-16), M

- `U/form-actions/form-actions.ts`: Save is enabled unless saving. Remove `saveAlwaysEnabled` when no form needs it.
- One focus helper that covers inputs, dropdowns and text areas and scrolls to the first error. Use it in every `save()`.
- Check each form's `save()` for a validity check and an "unchanged" check **before** enabling its button: company, household, campaign, donation page, list.
- **Household (D2):** refuse a save with no address, in the form and in `B/modules/households/services/households.service.ts:127` (create) and the household update. Use `isBlankAddress` in `B/lib/address-normalize.ts`, but call it without `home_phone`, because it counts a phone number as an address. The form message is "Enter an address". Phone or notes alone are not enough. Do not apply the check to the placeholder household that sign-up creates.
- The user, profile and settings pages do not use the shared buttons. Change them separately: `E/users/ui/user-view.html:104`, `E/profile/profile-page.html:187`, `E/settings/settings-page.html:42`.
- Move the campaign name to the top of its form.
- Add Cmd/Ctrl+S in the same component (UX-57).
- **Test:** for each form with a required field, Save on an empty form sends nothing and focuses the first error. A clone can be saved unchanged. The server refuses a household without an address on create and update, and sign-up still creates the placeholder household.

### 3.2 Standard behaviour for dialogs (UX-21, UX-18), M

- Move the four canvassing dialogs and personal settings to `pc-modal-shell`.
- Build `pc-side-drawer` on the browser's native modal dialog, keeping its inputs.
- Add names to `pc-modal-shell` and the confirm dialog.
- Add `hasUnsavedWork` to both shared components. Use it for door scripts, Add connection and Log an interaction.
- Give the command palette the same focus handling and announce the highlighted result.
- **Test:** for each dialog: focus moves in, Escape closes, focus returns, and unsaved text prompts.

### 3.3 Show Viewers only what they can use (UX-15, UX-33), M

- One `canWrite` value on the sign-in service, true for editors, admins and owners.
- Read it in the data grid, record header, form buttons and page headers. Replace the existing separate role checks (profile page, dashboard, `E/households/ui/household-do-not-contact.ts`, `E/households/ui/geocode-retry.ts`).
- Redirect `/add` and `/edit` addresses for Viewers, with a message.
- `A/auth/role-guard.ts`: explain the redirect. Filter admin shortcuts by role. Change the inbox upgrade text for non-admins.
- Open personal settings in place from the command palette.
- **Do not change** the server check. It stays as the real protection.
- **Test:** a Viewer sees none of the create, edit, delete, import or merge controls on People, a person, Tasks, Lists and Newsletters.

### 3.4 Sign-up and setup (UX-32, UX-66), S

- Show the existing field messages when a field is touched as well as changed, focus on the first problem, visible labels, and a clear password rule.
- Sign-up steps in browser history, with answers kept in memory. Never put answers in the address.
- Link setup to the import wizard and keep `setup=1` through the import. Add "Import CSV" to the empty People page.
- **Test:** Continue on an empty step; Back from step 2; the setup bar through an import.

### 3.5 Prevent new departures from the shared styles (UX-50), S

- One test that counts the patterns listed in UX-50 and compares them with a stored number. The number may only go down.
- Do this before packages 6.1 and 6.4, so their progress is measured.
- **Changed on 2026-12-24 (owner):** the test now counts only hand-built dialogs and focus-based menus. The counts of text sizes, date formats, button styles, panels and small headings were removed: they check appearance, not behaviour.

---

## Phase 4: Daily work screens

### 4.1 Return users to where they were (UX-09, UX-30), M

- `A/routing/route-reuse-strategy.ts`: save and restore scroll for marked containers.
- Use the tab helper from 1.6 on all twelve pages with tabs. Start with Canvassing, person and Tasks.
- Then store tag, issue, list and advanced filters by the same rule as column filters, in the address.
- Then add "Save as smart list" beside the filter chips.
- **Test:** scroll, open, Back; reload with filters; copy the address into another tab.
- **Risk:** cached pages must react to address changes. Deliver the three parts separately.
- **Built, 25 December 2026.** One rule for all filters: an address with any filter decides them all; an address without one restores what the browser saved, or keeps what a page held in memory shows. Search text stays out of the address. "Save as smart list" opens the New list page with the filters as rules, and refuses with the reason when a filter has no rule (search text, a Lists filter, one boundary map). To make every other filter possible, the rule builder also offers full name and address.

### 4.2 Inbox layout and handling (UX-10, UX-12, UX-11 rest, UX-71), M

- List width by screen size: 256, 320 and 384 px. The rail opens above the list on hover, and starts open on wide screens. Different icons.
- The person panel starts as its 48 px strip below 1440 px, because its open width of 236 px does not fit beside the wider list. The column totals are in UX-10.
- Stacked, labelled compose fields. Cc and Bcc on request. Then recipient suggestions.
- Row checkboxes with Assign, Done and Delete. "Send and mark done".
- A useful empty message.
- **Skill:** `pplcrm-email-sync` for folder and count rules.
- **Check by eye:** 768, 1024, 1280, 1440 and 1920 px, with the person panel as a strip and open.
- **Not included:** inbox search. It needs a separate design covering which text is searched and how fast.
- **Built, 25 December 2026.** The person panel starts as a strip below 1536 px, not 1440: at 1440 px the open panel left the email itself too narrow. The folder list lies over the emails when it widens, so nothing moves; it closes again when a folder is chosen, because it would cover the checkboxes. Assigning a group sends one notice for the group. Recipient suggestions use their own lookup by the start of a name or address, because the general people search also matches streets. Two icon files named a color that does not exist and were always drawn black; repaired.

### 4.3 Tasks linked to people, with search (UX-14, UX-13 rest), M

- "Add task" on the person page and the person passed from the inbox dialog.
- **Do this first:** `B/modules/tasks/controller.ts` (`addTask`, `updateTask`) checks only the assignee. Add the same check for `person_id`. Since migration `2026-12-19-g-workspace-scoped-foreign-keys.ts` the database refuses a person from another workspace, so what is missing is a clear message.
- Show the person on task rows and the task page, and open tasks on the person page.
- Search, assignee and priority filters shared by list and board. Bulk assign, complete and reschedule. Due date visible on phones.
- **Found while building this, repaired:** on a phone, "Log an interaction" on the person, household and company pages opened no window. There were two causes. The header's "Actions" menu closed when a type of interaction was pressed, before the press was registered; it now stays open while a menu inside it is open (`apps/frontend/src/styles.css`). The window was also inside that menu, where it is invisible once the menu closes; it now stands in the page (`E/activity/ui/log-interaction/log-interaction-window.ts`), as "New task" does.
- **Test:** a person from another workspace is refused on create and update. A task created from a person appears in both places. A filter applies to both views.

### 4.4 Gifts from the person page (UX-06, UX-07, UX-19), M

- Open the donation dialog on the person page with the donor chosen. Rename the card action.
- "Add as a new person" and "Record and add another". Labelled address fields.
- Ticket prices in currency, with editing.
- **Skill:** `pplcrm-forms` for the difference between donation pages and forms.
- **Tests:** amount conversion for 25, 25.5, 25.55 and 0; address rules when the donor is prefilled; two gifts in a row create two records.

### 4.5 New person with a new address (UX-20) and tags in place (UX-56), M

- "New household at this address" in the address drawer.
- Editable tags and issues on the person page, using the inbox's calls.
- **Test:** an address that already exists is reused, not duplicated.
- **Built, 25 December 2026.** The address fields stand in the form, not in the drawer: Google draws its address suggestions under a modal dialog. The drawer has a "New address" button that leads to them. For a new person the household is made when the person is saved, so that a form left early leaves no address behind.

---

## Phase 5: Connect the workflows

| Package                          | Findings | Effort | Work                                                                                                                                             | Depends on    |
| -------------------------------- | -------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| 5.1 List or import to newsletter | UX-26    | S to M | "Send newsletter" on the list. The wizard reads `?list=`. "View imported people" opens the new list or tag.                                      | None          |
| 5.2 Event day                    | UX-27    | M      | Attendee filter, labelled check-in, walk-in, Publish button. Watch one real event first if possible.                                             | None          |
| 5.3 Shift attendance             | UX-28    | M      | Roster controls on the shift page, "Mark all attended".                                                                                          | None          |
| 5.4 Donation export              | UX-25    | M      | Add donations to the export job with the current filters. Do not add the table to `PRIVILEGED_EXPORT_TABLES`. Keep the existing campaign limits. | None          |
| 5.5 Volunteer app                | UX-51    | S to M | Undo for door results, one wording, "Go to next street".                                                                                         | 2.4           |
| 5.6 Turf assignment              | UX-53    | M      | One screen for all turfs. Talk to two organizers before design.                                                                                  | None          |
| 5.7 Dashboard and my work        | UX-52    | S to M | Exact links, "Your tasks", clearer wording.                                                                                                      | 4.1 for Tasks |
| 5.8 Command palette              | UX-38    | M      | More record types and create commands, filtered by role.                                                                                         | 3.3           |
| 5.9 Table search                 | UX-39    | M      | Filter and sort in `pc-table`. Pledges, volunteers, newsletters.                                                                                 | None          |

- **5.1 built, 25 December 2026.** "Send newsletter" stands on every list of people whose rules are complete. "View imported people" uses the tag that every people import already gets, so it works with and without a list.

- **5.2 built.** The event page has a Publish button, an attendee filter, a labelled check-in button and "Add walk-in". Nobody has watched a real event yet.
- **5.3 built.** The shift page has status, hours and notes per volunteer, and "Mark all attended".
- **5.4 built.** The Donations export runs on the server with the current filters, for owners, admins and editors. "Select all matching" still stops at 1,000 gifts, with a warning; the export does not.
- **5.5 built.** Undo for door results follows `canUndo`, also offline. One wording for results, and "Go to next street".
- **5.6 built** as `/canvassing/assign`, at the owner's request, before talking to organizers. Assumptions still to check with two of them: turfs are assigned before the day, a turf takes any number of people, and one person can have several turfs.
- **5.7 built.** "Your tasks" shows up to five open tasks. The dashboard links open the exact inbox folder or task tab. "SLA" is called "target" on screen.
- **5.8 built.** The search window finds people, households, companies, tasks and lists, and offers create commands the role, plan and modules allow.
- **5.9 built.** `pc-table` has a filter and sorting. Used by pledges, volunteer access and newsletters.

For 5.5, read `pplcrm-canvassing` and `pplcrm-companion-access` first. Undo must follow the existing `canUndo` rule: door results can be undone after sending, but survey answers cannot. It must also work offline.

---

## Phase 6: Refinement

| Package                             | Findings                          | Effort | Work                                                                                                          |
| ----------------------------------- | --------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------- |
| 6.1 Dates                           | UX-29                             | M      | Named date styles, replace the plain formatter, add it to the test from 3.5. Keep date-only values unchanged. |
| 6.2 Grid defaults and phones        | UX-34, UX-35, UX-36, UX-37        | M      | Labels, default columns, pinned name, wrapping pager, tag suggestions. Editing stays on one click (D5).       |
| 6.3 Feedback                        | UX-40, UX-41, UX-43, UX-58        | M      | Failed-section message, one message per failure, live newsletter status, validation on leaving a field.       |
| 6.4 Text sizes and secondary colors | UX-48, UX-22 rest                 | M      | One small size, two named secondary colors, applied page by page.                                             |
| 6.5 Structure and controls          | UX-60, UX-61, UX-62, UX-63        | M      | Move buttons, map shapes, main and navigation regions, headings, visible column menu.                         |
| 6.6 Menus in Safari                 | UX-46                             | M      | **Test in Safari first.** If it fails, move this package to Phase 2.                                          |
| 6.7 Names and titles                | UX-64, UX-65                      | S to M | One name per thing, record names in tab titles.                                                               |
| 6.8 Automations                     | UX-55                             | S      | "Save draft", "Save and activate", clear state.                                                               |
| 6.9 Polish                          | UX-68, UX-69, UX-70, UX-72, UX-73 | S      | As described in the audit.                                                                                    |

- **6.1 built.** Dates follow the workspace format through one pipe. Date-only values are not moved between time zones. No test counts patterns (owner, 24 December 2026).
- **6.2 built.** Fewer default columns, a pinned name, a wrapping pager on phones, tag suggestions, and removing a tag from many records. People who opened a grid before keep their saved columns.
- **6.3 built.** A failed section says so and offers "Try again". One failure gives one message: the page's own text followed by the server's reason. A newsletter that is sending updates its status.
- **6.4 built in part.** The sizes 8 to 16 px written by hand are replaced by `text-2xs` (11 px), `text-xs` and `text-sm`. The mass renaming of secondary text colors is left out: `readable.css` already corrects their contrast in both themes, so a new name would change hundreds of lines and nothing on screen.
- **6.5 built.** Move up and down buttons (`pc-move-buttons`), a different shape per result on the volunteer map, named main and navigation regions, a visible column menu.
- **6.6 built without a Safari test.** The menus that opened on focus now use the browser's popover, which does not depend on focus.
- **6.7 built.** "Donation page", "shift" and "newsletter" are the only names on screen. Tab titles carry the record's name.
- **6.8 built.** "Save draft" and "Save and activate", with "Draft, not running yet", "Running" or "Paused" beside the title.
- **6.9 built.** As described in the audit.

---

## Dependencies

```
1.6 (tab helper)       -> 4.1 -> 5.7
2.2 (shared fields)    -> 2.5
2.4 (message action)   -> 5.5
3.3 (canWrite)         -> 5.8
3.5 (pattern test)     -> 6.1, 6.4
```

Packages that change the same files should not run at the same time:

- **Data grid:** 1.1, 1.2, 2.1, 2.2, 3.3, 6.2
- **Shared form buttons:** 3.1, 3.3
- **Inbox:** 1.5, 2.4, 4.2
- **Person page:** 4.3, 4.4, 4.5, 6.3

## Suggested first set

Packages 1.1 to 1.7, then 2.1 and 2.2. These resolve two of the four P0 findings (UX-01 and UX-02) and most of a third (UX-04). Package 2.3 is next and resolves the fourth (UX-03).

## What this plan leaves out on purpose

- No redesign, new framework or new component library.
- No sweep of all 209 hand-written panels. Correct them when a page is being changed.
- No removal of features.
- The preferences in section 8 of the audit. They need user testing or an owner decision.
- Inbox search and saved grid views beyond smart lists. Each needs its own design.

## How to check the result

1. Repeat the live checks in the audit at 390, 1024 and 1440 px in both themes.
2. Repeat the count of unnamed fields in UX-04.
3. Repeat the contrast calculation in UX-22.
4. Repeat these tasks and compare: log a call with a follow-up and a tag (now about 12 to 14 clicks), triage ten emails, record a cheque from a person page, add three people to a static list.
5. Test with a screen reader and in Safari. Neither was available for this audit.
