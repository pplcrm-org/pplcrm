# G6 - Data in and out: imports, exports, files, sample data and small modules

Tree: commit 6cc9539ea (detached worktree). Date: 2026-12-23. All paths are relative to the repository root.

## 1. Scope and method

Scope: CSV imports of people, households, companies and tasks; the browser wizard and its parser; exports; stored files and the check before a file is deleted; sample data (install and removal); teams, person connections, notifications, bug reports, settings writes and the activity log.

Method: I read the code from the screen to the database, wrote down the invariants, and tried to disprove each suspicion with the schema, the callers, the screen, the comments, the existing tests, the help pages and the list of owner decisions. Every finding below has a test that asserts the correct behaviour and fails today on its final assertion, with a passing control in the same file. Backend tests ran against real Postgres (slot 25). Storage and mail were replaced by stubs. Nothing was sent anywhere and no existing file was changed.

New tests:

- `apps/backend/src/app/modules/demo/demo-exit-leftovers.auditG6.spec.ts` (3 tests, 2 fail)
- `apps/backend/src/app/modules/persons/services/data-in.auditG6.spec.ts` (11 tests, 6 fail)
- `apps/backend/src/app/modules/bug-reports/screenshot-owner.auditG6.spec.ts` (4 tests, 2 fail)
- `apps/frontend/src/app/experiences/imports/ui/import-wizard.auditG6.spec.ts` (5 tests, 3 fail)

## 2. Business invariants checked

| Invariant                                                                            | Where enforced                                                 | Result                                                                   |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Removing the sample data leaves nothing of the sample organization on real documents | `demo-seed.ts` `deleteDemoData`, `deleteSampleReceiptSettings` | Broken for the office of the campaign: G6-1                              |
| Removing the sample data deletes only listed rows and keeps the user's own rows      | `demo-seed.ts` manifest                                        | Holds in the cases read                                                  |
| Text in the file is stored as it was written, or the user is told                    | `csv-stream.ts`, `import-wizard.ts`                            | Broken for Windows-1252 files: G6-2                                      |
| The chosen handling of a repeated email applies to every row                         | `persons-import.stages.ts`, `persons-import.writes.ts`         | Depends on the distance between the rows: G6-3                           |
| A People export can be imported again with the same values                           | `export-tables.ts`, `persons-field-mapping.ts`                 | Broken for name and address: G6-4                                        |
| The wizard shows what the server will store                                          | `csv.worker.ts`, `import-wizard.ts`, `applyColumnMapping`      | Broken for repeated headings: G6-5                                       |
| The skipped count equals the number of refused rows                                  | import services                                                | Broken when every row is refused: G6-6                                   |
| A value that is dropped or changed is named in the reasons                           | `tasks/controller.ts`                                          | Broken for status and priority: G6-7                                     |
| Phone numbers are stored alike by the form and by an import                          | `core.schema.ts`, `persons-import.stages.ts`                   | Broken for extensions: G6-8                                              |
| Rows of one file are saved once, also after a crash                                  | `processed_row_offset` compare-and-set                         | Holds (existing tests, code)                                             |
| A file in use is never deleted                                                       | `file-references.ts`                                           | Holds for deletion; a bug report can take a file from a newsletter: G6-9 |
| One relation between two people is stored once                                       | `pc_unique_edge`                                               | Broken for a mutual relation entered from both sides: G6-10              |
| Only the owner of an import or export, or an Admin or Owner, can download it         | download routes, `canAccessImport`                             | Holds for imports (read); exports have tests                             |

## 3. Findings

### G6-1. After the demo data is removed, the tax receipts of a charity or church name the sample electoral district "Somerset"

