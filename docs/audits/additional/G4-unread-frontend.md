# G4: frontend and shared UI code that nobody had opened

Date: 2026-12-23. Code: detached worktree at 6cc9539ea (the version in production).

## 1. Scope and method

Scope: the files below `apps/frontend` and `libs/uxcommon` in the list of unopened files that contain logic or a template with conditions. Files that are only text, icons or type lists were skipped.

Method: I read the files (with style classes and imports removed for reading), wrote down what each page promises, followed the promise to the server where the page depends on it, and tried to disprove each suspicion. Every finding below has a specification that fails today on its final assertion. Each has a passing control in the same file. The specifications are not part of the code to keep as they are: they are named `*.auditG4.spec.ts` and stand beside the source.

Checked against: the 116 existing findings, the repair report (sections 1, 5 and 6), and the `REVIEW*.md` files. None of the ten findings is listed there. Two are close to a listed note, and this is said in the finding.

No server, browser, network or real provider was used. No existing file was changed.

## 2. Business invariants checked

| Invariant                                                                                | Where enforced                                           | Result                                                              |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| A refused save leaves the control in its stored state                                    | users pages, volunteer access, donation periods, modules | Holds, except modules (G4-6)                                        |
| The result of a provider sign-in that a page announces is the result of the last attempt | ms-sync and google-sync settings, both callback routes   | Broken (G4-3)                                                       |
| Text that a user types is shown as typed                                                 | task page, task and email comments                       | Holds for comments, broken for the description of a new task (G4-1) |
| A video that the editor accepts is shown to readers                                      | rich text editor, sanitizing pipe                        | Broken for addresses other than the two recognised forms (G4-7)     |
| A report figure measures what its title says                                             | field report                                             | Broken for "When doors answer" (G4-2)                               |
| Two pages about the same turf say the same                                               | canvassing page, turf page                               | Broken for turfs cut from Everyone (G4-4)                           |
| A value that no longer applies to the chosen level of government is not stored           | boundary maps form                                       | Holds for the chamber, broken for the region (G4-5)                 |
| Different list rules read differently                                                    | Lists page                                               | Broken for a group inside a group (G4-8)                            |
| A stored person is named correctly everywhere                                            | inbox list, person panel                                 | Broken for a person without a first name (G4-9)                     |
| A reshaped boundary area is saved before the map is left                                 | boundaries page state                                    | Holds                                                               |
| An answer about a map that is no longer open is ignored                                  | boundaries page state                                    | Holds                                                               |
| A second valid tax receipt for one gift cannot be made with Reissue                      | receipt cancellation service                             | Holds                                                               |
| Import columns are read by the server as mapped on the screen                            | import wizard, server import                             | Holds (the mapping is sent by position)                             |
| Column width, order, pinning and visibility survive a reload                             | datagrid                                                 | Holds                                                               |
| Two pages do not share one cached page                                                   | route reuse strategy                                     | Holds                                                               |
| A go-live step is "done" only from real account state                                    | go-live service                                          | Holds                                                               |
| Leaving a page with typed changes asks first                                             | newsletter editor, settings, lists                       | Holds, apart from known A09 findings                                |

## 3. Findings

### G4-1 The task page joins the lines of a description typed on the New task page, and removes text between angle brackets

