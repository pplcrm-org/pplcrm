# 09 Angular signals, page state and forms

Agent 09. Code examined: commit `6cc9539ea`. Report date: 2026-12-23. `FE/` means `apps/frontend/src/app/`.

## 1. Scope and method

Scope: `apps/frontend` without the datagrid and its grid pages, and `libs/uxcommon`. Subjects: state changed outside
signals, effects that write state, answers that arrive after the record or campaign changed, loading gates, signal
forms, the question about unsaved changes, dialogs, record navigation, cached pages, polling, detail pages, sign-in and
session renewal.

Method: the rules in section 2 were written first. The page code was then read file by file against them, with the
changes of the recent repair and its report. A suspicion became a finding only when a real user action leads to it and
no guard, comment, earlier decision or test speaks against it. Each finding has a TestBed test that uses the rendered
page (clicks and input events), with a control test that passes. The tests assert the correct behaviour and therefore
fail today.

New tests (no existing file was changed):

| File                                                                          | Tests | Failing | Finding |
| ----------------------------------------------------------------------------- | ----- | ------- | ------- |
| `FE/experiences/persons/ui/person-form.audit09.spec.ts`                       | 4     | 3       | A09-1   |
| `FE/experiences/tasks/ui/task-view-leave.audit09.spec.ts`                     | 2     | 1       | A09-2   |
| `FE/experiences/newsletters/ui/newsletter-template-overwrite.audit09.spec.ts` | 2     | 1       | A09-3   |
| `FE/experiences/companies/ui/record-form-delete.audit09.spec.ts`              | 3     | 2       | A09-4   |
| `FE/experiences/lists/ui/list-form-context.audit09.spec.ts`                   | 2     | 1       | A09-5   |
| `FE/experiences/profile/profile-page.audit09.spec.ts`                         | 2     | 1       | A09-6   |
| `FE/experiences/settings/failed-read-looks-empty.audit09.spec.ts`             | 7     | 6       | A09-7   |

No build, lint or browser run was made.

## 2. Business invariants checked

| Invariant                                                                | Where enforced                                                                  | Result                                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A page shows and changes only the record that its address names          | `createRequestGuard`, `recordId()` on detail pages                              | Holds in the pages read                                                        |
| The same record shows the same facts on its view page and its edit page  | shared components with the same inputs                                          | Broken for the standing card of a person: A09-1                                |
| Typed text is stored, kept, or asked about before it goes                | `FE/services/unsaved-changes-guard.ts`, `canDeactivate` in the routes, autosave | Broken on the task page (A09-2), newsletter templates (A09-3), profile (A09-6) |
| A question about unsaved changes concerns a record that still exists     | `form().reset()` after a delete                                                 | Broken on four edit pages: A09-4                                               |
| An edit address never opens a form that creates a new record             | `isNew` in each form                                                            | Broken on the list form after a failed request: A09-5                          |
| A page does not state that there is nothing when it could not read       | a separate failed state per page                                                | Broken on several pages: A09-7                                                 |
| An edit form saves nothing after its record could not be read            | failed state with "Try again"                                                   | Holds (person, household, company, list, team, event, shift, campaign)         |
| A stored setting read after an edit does not replace the edit            | snapshot handling in the settings page and `donations-settings.state.ts`        | Holds                                                                          |
| Autosave runs one request at a time and sends the last text              | `FE/experiences/newsletters` autosave                                           | Holds                                                                          |
| A page kept in the route cache reads its data again when it is shown     | `FE/routing/cached-page-loader.ts`                                              | Holds                                                                          |
| A background refresh does not undo a change that is being saved          | `hold()` of the same loader                                                     | Holds                                                                          |
| Changing the campaign removes the cached pages of the other campaign     | route reuse strategy, campaign context                                          | Holds                                                                          |
| An effect does not start itself again                                    | `untracked()` around loads                                                      | Holds in the code read                                                         |
| Polling stops when the page closes or the work ends                      | `DestroyRef`, time limits                                                       | Holds (dashboard, imports, mailbox, deletion page, live tab)                   |
| One press of a button in the sign-in and sign-up forms sends one request | `submit()` of signal forms refuses a second run                                 | Holds                                                                          |

## 3. Findings

### A09-1 The edit page of a person hides a recorded death and can replace its date

