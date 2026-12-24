# Audit 10: grid pages (pc-datagrid), selection, filters and bulk actions

Commit examined: 6cc9539ea. Report date: 2026-12-23.

## 1. Scope and method

Scope: `apps/frontend/src/app/shared/components/datagrid/**`, every page that uses it, the hand-over of the record order to the detail pages, and the backend list, count, id-list and export code behind these pages.

Pages that use `pc-datagrid`: People, Households, Companies, Donations, Events, Shifts, Lists, and the two preview tables of the list form. Tasks, Teams, Forms, Newsletters, Users, Tags and the canvassing Requests tab have their own tables; their list queries were read. Row selection exists only on People, Households and Companies, so bulk actions exist only there.

Method: the rules in section 2 were written first. The code was then read from the page to the database query and back. Each suspicion was checked against the existing guards and tests, and then with a new test where possible. Backend tests ran against a real Postgres database.

New tests (no existing file was changed):

| File                                                                                        | Tests | Failing | Purpose                                                                                            |
| ------------------------------------------------------------------------------------------- | ----- | ------- | -------------------------------------------------------------------------------------------------- |
| `apps/backend/src/app/modules/persons/grid-filter-combinations.audit10.spec.ts`             | 11    | 9       | A10-1, A10-5                                                                                       |
| `apps/frontend/src/app/shared/components/datagrid/datagrid.filter-state.audit10.spec.ts`    | 9     | 6       | A10-2, A10-3, A10-4, A10-7                                                                         |
| `apps/backend/src/app/modules/donations/repositories/donations-date-filter.audit10.spec.ts` | 3     | 2       | A10-6                                                                                              |
| `apps/backend/src/app/jobs/handlers/export-all-households.audit10.spec.ts`                  | 2     | 1       | A10-9                                                                                              |
| `apps/backend/src/app/modules/exports/grid-lists-agree.audit10.spec.ts`                     | 11    | 0       | Shows that counts, rows, sorts and filters agree on Companies, Donations, Events, Shifts and Lists |

## 2. Business invariants checked