- Severity: P1. Status: reproduced.
- Where: `apps/backend/src/app/modules/demo/demo-seed.ts:194-210` (written), `:1527` (`deleteDemoData`, never taken back); `apps/backend/src/app/modules/demo/demo-data-places.ts:540-550`; `apps/backend/src/app/modules/donations/receipts/services/receipt-lookups.service.ts:149-155`; `apps/backend/src/app/modules/donations/receipts/services/receipt-settings.service.ts:65`; `apps/backend/src/app/lib/pdf/receipt-pdf.ts:138`.
- What happens: signup writes a sample office (Ottawa, Councillor, ward Somerset) on the workspace's own office campaign when no office was declared. Removing the demo data does not take it back. A receipt for one gift copies the seat name of the gift's campaign into its fixed issuer details, and the PDF prints it as "Electoral district: Somerset" under every receipt regime, the CRA charity regime included.
- Trigger: sign up as a non-profit or a church (step 2 never asks them for an office, so the condition is always met) or skip step 2; remove the demo data; enter the receipt settings; record a gift; issue its receipt.
- Evidence: the test runs the seeding and the removal, then issues a receipt through `DonationReceiptsController`. The stored issuer details hold `electoral_district: 'Somerset'`. The control without sample data has none.
- Attempts to disprove: the only code that removes sample receipt details handles `settings` rows, not the campaign. An existing test pins that the office is filled in, none covers the removal. No regime check stands before the PDF line. A charity cannot correct it on the campaign page: `campaign-form.html:41` shows the office card only to workspaces that run elections, and `campaign-form.ts:472` does not send the office fields for others. Year-end cumulative receipts are not affected, because they use the seat of election campaigns only. Not tested: the rendered PDF text; the line was read in code.
- Reproduction: `demo-exit-leftovers.auditG6.spec.ts`, "the tax receipt of a charity does not name the sample electoral district" - `AssertionError: expected 'Somerset' to be undefined`; "the campaign does not keep the sample office" - received `jurisdiction: 'ca_municipal', office_locality: 'Ottawa', office_region: 'ON', office_title: 'Councillor', seat_name: 'Somerset'`.
- Suggested regression test: the two tests above, for all four organization types.
- Direction of repair: record in the manifest that the office was written, and on removal reset the fields that still hold the sample values. Also use the seat on a single receipt only for an election campaign, as the cumulative path does.

### G6-2. A file that Excel saved as "CSV (Comma delimited)" loses its accented letters without a warning

- Severity: P2. Status: reproduced.
- Where: `apps/backend/src/app/lib/csv-import/csv-stream.ts:114-131`; `apps/frontend/src/app/experiences/imports/ui/import-wizard.ts:411-412`, `:461`; promise in `libs/common/src/lib/help/articles/data-management.ts:37`.
- What happens: on Windows this Excel format is written in the Windows-1252 character set. Both the wizard and the server read it as UTF-8. Each accented letter becomes the replacement character and is stored that way: "José Bélanger" becomes "Jos\ufffd B\ufffdlanger". The original letter cannot be recovered from the stored value.
- Trigger: import a French or Spanish name list saved with Excel's plain CSV choice.
- Evidence: the test imports the same rows as UTF-8 (control, correct) and as Latin-1 bytes.
- Attempts to disprove: no character-set detection exists in either parser, and no row check refuses the replacement character. The code comment and the help page say that these files work. The mapping step shows two sample values, so an attentive user can notice it. Recovery: delete the import and import a "CSV UTF-8" file.
- Reproduction: `data-in.auditG6.spec.ts`, "a file that Excel saved as ..." - `AssertionError: expected [ 'Jos\ufffd B\ufffdlanger' ] to deeply equal [ 'José Bélanger' ]`.
- Direction of repair: decode strictly as UTF-8; when that fails, decode as Windows-1252 in both parsers, or refuse the file with the existing "Re-export it as CSV (UTF-8)" message.

### G6-3. Two people in one file with the same email: the second is dropped or kept depending on how far apart the rows are