- Severity P2. Status: reproduced. Known before: no. Caused by the recent repair: no (since commit `57dd66402`).
- Location: `FE/experiences/persons/ui/person-form.html:277-282`; compare `FE/experiences/persons/ui/person-view.html:231-242`;
  `FE/experiences/persons/ui/person-campaign-facts.ts:60-64`, `:183-189`, `:294-317`.
- What happens: the standing card on the edit page does not receive the date of death, the age band and the household.
  The card takes the missing values as empty. For a person recorded as deceased it shows no mark and offers "Mark as
  deceased". The age band reads "Not recorded", and the yard sign says that an address is missing although there is one.
  Pressing "Mark as deceased" and confirming stores today as the date of death. The earlier date is lost.
- Trigger: open a deceased person, choose Edit, press "Mark as deceased", confirm.
- Evidence: the card sends `persons.update` with `deceased_at` set to now and `do_not_contact: true`.
- Attempts to disprove: the three inputs are optional, so the compiler does not report them; the card does not read the
  person itself; the server accepts a new date. The person page passes all three.
- Reproduction: `person-form.audit09.spec.ts`. Failures: `expected 'Campaign standingIn OfficeSupport lev…' to contain
'Reported deceased'`; `expected '' to be 'true'`; `expected "vi.fn()" to not be called at all, but actually been called
1 times` (called with the date of today).
- Regression test: the same file.
- Direction of repair: pass `deceasedAt`, `senior` and `householdId` as the person page does. Make these inputs required.

### A09-2 The description of a task that is being edited is lost when the page is left

- Severity P2. Status: reproduced. Known before: no.
- Location: `FE/dashboard.routes.ts:333-335`; `FE/experiences/tasks/ui/task-view.ts:334-358`; `task-view.html:62-100`.
- What happens: the description has an editor with a Save button. If the user opens another page, the text typed there is
  dropped without a question. The keys for the next and previous task also drop it, and so does closing the tab. Text in
  the comment and subtask boxes is dropped in the same way.
- Trigger: open a task, edit the description, click a link in the sidebar before pressing Save.
- Evidence: the route has no `canDeactivate` and the component has no such method and no tab warning. The page for a new
  task has them.
- Attempts to disprove: no draft is kept anywhere; the editor does not save when it loses focus. Repair item 13 clears the
  text on purpose when another task opens, so that it does not reach the wrong task, but it does not ask first.
- Reproduction: `task-view-leave.audit09.spec.ts` uses the route from `dashboard.routes.ts`. Failure: `expected { asked:
+0, stored: +0 } to not deeply equal { asked: +0, stored: +0 }`.
- Regression test: the same file, and one for the next-task key.
- Direction of repair: use the unsaved-changes guard on `tasks/:id` with the open description editor and the comment text
  as unsaved parts.

### A09-3 One click on a template card replaces the written newsletter, and autosave stores that

- Severity P2. Status: reproduced. Known before: no.
- Location: `FE/experiences/newsletters/ui/parts/newsletter-add-template-step.ts:45-48`, `:74-82`;
  `newsletter-add-template-step.html:10`, `:47`; `FE/experiences/newsletters/ui/newsletter-add.ts:175`, `:255-257`, `:318-324`.
- What happens: when a draft is edited, every step can be opened from the step bar. On the Template step each card is one
  large button. A click replaces the whole HTML and plain text at once, without a question or a hint. About three seconds
  later autosave stores the replaced text. The undo history of the editor is gone, because the editor is created again.
- Trigger: open a draft with finished text, click "Template" in the step bar, click a card to look at it.
- Evidence: `selectTemplate()` and `selectSavedTemplate()` write the content and mark the form as changed. The comment
  says "same overwrite semantics as the presets", so the replacing is intended; the missing question is not mentioned.
- Attempts to disprove: no text on the step warns; no earlier version of the text is stored; the leave question does not
  help after autosave has run. For a new newsletter without text the click is harmless.
- Reproduction: `newsletter-template-overwrite.audit09.spec.ts`. Failure: `expected { Object (questions, textKept, ...) }
to deeply equal { questions: 1, textKept: true, …(1) }`; received no question, text not kept, stored without the text.
- Regression test: the same file.
- Direction of repair: ask before replacing when the content differs from the template that was last applied.

### A09-4 Delete on an edit page with typed changes asks to save the deleted record