- Severity: P2. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/tasks/ui/task-add.html:52-58` (plain text box), `task-add.ts:210` (stored as typed), `task-view.html:101-105` (shown as HTML).
- What happens: The New task page has a plain text box with several lines. The text is stored as typed. The task page shows the stored text as HTML. HTML ignores line breaks, so a list of three instructions on three lines is shown as one line. Text between angle brackets is read as an unknown element and removed: "Reply to Ann Lee <ann@example.org> before Friday" is shown as "Reply to Ann Lee before Friday". The stored text is still complete at that point. When somebody opens the description in the editor and saves it, the editor's version replaces it.
- Trigger: Tasks, New task, type a description with more than one line or with an address in angle brackets, Create task, open the task.
- Evidence: `[innerHTML]="(t.details || defaultDetails) | sanitizeHtml"` in a box with the classes `prose max-w-none ...`, without a class that keeps line breaks. The comments on the same page do this correctly: `mentionify` escapes the text and turns line breaks into `<br>`.
- Attempts to disprove: No conversion in `toPayload()`, in `TasksService.add` or in the backend `addTask` (`modules/tasks/controller.ts:121` stores `payload.details`). `task-details-line.ts` says that older descriptions are plain text and handles them for the list and the board, so plain text is a known form; only the task page does not handle it. Imported tasks are plain text as well.
- Reproduction: `apps/frontend/src/app/experiences/tasks/ui/task-plain-description.auditG4.spec.ts`. "expected 1 to be 3" and "expected 'Reply to Ann Lee before Friday' to contain 'ann@example.org'". Control: a description written with the editor keeps its three lines.
- Suggested regression test: the same.
- Suggested direction of repair: use the rich text editor on the New task page, or convert plain text to escaped HTML with line breaks when it is stored; also convert it at import.

### G4-2 "When doors answer" shows when volunteers knocked, not when doors answered

- Severity: P2. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/canvassing/ui/canvassing-page.html:510-526`, `canvassing-page.ts:795-799`.
- What happens: The height of each bar is the number of knocks in that hour (`h.attempts`). The number of answers in that hour (`h.conversations`) arrives with the report and is not used. If a campaign knocks on 40 doors at 2 pm and 2 answer, and on 20 doors at 7 pm and 15 answer, the highest bar is 2 pm. The sentence below the chart, "Evenings answer best. Schedule shifts 4–8 pm when you can.", is fixed text and is shown for any data.
- Trigger: Canvassing, Field report, any range with knocks at different hours.
- Evidence: `[style.height.%]="barPct(h.attempts, maxByHour())"`. The server fills `byHour` with `conversations` and `attempts` (`modules/canvassing/repositories/turf-knocks.repo.ts:720-724`) and its comment names the chart.
- Attempts to disprove: No label on the chart or the tooltip says that knocks are counted; the tooltip shows a bare number. The Help Center does not describe it as a count of knocks. The repair report has one note about this chart (deliveries were counted among the attempts); that was corrected, and the note does not mention that answers are not shown.
- Reproduction: `apps/frontend/src/app/experiences/canvassing/ui/hour-chart.auditG4.spec.ts`. "expected '2pm' to match /7/". Control: when the evening has most knocks and most answers, the highest bar is the evening.
- Suggested regression test: the same.
- Suggested direction of repair: draw the share of knocks that were answered per hour, show both numbers in the tooltip, and show the advice only when the data supports it.

### G4-3 A cancelled or refused mailbox sign-in is announced as "account connected"

- Severity: P3. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/settings/ms-sync/ms-sync-settings.ts:64-90`, the same lines of `google-sync/google-sync-settings.ts`, `apps/backend/src/app/modules/ms-sync/ms-callback.route.ts:49-53,89`, `google-sync/google-callback.route.ts:48-52,88`.
- What happens: `connect()` sends the current address, including its parameters, as the address to return to. The callback adds its result to it. Nothing removes the result of an earlier attempt. After one successful connection the address holds `ms_connected=1`. If the next attempt is cancelled or refused, the address holds `ms_connected=1&ms_error=access_denied`. The page tests for `ms_connected` first, shows "Microsoft account connected." and never shows the reason of the refusal. The status below says that the mailbox is not connected.
- Trigger: Workspace, Email sync: connect a mailbox, stay on the page, Disconnect, Connect again, press Cancel at Google or Microsoft.
- Evidence: the code above. With two failed attempts, `params.get('ms_error')` returns the first error, not the last.
- Attempts to disprove: No `replaceUrl`, `history.replaceState` or removal of the parameters exists in the settings pages. The callback keeps the parameters of the return address (`sep()` chooses `&` when there are some). REVIEW8.md TST-2 notes that the parameters stay in the address; it does not mention the false message.
- Reproduction: `apps/frontend/src/app/experiences/settings/mailbox-connect-result.auditG4.spec.ts` (both providers). Received `announcedConnected: ["Microsoft account connected."], errorShown: false`. Control: with the error alone, the error is shown.
- Suggested regression test: the same.
- Suggested direction of repair: remove the result parameters from the address after reading them, and send a return address without them.

### G4-4 The page of a turf cut from "Everyone" says "Built by hand" and refuses the refresh that the Canvassing page offers

- Severity: P3. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/canvassing/ui/turf-detail-page.html:58-70,117,378`, `turf-detail-page.ts:453-460`, `apps/backend/src/app/modules/canvassing/services/turf-reads.service.ts:121-135` (the answer has no `target_doors`).
- What happens: A turf cut from the choice "Everyone" has no list and a target number of doors. The Canvassing page recognises it ("Cut from Everyone — the whole workspace") and offers "Refresh doors — Everyone universe". The turf's own page says "Cut from list: Built by hand", and its refresh item is switched off with the text "This turf was built by hand, so there is no list to re-read."
- Trigger: Canvassing, Cut new turfs, Everyone, cut, open one of the turfs.
- Evidence: the turf page tests only `d.list_name`. `canvassing-page.ts:684-686` tests `list_name != null || target_doors != null`. The server accepts the refresh (`turf-cutting.service.ts:365-367`). The Help Center says that turfs created from Everyone can be refreshed.
- Attempts to disprove: The page cannot know the difference, because the server does not send `target_doors` with the turf. Repair 312 corrected the same wrong sentence for delivery outings only.
- Reproduction: `apps/frontend/src/app/experiences/canvassing/ui/everyone-turf.auditG4.spec.ts`. Received `refreshOff: true, builtByHand: true`. Control: a turf cut from a list can be refreshed. Limit: the specification gives the page `target_doors`, which the server must first send.
- Suggested regression test: the same, and one for the server answer.
- Suggested direction of repair: send `target_doors` with the turf and use the shared `turfUniverseLine()` and the rule of the Canvassing page.