- Severity: P2. Status: reproduced.
- Where: `apps/backend/src/app/modules/persons/services/persons-import.stages.ts:202-234`; `apps/backend/src/app/modules/persons/services/persons-import.writes.ts:305-347`; `apps/frontend/src/app/experiences/imports/ui/import-wizard.ts:257-260`, `import-wizard.html:276-280`.
- What happens: rows are handled 100 at a time. Within one group the later row is always dropped, also with "Merge" and "Import as new anyway". In a later group the choice of the user is followed: the person is added or the blank fields are filled. Before that, the Review step says "No duplicate emails and no email problems found in this file", because it compares only with people already in the workspace.
- Trigger: a list with a couple who share one address, with "Import as new anyway" or "Merge".
- Evidence: with 100 rows between them, Bob is added and Ann's blank last name is filled (controls). With the rows next to each other, Bob is missing and the last name stays blank.
- Attempts to disprove: the comment on the function explains why the insert cannot hold two equal emails, but assumes that rows for "Import as new anyway" had their email cleared; that is done only for people already in the database. An existing test pins the drop for the "skip" choice only. The dropped row is listed in the downloadable reasons, which is the recovery path.
- Reproduction: `data-in.auditG6.spec.ts` - `expected false to be true` ("import as new anyway"), `expected null to be 'Lee'` ("merge"); `import-wizard.auditG6.spec.ts` - `expected 'Import / export...' not to contain 'No duplicate emails'`.
- Direction of repair: apply the choice to repeated emails inside a group too, and count repeats inside the file on the Review step.

### G6-4. A People export imported again puts the full name in First name and the whole address in Street

- Severity: P2. Status: reproduced (mapping); the stored result follows from it.
- Where: `libs/uxcommon/src/components/csv-import/persons-field-mapping.ts:135` (`name: 'first_name'`) and the `address` entry; `apps/backend/src/app/modules/exports/export-tables.ts:354`; `apps/frontend/src/app/experiences/persons/ui/persons-grid.ts:102-121`; promise in `libs/common/src/lib/help/articles/data-management.ts:123`.
- What happens: with the default columns, the People grid exports `name` ("Ada Lovelace") and `address` ("Apt 4 12 Elm St, Ottawa"); first name, last name and the address parts are hidden columns and are left out. The importer preselects First name and Street line 1 for them. Last name and city stay empty. Any other file with one "Name" heading gets the same choice.
- Trigger: export People with the default columns, then import the file into a workspace that does not hold these people.
- Evidence: the real wizard with the real parser maps the export to `{ first_name: 'Ada Lovelace', street1: 'Apt 4 12 Elm St, Ottawa' }`.
- Attempts to disprove: neither the row schema nor the importer splits a name or an address. The wizard shows the choice and two sample values, but it offers no "full name" or "full address" field, so the user can only unmap the column. Importing into the same workspace with "Merge" changes no filled field. Showing the hidden columns before the export avoids the problem.
- Reproduction: `import-wizard.auditG6.spec.ts`, "are not read as a first name and a street" - `AssertionError: expected { first_name: 'Ada Lovelace', ...(1) } to not deeply equal { first_name: 'Ada Lovelace', ...(1) }`.
- Direction of repair: write the parts of the name and address next to the computed columns in an export, and split a single name column on import or leave it unmapped with an explanation.

### G6-5. With two columns of the same heading, the wizard shows and checks the last one while the server stores the first one

- Severity: P3. Status: reproduced.
- Where: `libs/uxcommon/src/components/csv-import/csv.worker.ts:162`; `apps/frontend/src/app/experiences/imports/ui/import-wizard.ts:203-216`, `:540-548`.
- What happens: the browser keeps a row by heading, so the last of two equal headings replaces the first. The server reads by position. For "Email, Email" with a blank second column the wizard finds no email at all, so it checks no duplicates and no bad addresses, and the sample values of both columns are those of the last one.
- Trigger: a file with two "Email" or two "Phone" columns, common in exports of other systems.
- Attempts to disprove: `csv-stream.spec.ts:241` pins that the server addresses such columns separately; nothing in the wizard renames or refuses a repeated heading. The stored data is correct, so only the preview and the check beforehand are wrong.
- Reproduction: `import-wizard.auditG6.spec.ts` - `expected [ { first_name: 'Amira' } ] to deeply equal [ { first_name: 'Amira', ...(1) } ]` (the missing key is `email: 'amira@example.com'`).
- Direction of repair: keep the cells of a row as a list in the wizard and read them by position.