| Invariant                                                                               | Where enforced                                                | Result                                                                                                                            |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| The count equals the number of rows the same filters return                             | One shared condition builder per list query                   | Holds (tested for Companies, Donations, Events, Shifts, Lists; People and Households by the new combination tests and by reading) |
| Paging gives every row once                                                             | Sort plus `id` as last sort term; `lib/paging.ts`             | Holds (tested in both directions for every sortable column of five pages)                                                         |
| Two filters used together return the rows that satisfy both                             | `persons-grid-query.repo.ts`, `households-grid-query.repo.ts` | Broken for the Tags and Issues pills: A10-1                                                                                       |
| The filter in force is the filter shown on screen                                       | `grid-advanced-filter.service.ts`, `datagrid.ts`              | Broken after Cancel in the query builder: A10-2                                                                                   |
| Every offered sort sorts                                                                | Sort resolvers of each query                                  | Broken for "In your seat" and "Receipt": A10-5                                                                                    |
| Every offered filter operator can match                                                 | `grid-filter-fields.ts` and the query maps                    | Broken for the donation date: A10-6                                                                                               |
| "Select all matching" holds exactly the matching ids, or says that it stopped at 50,000 | `getMatchingIds`, `selectAllMatching`                         | Holds, except for the state left by A10-2                                                                                         |
| A bulk action acts only on selected rows of this workspace and campaign                 | Controllers and repositories                                  | Holds                                                                                                                             |
| A success message means that the action happened                                        | Grid controllers                                              | Broken for tags on Companies: A10-3                                                                                               |
| An export has the rows the page shows                                                   | `export.handlers.ts`                                          | Holds with filters; one extra row in the unfiltered Households export: A10-9                                                      |
| Another workspace's or campaign's rows never appear                                     | `tenant_id` conditions, row-level security, campaign pin      | Holds (tested)                                                                                                                    |
| `%`, `_`, `'` and `\` in a filter are compared as typed                                 | `typedPattern()`                                              | Holds (tested)                                                                                                                    |
| An answer that arrives late does not replace a newer one                                | Load sequence number in the fetch controller                  | Holds                                                                                                                             |
| An inline edit that fails returns to the old value; undo restores the old value         | Editing controller, undo manager                              | Holds                                                                                                                             |

## 3. Findings

### A10-1. People and Households: the Tags filter and the Issues filter together always return nothing

- **Severity:** P2. **Status:** reproduced. **Known before:** no.
- **Where:** `apps/backend/src/app/modules/persons/repositories/persons-grid-query.repo.ts:314-315`, `:373-397`; `apps/backend/src/app/modules/households/repositories/households-grid-query.repo.ts:271-272`, `:313-337`.
- **What happens:** Both conditions are put on the same joined tag row: its type must be `tag` and also `issue`. No row can be both. The same happens with the Tags pill and an Issues column filter, and with the Tags pill and a Tags column filter for another tag. On People it also happens with the Tags pill and a search text that matches only another tag of the person.
- **Trigger:** On People, choose the tag "donor" in the Tags filter and the issue "roads" in the Issues filter. The page says that nothing matches although people have both. "Select all", export and the previous/next order use the same condition and are empty too.
- **Evidence:** Tests in `grid-filter-combinations.audit10.spec.ts`. Failure: `AssertionError: expected [] to deeply equal [ +0 ]`.
- **Attempts to disprove:** Each filter alone works, and both as column filters work (control tests pass), because that one combination already has separate lookups. No other code splits the two pills. The accepted decision that a person found by one tag is shown without their other tags concerns the display, not which people are found.
- **Suggested regression test:** the seven failing filter tests of that file.
- **Suggested repair:** Apply each tag condition as its own `EXISTS` lookup, as the branch for two column filters does.
- **Way around it:** Use two column filters or the query builder.

### A10-2. Cancel in the advanced query builder does not cancel

- **Severity:** P2. **Status:** reproduced. **Known before:** no.
- **Where:** `apps/frontend/src/app/shared/components/datagrid/datagrid.ts:893-895`; `datagrid.html:779-825` (Cancel at 814, close at 782); `services/grid-advanced-filter.service.ts:40-42`.
- **What happens:** The builder edits the filter in force directly. Cancel and the close button only hide the window. A rule that was typed and cancelled is shown as "Advanced query" and is used by the next page, export, "Select all" and record order, while the rows on screen are still the old ones. In the other direction, removing an applied rule and pressing Cancel drops the filter. "Select all" followed by Delete or Add tag then covers rows that the user had filtered out.
- **Trigger:** Open the query builder, change a rule, press Cancel, then go to the next page or press "Select all".
- **Evidence:** Tests in `datagrid.filter-state.audit10.spec.ts`, describe "the advanced query builder". Failures: `expected { kind: 'group', id: 'root', …(2) } to be undefined`; `expected [ 'Advanced query' ] to deeply equal []`; `expected undefined to be defined`.
- **Attempts to disprove:** Looked for a copy taken on opening or put back on closing: there is none. The control test (Apply) passes. The number of selected rows is shown before a bulk delete, which reduces the danger but does not say that the filter changed.
- **Suggested regression test:** the three failing tests.
- **Suggested repair:** Edit a copy in the window and store it only on Apply.

### A10-3. Companies: bulk "Add tag" reports success and does nothing

- **Severity:** P2. **Status:** reproduced. **Known before:** no.
- **Where:** `apps/frontend/src/app/shared/components/datagrid/ui/datagrid-bulk-bar.html:27`; `controllers/tag-cell.controller.ts:39-53`; `apps/frontend/src/app/experiences/companies/services/companies-service.ts:18-20`; `apps/frontend/src/app/services/api/abstract-api.service.ts:95-99`.
- **What happens:** The button is shown on every page with selection. For companies the service method returns at once without a request. The page then says "Added vip to 3 companies." Companies cannot have tags; there is no table for them.
- **Trigger:** Tick companies, press "Add tag", type a name, press Add.
- **Evidence:** Test '"Add tag" does not claim success on a page whose records cannot have tags (Companies)'. Failure: `expected [ 'Added vip to 1 row.' ] to deeply equal []`.
- **Attempts to disprove:** Selection is on for the Companies page and no setting hides the button. The Companies page has no tag column, filter or backend call.
- **Suggested regression test:** the failing test.
- **Suggested repair:** Hide the button on pages whose records have no tags, and do not give those services a method that succeeds without doing anything.

### A10-4. A search with no match says that no records exist

- **Severity:** P3. **Status:** reproduced. **Known before:** no.
- **Where:** `apps/frontend/src/app/shared/components/datagrid/datagrid.ts:249-256`, `:266-281`; `datagrid.html:641`, `:660`.
- **What happens:** The page shows the text for an empty workspace ("No people yet" with a button to add the first person) instead of "No results match your filters" with "Clear all filters". The check for active filters leaves out the search text, and also the list filter.
- **Trigger:** On People, search for a name that does not exist.
- **Evidence:** Test 'a search that matches nothing says that nothing matches, not that nothing exists'. Failure: `expected 'Filters Advanced filter Advanced quer…' not to contain 'Nothing here yet'`.
- **Attempts to disprove:** The control test with a tag filter shows the right text. A wider check that includes the search exists in the same file but is not used here.
- **Suggested regression test:** the failing test.
- **Suggested repair:** Include the search and the list filter in the check for both messages.

### A10-5. Sorting by "In your seat" and by "Receipt" shows an arrow but sorts nothing

- **Severity:** P3. **Status:** reproduced for "In your seat"; code-confirmed for "Receipt". **Known before:** no.
- **Where:** `persons-grid-query.repo.ts:67`, `:139-148`; `households-grid-query.repo.ts:83-91`, `:131-137`; `apps/frontend/src/app/experiences/persons/ui/persons-grid.ts:199`; `apps/frontend/src/app/experiences/households/ui/households-grid.ts:226`; `apps/frontend/src/app/experiences/donations/ui/donations-grid.ts:198`; `apps/backend/src/app/modules/donations/repositories/donations.repo.ts:282`, `:361`; `datagrid.ts:1793-1795`.
- **What happens:** The grid makes every column sortable. The server ignores a sort it does not know, so the rows stay in their default order under a sort arrow. A comment on the "In your seat" column says that the column is there to sort own doors to the top.
- **Trigger:** Show the column "In your seat" on Households and press its heading; or press "Receipt" on Donations.
- **Evidence:** Test 'a sort on "In your seat" brings the rows with the same answer together' (People and Households). Failure: `expected [ 'other', 'in', 'other', 'in' ] to deeply equal [ 'in', 'in', 'other', 'other' ]`. The donations code says that sorting by receipt status is not supported.
- **Attempts to disprove:** Every other sortable column of the five smaller pages was tested and sorts. There is no sort in the browser that would do it instead.
- **Suggested regression test:** the failing test, and one test that compares each page's sortable columns with the server's list.
- **Suggested repair:** Add `seat_status` to the sort lists. Let a column say that it cannot be sorted, and use that for "Receipt".

### A10-6. Donations: the Date filter compares UTC text and offers operators that never match

- **Severity:** P3. **Status:** reproduced with a UTC database session. **Known before:** no.
- **Where:** `apps/backend/src/app/modules/donations/repositories/donations.repo.ts:55-61`; `libs/common/src/lib/grid-filter-fields.ts:172`; `apps/frontend/src/app/experiences/donations/ui/donations-grid.ts:249-257`.
- **What happens:** The filter compares the database's text of the time, for example `2026-08-01 01:30:00+00`. A gift made in Toronto on July 31 at 9:30 pm is shown as July 31 but is not found by "contains 2026-07". "Equals" and "ends with" a date are offered and can never match. The text shown in the column ("Jul 31, 2026") finds nothing.
- **Trigger:** On Donations, filter the Date column.
- **Evidence:** Tests in `donations-date-filter.audit10.spec.ts`. Failures: `expected [ '1' ] to deeply equal [ '1', '2' ]`; `expected [] to include '1'`.
- **Attempts to disprove:** No code sets a time zone on the database connection. The tests set the session to UTC; that production uses UTC, the server default, was not verified. The "equals" fault does not depend on the time zone.
- **Suggested regression test:** the two failing tests.
- **Suggested repair:** Give the column a date filter (on, before, after) that uses the workspace time zone.

### A10-7. Merge of two rows ticked on different pages asks about "Record #1"

- **Severity:** P3. **Status:** reproduced. **Known before:** no.
- **Where:** `apps/frontend/src/app/shared/components/datagrid/controllers/bulk-actions.controller.ts:45-58`, `:78-79`, `:100-101`.
- **What happens:** For a row that is not on the current page the grid holds only the id. The question which record to keep then shows "Record #1" instead of the name. A merge cannot be reversed, and the user cannot see which person is meant.
- **Trigger:** Tick a person on page 1, go to page 2, tick another, press Merge.
- **Evidence:** Test 'by name, for two rows of different pages'. Failure: `expected 'Record #1 (Keep this, merge the other…' to contain 'row 1 (Keep'`.
- **Attempts to disprove:** The control test with two rows of one page shows names. The merge itself uses the right ids.
- **Suggested regression test:** the failing test.
- **Suggested repair:** Read the missing record before asking, or keep the name with the ticked id.

### A10-8. List form: the household preview has an empty "People" column

- **Severity:** P3. **Status:** code-confirmed. **Known before:** no.
- **Where:** `apps/frontend/src/app/experiences/lists/ui/list-form.ts:184` and `:170`; `households-grid-query.repo.ts:468-469`, `:131-137`.
- **What happens:** The column reads `people_count`; the server sends `persons_count`. The column is always empty. The "Address" heading of the same table sends a sort on `address`, which the server ignores.
- **Trigger:** Create or edit a list of households and look at the preview.
- **Evidence:** `people_count` appears nowhere else in the list pages, and no code renames the field.
- **Attempts to disprove:** Searched the households service and the data service for a conversion; there is none.
- **Reproduction:** none; read from the code.
- **Suggested regression test:** Render the preview with one row from the real response shape and expect the number.
- **Suggested repair:** Use `persons_count`, and the `household` column name for the address.

### A10-9. The unfiltered export of all households has one extra, empty row

- **Severity:** P3. **Status:** reproduced. **Known before:** no.
- **Where:** `apps/backend/src/app/jobs/handlers/export.handlers.ts:130-134`, `:428-429`; compare `households-grid-query.repo.ts:285-286`.
- **What happens:** Sign-up creates one empty household for people without an address. The Households page and its count leave it out. The export of all rows without a filter does not, so the file has one more row than the page says, without an address. With any filter or search the file is right.
- **Trigger:** On Households with more rows than one page and no filter, press Export and choose all rows.
- **Evidence:** Test 'has as many rows as the page when nothing is filtered' in `export-all-households.audit10.spec.ts`. Failure: `expected [ '5,Ottawa', '6,Ottawa', '4,' ] to have a length of 2 but got 3`. The control with a search passes.
- **Attempts to disprove:** The export has a table of page conditions for tasks, events and users, but no entry for households. The household is made at sign-up without setting `is_placeholder`, so the file cannot mark the row either.
- **Suggested regression test:** the failing test.
- **Suggested repair:** Add the condition for households to `PAGE_CONDITIONS`.

## 4. Rejected suspicions

| Suspicion                                                                     | Reason for rejecting                                                                                                    |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Count and rows differ on some entity or filter                                | Tested for every offered filter and operator on five pages; equal                                                       |
| Paging repeats or misses rows with equal sort values                          | `id` is always the last sort term; tested                                                                               |
| `%` and `_` in a filter act as wildcards                                      | Escaped; tested                                                                                                         |
| A late answer overwrites a newer one                                          | The load sequence number drops it                                                                                       |
| The page stays empty when its last rows are deleted                           | The fetch controller goes to the last existing page                                                                     |
| The selection survives a filter change and acts on hidden rows                | It is cleared on a change of filter, search or archive view; it stays on sort and page change, by design and with tests |
| "Select all" acts on a truncated set without saying so                        | It holds at most 50,000 ids, shows the number held and warns                                                            |
| The id order differs from the page for sorts on tags, issues and people count | True, and documented as accepted in the code                                                                            |
| Undo cannot restore an empty value                                            | The update schemas accept null                                                                                          |
| Undo of a tag edit removes tags added meanwhile                               | Only the difference is applied                                                                                          |
| Export of selected rows ignores workspace or campaign                         | Both conditions are applied to the ids                                                                                  |
| A filtered export silently ignores an unknown filter                          | It is refused                                                                                                           |
| A queued People export lacks some columns of the direct download              | Deliberate and documented in `resolveExportColumns`                                                                     |
| Bulk tag fails when a selected person was deleted meanwhile                   | Only existing people are tagged. The message gives the number selected; not reported                                    |
| A person found by one tag is shown without other tags                         | Accepted owner decision                                                                                                 |
| The Requests tab cuts the list at 100 silently                                | It says "Only the first N of M"                                                                                         |
| A failed bulk delete leaves the selection and does not reload                 | Already recorded as open in the repair report                                                                           |
| Saved filters are kept per page address only                                  | Already recorded in REVIEW2.md                                                                                          |

## 5. Coverage ledger

| Area                                                               | Depth   | Note                                                         |
| ------------------------------------------------------------------ | ------- | ------------------------------------------------------------ |
| Datagrid component, services, fetch, bulk, editing, tag cell, undo | full    |                                                              |
| Datagrid column width, reorder, resize, pinning, keyboard          | none    |                                                              |
| Toolbar, bulk bar, filter panel, chips, query builder              | full    | Small dropdown components not read                           |
| People, Companies, Donations, Events, Shifts, Lists grid pages     | full    |                                                              |
| Households grid page                                               | partial | End of the delete dialog not read                            |
| List form preview tables                                           | full    |                                                              |
| Hand-over of record order to detail pages                          | full    |                                                              |
| People and Households list queries, ids, counts                    | full    | Filter pairs tested                                          |
| Companies, Donations, Events, Shifts, Lists queries                | full    | Tested for every sort and filter                             |
| Exports: request, validation, job                                  | full    |                                                              |
| Bulk delete, tag, merge                                            | partial | Grid side in full; the merge service belongs to another area |
| Tasks, Teams, Tags, Newsletters, Forms, Users, Requests            | partial | List queries read, pages not read in detail                  |

## 6. Not examined and limits

- Nothing was checked in a real browser or against production.
- Keyboard use, column width, order and pinning, and the styles of the grid were not examined.
- No timing or load test was made. Behaviour near the 50,000 limit was read, not run.
- The Teams page reads the first 200 teams and the Users page the first 500, with no notice. No realistic workspace of that size was assumed, so this is not a finding.
- A10-6 depends partly on the time zone of the production database session, which was not verified.
- A10-5 for "Receipt" and A10-8 were read from the code and not run.