### G4-5 A boundary map can be stored with a province of the other country, and is then never used for turfs

- Severity: P3. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/settings/boundaries/boundaries-settings.state.ts:462-484` (line 477), used by `parts/boundaries-draw-new-view.ts` and `parts/boundaries-upload-view.ts`.
- What happens: The form asks for a level of government and for a province or state. If the user chooses a Canadian level and "Ontario", and then changes the level to a United States one, the list shows the states with nothing chosen, but the form still holds "ON". The new map is stored as a United States map with region ON. Turf cutting looks for a map without a region or with the region of the campaign, so it never finds this map. There is no screen to correct the region: the map must be deleted and made again.
- Trigger: Workspace, Boundaries, Draw a map or Upload GeoJSON: choose "Provincial", choose "Ontario", correct the level to a United States one, create.
- Evidence: `region: spec.country && value.region ? value.region : null` tests that the level has a country, not that the region belongs to it. The chamber is dropped correctly two lines below. The server schema accepts any text up to 10 characters (`boundaries.schema.ts:235`). `turf-boundary.ts:171-175` compares the region.
- Attempts to disprove: No effect resets the region when the level changes. The select shows an empty value, so the user sees nothing wrong. After saving, the list shows "ON" in the second line, which a careful user could notice.
- Reproduction: `apps/frontend/src/app/experiences/settings/boundaries/boundary-region-kept.auditG4.spec.ts`. Expected `"region": null`, received `"region": "ON"`. Control: the province is stored on a Canadian map.
- Suggested regression test: the same.
- Suggested direction of repair: store the region only when `regionsForCountry(spec.country)` contains it, and check this on the server too.

### G4-6 Modules: after a refused save the switch shows the position that was not saved

- Severity: P3. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/settings/modules/modules-settings.html:67-75`, `modules-settings.ts` (`toggleModule`, `persist`).
- What happens: When the save fails, the page shows an error, but the switch stays in the new position. The line beside it still says "On · you turned this on". The next click moves the switch back on the screen and sends "off" to the server, the opposite of what the switch then shows.
- Trigger: Workspace, Modules, click a switch while the connection fails or the server refuses.
- Evidence: `[checked]="isEnabled(id)"` does not change when the save fails, so Angular does not write the value again. `donations-periods-card.ts` and the users page put the control back by hand for this reason.
- Attempts to disprove: `OrgModeService.save` does not change the stored state before the answer, so no change occurs that would make Angular write the value.
- Reproduction: `apps/frontend/src/app/experiences/settings/modules/modules-settings-refused.auditG4.spec.ts`. Expected `checked: true`, received `checked: false` with `note: true`. Control: after a successful save the switch and the line agree.
- Suggested regression test: the same.
- Suggested direction of repair: set the checkbox back to `isEnabled(id)` when `persist` fails, as the other pages do.

### G4-7 A video that the task description editor accepts disappears after "Save description"