### G6-6. An import in which every row was refused is reported as "0 imported" with no skipped count

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/persons/services/persons-import.service.ts:679-705`; same shape in `companies/controller.ts:443-456`, `households/services/households-import.service.ts` and `tasks/controller.ts`; read by `apps/backend/src/app/jobs/handlers/import.handlers.ts:217-246` and `imports-page.html:102`.
- What happens: the skipped count is written only together with a group of accepted rows. When no row is accepted, there is no group, and the final update leaves the count at 0. The history, the wizard and the summary email say 0 skipped, although each row has a stored reason.
- Trigger: a file in which each row has a value that is too long, for example a wrong column mapped to First name.
- Attempts to disprove: no later step writes the count. The history still offers "download reasons".
- Reproduction: `data-in.auditG6.spec.ts` - `expected { status: 'completed', skipped: +0 } to deeply equal { status: 'completed', skipped: 2 }`. Tested for people; the other three were read.
- Direction of repair: write the skipped count in the final update.

### G6-7. A task import turns an unknown status into "To do" and drops an unknown priority without a reason

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/tasks/controller.ts:536-549`.
- What happens: "Completed" is not one of the five statuses, so a finished task is stored as open. "Critical" is dropped. Neither is recorded, while an unreadable due date or an unknown assignee in the same function is.
- Trigger: import a task list from another product that marks tasks "Completed" or "Complete".
- Attempts to disprove: the help page lists only the due date and the assignee as recorded, so the silence is not documented as intended, nor is it mentioned as a limit. The wizard does not warn. Open tasks with a past due date then appear as overdue.
- Reproduction: `data-in.auditG6.spec.ts` - `expected [] to have a length of 1 but got +0`; the assertion before it shows the stored `status: 'todo', priority: null`.
- Direction of repair: accept the usual words (completed, complete, closed, open) and record a reason for any other value.

### G6-8. An imported phone number with an extension becomes one longer number

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/persons/services/persons-import.stages.ts:309-314`.
- What happens: only digits are kept, so "613-555-0101 ext. 22" is stored as "613555010122". The person form keeps the text as typed, and `core.schema.ts:407-412` says that a phone number may include an extension or a short remark. A number that was typed in the form, exported and imported again therefore changes.
- Attempts to disprove: no later step separates the parts, and no reason is recorded. Two numbers in one cell are joined in the same way (read, not run).
- Reproduction: `data-in.auditG6.spec.ts` - `expected '613555010122' not to be '613555010122'`.
- Direction of repair: store the trimmed text as the form does, or cut the extension off before the digits are kept.

### G6-9. Putting the same image in a bug report removes it from the newsletter that attaches it

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/bug-reports/repositories/bug-reports.repo.ts:30-41`; `apps/backend/src/app/modules/files/controller.ts:88-108`; `apps/backend/src/app/modules/files/repositories/files.repo.ts:175-195`; `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:751-797`.
- What happens: an upload without an owner reuses any stored file with the same content. The bug report then writes itself as the owner of that row. A newsletter finds its attachments by owner, so it is sent without the file and without a message.
- Trigger: attach flyer.png to a newsletter, then report "the flyer looks wrong" with the same flyer.png.
- Attempts to disprove: uploads made for a record reuse only their own row, but the bug report upload names no record. Nothing checks that the row is free before it is taken.
- Reproduction: `screenshot-owner.auditG6.spec.ts` - `AssertionError: expected undefined to deeply equal [ 'flyer.png' ]`; the control finds the attachment.
- Direction of repair: upload the screenshot with its own owner type, or change the owner only when the row has none. `bug_reports.screenshot_file_id` already links the two.