- Severity P3. Status: reproduced for company and list; person and household have the same code. Known before: in part
  (repair items 204 and 208 corrected user, team, donation page, event and shift only).
- Location: `FE/experiences/companies/ui/company-form.ts:259-289`; `FE/experiences/lists/ui/list-form.ts:769-805`;
  `FE/experiences/persons/ui/person-form.ts:400-430`; `FE/experiences/households/ui/household-form.ts:272-317`.
- What happens: the record is deleted, then the page asks "Your changes to Acme (name) are not saved yet." "Keep editing"
  leaves the user on the edit page of a record that no longer exists. "Save changes" sends an update that is refused.
- Trigger: change a field on the edit page, press Delete, confirm.
- Evidence: the four methods open the list page without clearing the form first.
- Attempts to disprove: the question is not suppressed by the delete; the control without typed changes opens the list.
- Reproduction: `FE/experiences/companies/ui/record-form-delete.audit09.spec.ts`. Failures: `expected { …(2) } to deeply equal
{ asked: [], url: '/companies' }` and the same for `/lists`.
- Regression test: the same file, with a case each for person and household.
- Direction of repair: reset the form after the delete succeeded, as item 204 did.

### A09-5 The edit page of a list shows the "New list" form when the campaigns cannot be read

- Severity P3. Status: reproduced. Known before: no.
- Location: `FE/experiences/lists/ui/list-form.ts:400-411`; `FE/services/campaign-context.service.ts:158-182`.
- What happens: the page waits for the campaigns before it notes that it edits an existing list. If that request fails, the
  rest does not run. The page keeps its starting state, which is an empty form for a new list, without "Try again".
  Saving it would create a second list. The same form is also visible for as long as the request takes.
- Trigger: open or reload `/lists/7/edit` while the campaigns request fails once.
- Evidence: the failure also becomes an unhandled rejection.
- Attempts to disprove: `ensureLoaded()` passes the failure on; no later code calls the load again. Opening the page from
  inside the app normally finds the campaigns already read, which limits this to a direct opening or a reload.
- Reproduction: `list-form-context.audit09.spec.ts`. Failure: `expected 'New list A smart list that refreshes …' not to
contain 'New list'`.
- Regression test: the same file.
- Direction of repair: set the mode and the id first, and read the list even when the campaigns fail, as
  `donations-settings.state.ts:153-157` does.

### A09-6 "Undo change" of an email change drops other unsaved profile fields

- Severity P3. Status: reproduced. Known before: yes (repair report, section 5, line 2543).
- Location: `FE/experiences/profile/profile-page.ts:247`, `:406-422`.
- What happens: after the undo the page reads the profile again and puts all stored values into the form. A changed name or
  mobile number that was not saved disappears without a message.
- Trigger: with an email change waiting for confirmation, change the last name, then press "Undo change".
- Evidence: `load()` calls `setForm()` and `form().reset()`.
- Attempts to disprove: no unsaved value is put back; the page counts the field as unsaved until the press.
- Reproduction: `profile-page.audit09.spec.ts`. Failure: `expected 'Doe' to be 'Doe-Smith'`.
- Regression test: the same file.
- Direction of repair: after the undo, change only the email field and the notice.

### A09-7 Several pages say "nothing here yet" after their first request failed

- Severity P3. Status: reproduced for six pages; code-confirmed for the Forms page, the task list and Issues. Known before:
  the kind of defect yes (corrected on the imports, pledges and dashboard pages), these places no. Report 15 (A15-4) lists
  other places.
- Location: `FE/experiences/workflows/ui/workflows-grid.ts:70` and `workflows-grid.html:42-48`; `FE/experiences/teams/ui/teams-grid.ts:44-47` and
  `teams-grid.html:33`; `FE/experiences/tags/ui/tags-admin.html:48-54`; `FE/experiences/tags/ui/issues-admin.html:32-38`;
  `FE/experiences/tasks/ui/tasks-list.html:35-49`; `FE/experiences/forms/ui/forms-page.html:218`;
  `FE/experiences/settings/api-keys/api-keys-settings.ts:130`; `FE/experiences/settings/security/passkey-settings.html:24-27`;
  `FE/experiences/settings/storage/storage-settings.html:34-38`.