- Severity: P3. Status: reproduced.
- Location: `libs/uxcommon/src/components/rich-text-editor/rich-text-extensions.ts:199-209`, `rich-text-editor.ts:100` (the message), `libs/uxcommon/src/pipes/sanitize-html.pipe.ts:11`, `apps/frontend/src/app/experiences/tasks/ui/task-view.html:104`.
- What happens: The Video button accepts any http or https address, and its error text invites "another https:// address that can be embedded". The editor shows the player. The task page removes every player whose address does not start with the YouTube or Vimeo player address. So a YouTube Shorts or Live address, or another provider, is visible while editing and missing after saving, without a message.
- Trigger: Tasks, open a task, edit the description, Video, paste a YouTube Shorts address, Save description.
- Evidence: `videoEmbedUrl` changes only `youtube.com/watch`, `youtu.be` and `vimeo.com/<number>` addresses and returns any other address as given.
- Attempts to disprove: The pipe is strict on purpose (security), so the fault is the acceptance. The email composer uses the same editor, but mail has its own treatment; I did not count it.
- Reproduction: `libs/uxcommon/src/pipes/video-embed.auditG4.spec.ts`. "expected 'removed' not to be 'removed'" for three addresses. Control: a YouTube watch address is shown.
- Suggested regression test: the same.
- Suggested direction of repair: accept Shorts and Live addresses by changing them to the player address, and refuse every address that the pipe would remove.

### G4-8 The Lists page describes two different rule sets with the same sentence

- Severity: P3. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/lists/services/list-definition.ts:56-75`.
- What happens: The Definition column writes a group inside a group without brackets. "(City is Ottawa or City is Toronto) and Last name is Smith" and "City is Ottawa or (City is Toronto and Last name is Smith)" both read "City equals 'Ottawa' or City equals 'Toronto' and Last name equals 'Smith'". The first list holds only people named Smith. The second holds everybody in Ottawa.
- Trigger: Lists, New smart list, use "+ Group" with the other conjunction, save, read the Definition column.
- Evidence: `describeNode` returns `describeGroup(node)` for a nested group, and `describeGroup` joins the parts without brackets. The summary inside the rule builder (`query-builder.ts`, `summarizeGroup`) does write brackets.
- Attempts to disprove: Nested groups are offered in the rule builder and saved. The sentence is the only description on that page.
- Reproduction: `apps/frontend/src/app/experiences/lists/services/list-definition-groups.auditG4.spec.ts`. "expected 'City equals \'Ottawa\' or City equals…' not to be 'City equals \'Ottawa\' or City equals…'". Control: two flat rule sets read differently.
- Suggested regression test: the same.
- Suggested direction of repair: put brackets around a nested group that has more than one part.

### G4-9 The inbox shows "null Smith" for a sender who is stored with a last name only

- Severity: P3. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/emails/ui/email-list/email-list.html:54-55`.
- What happens: The sender's name is built as first name + space + last name when one of the two exists. Without a first name the row reads "null Smith".
- Trigger: a connected app (Zapier or the API) adds a person with an email address and a last name and no first name. That person writes to the connected mailbox; open the inbox.
- Evidence: `(email.sender_first_name + ' ' + (email.sender_last_name || ''))`. The missing last name is handled, the missing first name is not. The first name is optional in the API (`zapier-inbound.route.ts:52`), the column can be empty, and the inbox query returns it as it is (`email.repo.ts:168`).
- Attempts to disprove: The person form stores an empty text, which is shown correctly. The import takes a first name from the email address, and a donor's one-word name is stored as the first name. So only people added in another way are affected, which makes this rare. The store passes the value on unchanged as null.
- Reproduction: `apps/frontend/src/app/experiences/emails/ui/email-list/sender-name.auditG4.spec.ts`. "expected 'null Smith' to be 'Smith'". Controls: both names, and first name only.
- Suggested regression test: the same.
- Suggested direction of repair: join the names that exist, as `email-person-rail.ts` does.

### G4-10 "Last inbound" beside an email is the date of the opened email, not of the person's last email

- Severity: P3. Status: reproduced.
- Location: `apps/frontend/src/app/experiences/emails/ui/email-person-rail/email-person-rail.html:68-72`.
- What happens: The panel about the person says "Last inbound 2 months ago" when an old email is open, although the same person wrote yesterday. An organizer can conclude that nobody has heard from this person for two months.
- Trigger: Inbox, open an older email of a person who has written again since.
- Evidence: `Last inbound {{ email()!.date_sent | timeAgo }}`; `email()` is the selected email.
- Attempts to disprove: The header answer of the server has no date of the last email of the person, so the panel has no other source. The text stands in the block about the person, below the person's address.
- Reproduction: `apps/frontend/src/app/experiences/emails/ui/email-person-rail/last-inbound.auditG4.spec.ts`. "expected '2 months ago' to be 'yesterday'". Control: it is right while the newest email is open.
- Suggested regression test: the same, with the new source of the date.
- Suggested direction of repair: call the line "This email: 2 months ago", or have the server send the date of the last email from this person.

## 4. Rejected suspicions