### G6-10. A mutual connection entered from both people is stored and shown twice

- Severity: P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/person-connections/controller.ts:22-35`; `apps/backend/src/app/modules/person-connections/repositories/person-connections.repo.ts` (`findExisting`, `getForPerson`).
- What happens: a mutual connection is shown on both people. The check for an existing one looks in one direction only, and so does the unique index. Adding "spouse" to Bob after it was added to Ann gives two entries on both pages; removing one leaves the other.
- Attempts to disprove: `pc_unique_edge` covers (from, to, type), so the reversed row is allowed. The code of the drawer has no check of its own.
- Reproduction: `screenshot-owner.auditG6.spec.ts` - `AssertionError: expected 2 to be 1`; the control shows that the same direction is refused.
- Direction of repair: for a mutual connection, also look for the reversed pair that is mutual.

## 4. Rejected suspicions

- Real people added at a sample address lose the address when the demo data is removed: intended, and pinned by `demo-seed.spec.ts` ("re-pointed from the demo household to the placeholder").
- A demo teammate as campaign admin could block the removal through a foreign key: `campaigns.admin_id` is always the signed-in user, no screen sets it.
- Files in use deleted with the sample data: `deleteFileRowIfUnreferenced` runs last and tests cover both cases.
- The export notification links to a missing page: the route `exports` exists.
- Deleting a team is not logged: already covered by A01-7.
- An unclosed quote makes the server refuse a file that the wizard previewed: an existing test pins the "could not be read as a CSV" failure, and the user sees the message.
- "Try again" imports the rows twice: item 36 of the repair handled the long-running case. The remaining case needs an import that fails for good after some groups were saved; I did not find an ordinary way to reach it.
- Company import adds companies that already exist: the help page describes matching for people and households only, the wizard promises none for companies, and the Duplicates page finds them afterwards.
- A first name taken from the email address: written on purpose, with a test for the web address of such a person.
- Deleting an import whose people hold cancelled receipts: the foreign key sets the person to empty and the receipt keeps its own copy of the donor.
- The retry of an import before its first saved group can store reasons twice (households, companies, tasks), and blank household rows have no reason: read only, very small, not reproduced, so not reported.

## 5. Coverage ledger

| Area                                                          | Depth   | Note                                                                            |
| ------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------- |
| Import controller, intake, job handler, deletion of an import | full    |                                                                                 |
| People import                                                 | full    |                                                                                 |
| Household import                                              | full    |                                                                                 |
| Company import                                                | full    |                                                                                 |
| Task import                                                   | full    |                                                                                 |
| CSV parsers and header mapping                                | full    |                                                                                 |
| Import wizard                                                 | full    | logic; the first steps of the template were skimmed                             |
| Import history page                                           | partial | status column only                                                              |
| Exports: tables, controller, job, browser export              | full    | code read; the export job was not run                                           |
| Download routes                                               | partial | import route read, export route through its tests                               |
| Files module, file references, storage service                | partial | all read except the file download route                                         |
| Sample data: removal                                          | full    |                                                                                 |
| Sample data: seeding                                          | partial | start of the seeder, office, users, households                                  |
| Teams, person connections, bug reports, notifications         | full    |                                                                                 |
| Settings writes                                               | partial | controller and repositories; not the services for domains, senders and API keys |
| Activity log                                                  | full    |                                                                                 |
| Tasks other than import                                       | partial | comments, subtasks and attachments read; board queries skimmed                  |

## 6. Not examined and limits

- No browser run and no real Excel file. The Windows-1252 file was made with Latin-1 bytes, which are the same for these letters.
- The PDF of G6-1 was not rendered; the test checks the stored issuer details that the PDF prints.
- G6-4 was tested up to the mapped row, not up to the database.
- Not examined: what happens to drafts, forms and automations of the user that name a sample list or team after the removal; `demo.handlers.ts` in detail; retention jobs for import and export files (existing tests only); behaviour with very large files.