- What happens: an error message appears for ten seconds. The page then keeps stating "No automations yet", "No teams yet",
  "No tags yet", "No API keys yet", "No passkeys registered" or "0 Bytes of 0 Bytes used", mostly with a button to create the
  first one. There is no "Try again".
- Trigger: open the page while its request fails once.
- Evidence: the failure handlers set the same "loaded" state as a success, or the page uses the loading gate, which counts
  a failed request as finished.
- Attempts to disprove: a comment on the API key page calls the empty state "honest"; the text it shows is nevertheless a
  statement that no key exists. `pledges-grid.ts:37-40` describes this defect and has a separate failed state.
- Reproduction: `failed-read-looks-empty.audit09.spec.ts`, for example `expected 'Automations0 automations · 0 active ·…' not to
contain 'No automations yet'`.
- Regression test: the same file.
- Direction of repair: a failed state with "Try again", as on the pledges page.

## 4. Rejected suspicions

- Route reuse shows a page of another campaign or an old record: the cache is cleared and pages read again.
- The leave question is skipped when only the id in the address changes: the router asks in that case too.
- A slow answer replaces a newer record on detail pages, turf page, dashboard, duplicates, web form page, command palette:
  each has a request guard or a number.
- The dashboard overdue lists request without end: the load runs untracked and once per opening.
- Two quick presses on sign-up, reset or new password send twice: `submit()` refuses while one is running.
- Newsletter autosave and Send overlap, or two autosaves overlap: they run one after another.
- Settings pages replace typed values when stored settings arrive: changed fields are kept.
- Inbox: text of a comment, name or draft moves to the next email: it is cleared or belongs to the message.
- Outputs sent by a component that is already gone (volunteer app settings, phone check, invite dialog) show a false error:
  this Angular version only writes a console warning.
- A create or archive action that finishes after the user left moves the user (Forms page, turf page): short time window,
  no data is lost.
- The web form page keeps the campaign areas of an unread campaign: a save leaves them out until they are read.
- Merge of duplicates acts on another card after a refresh: the ids are read before the question.
- Closing "Report a bug" during the upload sends an empty text: the text is read first.
- The product tour takes the user back to the dashboard: the address is checked again after the state is read.
- Typing "foo, bar" by paste into a tag box makes one tag: true, but it is visible at once and easy to correct.
- The compose window stays "changed" after an explicit save of a draft: only one extra question.
- The donor page starts two card updates on a double press: a second page of the provider, no charge.

## 5. Coverage ledger

| Area                                                                                  | Depth   | Note                                                       |
| ------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------- |
| Unsaved-changes guard, record navigation, route reuse, cached pages, campaign context | full    |                                                            |
| Sign-in, sign-up, password, verification, session renewal, passkeys, sessions         | full    |                                                            |
| Persons, households, companies: view and edit                                         | full    |                                                            |
| Tasks: view, new, list, board                                                         | full    |                                                            |
| Teams, events, shifts, campaigns                                                      | full    |                                                            |
| Newsletters: wizard, editor, detail, list                                             | full    | The builder part for text in blocks was read in most parts |
| Automations: form and list                                                            | full    |                                                            |
| Lists, tags, issues, duplicates, users, volunteer access, web forms                   | full    |                                                            |
| Inbox                                                                                 | full    | State and forms only; mail rules belong to agent 06        |
| Canvassing and deliveries pages                                                       | full    |                                                            |
| Donations pages, receipts, donor page                                                 | partial | Small display parts not opened                             |
| Settings                                                                              | partial | See section 6                                              |
| Dashboard, sidebar, command palette, tour, bug report, imports                        | full    |                                                            |
| `libs/uxcommon` form controls, dialogs, gates, editor, picker, alerts, address box    | full    |                                                            |
| `libs/uxcommon` map                                                                   | skimmed | First part only                                            |

## 6. Not examined and limits

- Not opened: `settings/ms-sync` (compared by design with `google-sync` only), small parts of the boundaries and donations
  settings, the donor history and "get involved" parts, query builder internals, `csv-import`, the drawing code of the map, exports and files services.
- Left to other agents: datagrid and grid pages (10), companion app, server rules.
- All tests run in jsdom with replaced services. Focus, real keyboard events, the browser back cache and real timing of two
  tabs were not tried in a browser.
- A09-4 was reproduced for company and list only. A09-7 was reproduced for six of the nine places.