- "Reissue" on a receipt that was already replaced makes a second valid tax receipt: refused by the server inside the transaction, with the number of the live receipt. The button is offered although it always fails there; no wrong record results.
- Donor page, yard sign: a declined request does not block a new one. A delivered one hides the button. The server query keeps delivered requests on purpose.
- Donor page, new card: if the confirmation fails for a moment, the donor must enter the card again. The old card stays in use and the page shows an error.
- Address search leaves an old apartment or postal code in the household form: all fields are replaced.
- Campaign dates one day early in Settings: the server sends a date without a time as text; the general question of zones is A14-13.
- Two grids of the list form share one stored layout: only one of them is on screen, and their columns differ.
- Large CSV with a stray quote: the preview then has fewer rows. It has none only when the stray quote is in the first data row. The server reads the file itself.
- Two CSV columns with one name: the mapping is sent by position, so the import is right. Only the preview shows the second column twice.
- Mailbox settings stay on "Loading connection status" when the campaigns cannot be read: the same class as A09-5 and A15-4.
- `{UnsubscribeUrl}` typed as a link gives an empty link: the field is not offered to users anywhere.
- Boundary map: a pending reshape is lost on leaving, on "Done editing", on selecting another area or on deleting: each path saves first, or drops it for a deleted map only.
- Two quick reshapes of two parts of one area can overwrite each other when the first save is slower than the pause: possible in theory, needs an area with several parts and a slow answer; not reproduced.
- Upload of a second boundary file keeps the name of the first in "Map name": visible and editable before saving.
- The Forms page service that counts only standard forms: not used by any page.
- Selects with a bound value and a list that loads later: all of them start on the first option, or mark the option as selected.
- Go-live page: refused plan, failed first request, skipped sending step, order of steps: consistent with the server rules.
- Sign-in, password reset, confirm subscription, verify email, verify sender, cancel deletion, resume account and the password dialog: each separates a temporary failure from a dead link, and offers a retry where one helps.
- Column pinning, header reorder, hide, reset and keyboard in the datagrid; key collisions in the route cache; sidebar toggle running twice: checked in the code, correct or not offered.
- Duplicates pages (step back after the last group, failed merge, dismissed group) and users pages (refused role or campaign change): correct.
- Print of an email and of a walk map: correct for the cases read.

## 5. Coverage ledger

| Area / file / flow                                                                             | Depth   | Note                                                 |
| ---------------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------- |
| Datagrid: controllers, directives, services, templates                                         | full    | read; no new finding                                 |
| Route reuse, routing, sidebar, navbar, command palette, tour                                   | full    | read                                                 |
| libs/uxcommon: editor, CSV worker, pipes, field mapping, small components                      | full    | G4-7                                                 |
| Import wizard, imports page, import service and watch                                          | full    | server stream parser read for the comparison         |
| Visual newsletter editor, block helpers, content step, image upload                            | full    | server renderer read for the comparison              |
| Settings: domains, donations, mailbox sync, passkey, session, storage, campaigns, modules      | full    | G4-3, G4-6                                           |
| Settings: boundaries (state, all views, geometry helpers, service)                             | full    | G4-5; map component behaviour not run                |
| Duplicates, users, volunteer access                                                            | full    |                                                      |
| Donor pages, donation view, receipts page, pledges grid                                        | full    | server reissue, card and yard-sign code read         |
| Go-live page and service                                                                       | full    |                                                      |
| Query builder, list definition, list consumers                                                 | full    | G4-8                                                 |
| Services of tasks, teams, campaigns, workflows, canvassing, forms, dashboard, demo, events     | full    | mostly direct calls                                  |
| Canvassing templates, turf words, print page                                                   | full    | G4-2, G4-4; component classes read only where needed |
| Inbox templates, printer, folder list, person panel                                            | full    | G4-9, G4-10; stores read only where needed           |
| Auth pages                                                                                     | full    | sign-in page class not read again                    |
| Tasks: new task, board; task page                                                              | partial | G4-1; board class read only where needed             |
| Help pages, tags helpers, connection card, standing draft, company page, report-a-bug template | full    | text and layout, no finding                          |
| Browser behaviour (layout, drag, touch, focus)                                                 | none    | jsdom only                                           |

## 6. Not examined and limits

- Nothing was checked in a real browser. Statements about line breaks rest on the HTML and the class names.
- Google Maps drawing was not run; the map component shows a placeholder in tests.
- The files `index.html`, `map-types.ts`, `keyboard-shortcuts-help` and `duplicates` summaries hold text or types and were only looked at.
- Pages that other specialists had already opened were read only where a file of this scope depends on them.
- For G4-4 the server answer was read, not tested. No backend specification was run by this investigator.
