---
name: pplcrm-datagrid
description: "The custom DataGrid (pc-datagrid): the AbstractAPIService DI contract, ColumnDef shape, server-side fetch options, inline editing with undo + cell flash, selection/bulk actions, the grid→detail record-navigation handoff, and the DI traps that break grid tests. USE WHEN adding a list/grid page for an entity, adding or changing grid columns, wiring inline editing or a custom cell renderer, changing toolbar actions (delete/export/import/add), debugging a grid that loads nothing, or writing tests that touch a grid. EXAMPLES: 'make the status column editable', 'why does my grid test never call getAll', 'my grid renders no rows'."
---

# pplCRM DataGrid (`pc-datagrid`)

The grid is a **house-built component**, not AG Grid — `ColumnDef` mimics a slice of AG Grid's
API for familiarity, but only what `grid-defaults.ts` declares actually works. Everything lives
in `apps/frontend/src/app/shared/components/datagrid/`: `datagrid.ts` (the `DataGrid`
component), `controllers/` (fetch, editing, keyboard, pinning, reorder, resizing, virtualizer,
column-width, filter-chips, tag-cell, bulk-actions, record-links — the component keeps a
one-line method that forwards to each of these), `services/` (data, filters, selection,
columns, tag-options, …), `ui/` (toolbar, filter chips row, bulk action bar, filter
dropdowns/panel, row), `undo-redo-mgr.ts`, and `datagrid.tokens.ts` (config token).

## The DI contract: the grid finds its data source itself

A grid page never passes data in. `FetchController` (and other grid services) `inject(AbstractAPIService)`,
so the hosting component **must provide the entity service under that token** plus the config token:

```ts
// shifts-grid.ts — the minimal real consumer; copy this shape
providers: [
  { provide: AbstractAPIService, useExisting: ShiftsService },
  provideDataGridConfig({
    messages: {
      loadFailed: 'We couldn’t load your shifts. Refresh the page to try again.',
      entityNoun: 'shift',
      entityNounPlural: 'shifts',
      empty: { title: 'No upcoming shifts', hint: 'Create one to see it here. Past ones have their own list.' },
      archiveEmpty: { title: 'No past shifts', hint: 'They move here once they end.' },
    },
  }),
],
```

Template: `<pc-datagrid title="Shifts" [colDefs]="col" [filterFields]="filterFields" addRoute="/shifts/add"
viewRoute="/shifts" [disableView]="false">`. Toolbar features are opt-in/out via inputs —
`disableDelete`/`disableView`/`disableExport`/`disableImport`/`disableMerge`/`disableRefresh`,
`allowFilter`, `enableSelection`, `rowCanSelect`, `showToolbar`, `showArchiveIcon` (with
`archiveIcon`/`archiveTip`),
`showColumnsButton` (the toolbar Columns picker; off for fixed-column grids like Donations),
`showQueryBuilder` (the Advanced-query-builder entry points; off keeps simple filters) — read the
input block in `datagrid.ts` for the full list before adding a new input; the flag you want
probably exists. `provideDataGridConfig` merges per-grid copy (delete/export dialog text,
failure messages, the `empty`/`archiveEmpty` text of an empty list), `recordKind` and `pageSize`
over `DEFAULT_DATA_GRID_CONFIG` (`datagrid.tokens.ts`).

**Always set `entityNoun`/`entityNounPlural` in `provideDataGridConfig`** — the toolbar's
create button derives its label from it as **"New {noun}"** ("New person", "New household");
without it the button says just "New" (a UX-guidelines violation, §4b). The same nouns feed
the export menu label and bulk-action messages.

**The bulk bar offers "Add tag" and "Remove tag" only when the entity service sets `supportsTags = true`** (it then needs `attachTagToMany` and `detachTagFromMany`)
(`AbstractAPIService`, false by default; People and Households set it).

**The toolbar search text belongs to one list.** `SearchService.showList()` clears it when another
list is shown and restores it when returning from a list's own detail page, so a term typed on
People never filters Donations.

Simple grid: `shifts-grid.ts` (Teams is no longer a datagrid page). Full-featured grid (tag options, custom delete confirm, loading
gate): `persons-grid.ts`. Every grid's `(importCSV)` handler navigates to the shared CSV import
wizard (`/imports/new?type=people|companies|households|tasks`, spec §17) — the old in-grid
modal importer (`pc-csv-importer`) was deleted; the per-entity mapping heuristics now live in
`experiences/imports/import-entity-config.ts`.

`totalSentence` (string input, e.g. "1,890 households across 8 wards") replaces the default "{n} total"
wording. `pc-count-sentence` (uxcommon) builds the text and stands in one of two places: inside
`pc-grid-header` ("43 match your filters · {sentence}"), or, with `grainLayout`, at the right end of the
filter row, where the matched count replaces the sentence. People passes no sentence, because its tab
states the total. A `[pcGridBelowHeader]` content-projection slot renders
between the header and the toolbar — the People grain tabs (`pc-grain-tabs` in
`shared/components/grain-tabs/`, switching /people ↔ /households ↔ /companies) project there
on all three People-grain grids.

## Height contract: the grid scrolls, the pagination footer stays pinned

The grid fills whatever height the page grants (`:host { display:block; height:100%; min-height:0 }`
in `datagrid.css`); inside, the table scroller is `flex-1 overflow-auto`, column headers are
sticky (`thead th` pins at `top:0`, z-30 above the z-10/z-20 pinned body cells), and the
pagination row sits **outside** the scroller so it's always visible at the bottom. On the last
page an "End of list · N {nouns}" divider renders under the final row so a short page reads as
complete, not as missing data. Grain/titled grids pad themselves `px-4 pt-4 pb-2`, and
`sm:px-6 sm:pt-6` from `sm` up (deliberately tight below the pinned footer).

**A standalone grid page must pass viewport height down or the footer un-pins and the whole
page scrolls.** The routed component needs `host: { class: 'block h-full' }` and its wrapper div
`h-full min-h-0` (see `persons-grid`/`households-grid`/`companies-grid`). If the grid stacks
with siblings (header above, footer copy below — see `lists-grid`), keep the wrapper `h-full
flex-col` and give `<pc-datagrid>` itself `class="min-h-0 flex-1"`. In auto-height parents
(list-view tabs) `height:100%` resolves to auto and the grid grows naturally with the page; in a
definite-height box (list-form's `h-96` preview) it fills the box and scrolls internally.

## Filter entry points: the chip row, not the toolbar

The filter **entry points** live in the **filter-chip row** in `ui/datagrid-filter-chips.html` (the
`<pc-dg-filter-chips />` tag in `datagrid.html`, rendered when
`showToolbar()` and any of `allowFilter()/showTagFilter()/showIssueFilter()/showListFilter()`),
**not** in the desktop toolbar. The row is: the active `filterChips()` (soft-primary `bg-primary/10`
chips with an ✕, removed via `removeFilterChip`) · `Clear all` · `Save as smart list` · then four
always-present buttons — `+ Add filter`, `Tags`, `Issues`, `Lists` — in the shared `pc-filter-btn`
style (`pc-filter-btn-on` while it holds a choice) · the count sentence at the right. On a phone the
row stands behind one **Filters** button. The Tags/Issues/Lists buttons are DaisyUI `<details class="dropdown">` hosting the same
`pc-dg-filter-dropdown` + `pc-multiselect-filter`/`pc-singleselect-filter` pickers the toolbar
used to own, bound to the grid's `selectedTags/selectedIssues/selectedListId` + toggle methods.
`+ Add filter` is a quick field→operator→value popover that writes one entry into the shared
`filterValues` model (`applyAddFilter`) — the same model column/panel filters use, so it lands
as one removable `kind:'column'` chip; it does **not** fork a parallel filter representation.

The **desktop toolbar** (`ui/datagrid-toolbar.html`, shown from `lg` up) is a row of icon buttons
without a frame — Refresh · Undo · Redo · │ · Import/Export · │ · Filter-funnel (`onToggleFilters`, tinted
via `anyFilterActive()`) · Filter-panel (query builder) · │ · Columns · Archive — with the solid
`New {noun}` button after them, always right-most. The Tags/Issues/Lists icon buttons were removed from
the desktop toolbar (the mobile toolbar still has its own combined filter dropdown).

The query builder edits a draft (`advFilter.draftRoot`). Only Apply copies it into `advFilterRoot`,
which requests, exports, the selection and the chips read. Do not bind the builder to `advFilterRoot`.

Below 640px the whole row stands behind one "Filters" button that shows the number of active filters,
and the `doorColumn` stays pinned while scrolling sideways (`PinningController.phone`). Columns move by
dragging and with "Move left" / "Move right" in the column menu.

A grid with a `title` has the toolbar on the right of its `pc-grid-header`. With `grainLayout` the
toolbar shares one band with the grain tabs. A grid with neither (the page has its own header) has the
filter row and the toolbar on one row.

## Columns: `ColumnDef` in `grid-defaults.ts`

`{ field, headerName, editable }` is the common case. Also supported: `valueFormatter`
(display), `valueGetter`/`valueSetter` (read/write indirection), `cellRenderer` (returns string
or `HTMLElement`), `cellClass`, `comparator`, `hide`, `tagColumn`, `onCellClicked`,
`isCellInteractive`, `sortable: false` (for a column the list query cannot sort by: the server drops
an unknown sort without an error, so the heading must not offer one), `doorColumn` (a click on any
cell of the column opens the record) with `doorSubtitle` (a muted second line), `initials` +
`avatarStatus` (on a door column of people: a `pc-user-avatar` before the name, with its badge; see
`persons-grid.ts`), `dot` (a small coloured dot before the text), `alignRight` (figures compared down
the column), `noHide` (the user cannot hide the column), `onCellDoubleClicked`, and `minWidth`, plus
`width` (a preferred width until the user resizes the column) and `flex` (with the grid's
`fitColumns` input, the column that takes the leftover space while the others keep their own width). Props beyond that interface are silently ignored — don't paste AG Grid
options and expect them to work. Rows are `GridRow = Record<string, unknown>` (`types.ts`);
formatters/getters receive `CellParams` (`data`, `value`, `newValue`, `colDef`).

## Fetching is server-side; the grid only holds a page

The first read shows skeleton rows, and the counts and the footer stay away until it has finished. A later
read keeps the rows and draws one thin line above them.

`FetchController.loadPage` assembles `getAllOptions` — search term, tag/issue filters, the
column filter model, advanced-filter model (query builder), sort state, archive mode, `listId` —
and calls `AbstractAPIService.getAll` / `getAllArchived`, all inside the grid's own loading
gate. `totalCountAll` comes from the response `count`; paging math derives from it. So:

- A grid that renders but never shows rows usually means the `AbstractAPIService` provider is
  missing/wrong, not a template bug. A failed fetch with no rows on screen shows "We couldn’t load
  your {nouns}" with a Try again button in the table; with older rows still on screen it toasts
  `config.messages.loadFailed` instead.
- New filter behavior belongs in the options the backend understands (see `getAllOptionsType`
  in `libs/common`) — not in client-side row filtering.

### Filters live in the page's address

`controllers/filter-address.controller.ts` keeps tags, issues, list, column filters and builder rules in
the address (`?tag=Donor&tag=Host&issue=…&list=12&filter=<json>&rules=<json>`) and in the grid's saved
state (`localStorage`, `moreFilters` beside the column filters). One rule for every kind: an address
with any filter decides them all; an address without one restores what was saved, or keeps what a kept
page still shows, and is then completed. So a link such as `/people?tag=Donor` needs no code on the page.

- Writes wait 250 ms and go through `AddressParams` (`shared/address-params.service.ts`), the only
  writer of query parameters. Never call `router.navigate` for them yourself: two writers lose changes.
- What is read back is checked against the page's columns and `filterFields`; the rest is dropped.
- A grid that is part of another page (`showToolbar` off, `ignoreGlobalSearch`, or a `listId`) leaves the
  address alone. Test for a missing input with `== null`: the app's router (`withComponentInputBinding`)
  gives a page's unused inputs `undefined`. Specs that go through the router should turn that on too.
- A new kind of filter must be added to `current()`, `show()`, `toParams()`, `fromParams()` and `checked()`.

**"Save as smart list"** shows beside the chips when a page passes `[saveAsSmartList]`. The page gets a
`GridFiltersInForce`; People and Households turn it into rules in
`experiences/lists/services/smart-list-from-filters.ts`.

### Reloading a grid after something writes a row

The grid re-fetches the pages it holds (`datagrid.ts` constructor effect on `changeMark`) when:

- `AbstractAPIService.refreshCount` increments, which is what `svc.triggerRefresh()` does. So an
  add/edit page calls `triggerRefresh()` on the entity service after saving;
- its kept page (`data: { shouldReuse: true }`) is shown again (`CachedPageShownService`). A save
  in this tab raises `refreshCount`; a public form, a colleague or a background job does not, so
  the visit itself is the trigger. A save made while the page was hidden plus the visit is one
  request, and the first visit makes no second one;
- the user presses Refresh, or a bulk action finishes.

Page, filters, sort, selection, scroll position and undo history stay. While a cell is being edited
the reload waits, and an answer that arrives during an edit or after a save is dropped and asked
for again. Ticked rows that no longer exist (or no longer match) are unticked.

**The page name and the summary sentence** come from `pc-grid-header`, except with
`grainLayout`, where the grid writes the name itself and the sentence stands in the filter row. The name is visible on a phone
only (`h1[pcPageTitle]`). The messages about a selection ("All 100 rows are selected") are `pc-notice`s
with one action button.

**Totals outside the grid** (summary sentence, grain tabs, tiles) belong to the page. Load them on
the grid's `(reloading)` output, which fires once for each reload above and never for the first
load, for paging or for a filter change. Guard the request with `createRequestGuard()` so a slow
older answer cannot replace a newer one. Do not add your own `refreshCount` effect for them.

**Trap — a component-scoped entity service breaks that.** Most entity services are root
singletons, so any component can reach the grid's instance. The donations grid instead provides
its own `DonationsService` (so the All and One-time tabs do not share a mutable `listScope`),
which means `triggerRefresh()` from anywhere else reaches a _different_ instance and the grid
never reloads: gifts recorded on the sibling tab or on a person's page stayed invisible until
the browser reloaded. The fix pattern, if you scope a service to a component: add a root
"something changed" tick service (`services/api/donations-changed.service.ts`), raise it inside
the entity service's write methods (not in the calling component — then no surface can forget),
and have each page turn the tick into its own `triggerRefresh()` plus whatever header totals it
also has to reload.

## Inline editing: optimistic, undoable, flashed

`EditingController.commitSingleCell` is the whole story: honor `valueSetter` if present,
otherwise assign; skip if unchanged; call `AbstractAPIService.update(id, payload)`; **on failure
revert the row (this edit has no undo snapshot yet) and toast "We couldn’t save that change. The old value is back." or the server's reason**; on success update row caches,
toast "Saved", and flash the cell (`triggerCellFlash` → the shared `animate-saved-flash` utility in
`styles.css`, the canonical success-feedback motion from `pplcrm-design-principles` §7).
Undo/redo (`undo-redo-mgr.ts`) snapshots rows/selection/filters/sorting/paging as
`GridSnapshot` (`types.ts`) around every commit — if you add a new mutation path, push a
snapshot the same way or undo will skip your change. Rows with `deletable: false` block edits
to `name` (`shouldBlockEdit`).

## Selection, bulk actions, and the grid→detail handoff

A page adds its own action to the selection bar with the `[bulkActions]` input (`GridBulkAction` in
`types.ts`: `id`, `label`, `icon`, `run(ids)`). `run` gets the ids of every selected row, also of
rows on other pages. "Add to list" is one.

A row is named by `rowDisplayName()` (`row-display-name.ts`) wherever text must say which row is meant,
e.g. its checkbox ("Select Priya Sharma") and the delete question.

Selection state is a `selectedIdSet` in `GridStoreService`; `selectAllMatching()` asks the
backend for **all ids matching the current filters** (not just the page), enabling the
"all N matching" selection sentence and bulk actions. Delete/export run through
`ConfirmDialogService` with copy from the config token. A grid with `exportOnServer` in its config (Donations) always prepares
its file in the background with a fixed set of columns written by the server. For the others, a CSV holds the visible columns; a column whose
text is put together from other fields (People's Name and Address) names them in `exportParts`, and
the CSV gets those too, so the file can be imported again.

On record open the grid calls `captureRecordNavContext(entityKey)` →
`fetchCtrl.matchingSelectionForNav()` (it reuses its last answer while the rows are unchanged, so
opening records one after another costs one ids request) → `recordNav.setContext(entityKey, ids, matched)`. That context is
what powers the detail page's "N of M filtered" pager and J/K navigation — consumption side is
owned by `pplcrm-page-layout-ux`. If prev/next is missing on a detail page, check this handoff
fired (it requires arriving via the grid, by design).

## Test traps (all three have burned real sessions)

1. **Provide service mocks via DI, at TestBed setup.** `FetchController` injects
   `AbstractAPIService` itself — swapping a service property on the component instance after
   creation silently misses the fetch path. Use
   `providers: [{ provide: AbstractAPIService, useValue: mock }]`.
2. **`whenStable()` does not flush the grid's init.** `ngOnInit` kicks off fire-and-forget
   async work that `whenStable()` doesn't track — flush with `setTimeout`/tick loops before
   asserting on rows.
3. Components that render `pc-record-activities` alongside a grid need an `ActivityService`
   mock or TestBed creation fails.

General Vitest conventions → `pplcrm-testing`.

## Shared visual contract with `pc-table`

The grid's **look** (header, cell density, row hover, shell border/radius) is not its own — it
comes from the global `.pc-table` / `.pc-table-shell` token contract in `styles.css`, which the
lighter `pc-table` shell also consumes so bespoke tables (Tags/Issues/Pledges) stay identical.
The grid's `<table>` carries `class="table pc-table …"`, its `<th>` deliberately omits font/size
utilities (the shared `.pc-table thead th` rule supplies them), and `datagrid.css`
reads `--pc-table-header-py` and `--pc-table-row-py` for density. No table has stripes: rows are
separated by lines, and the row under the pointer gets the shared pale fill. Pinned cells have their own
background, so `datagrid.css` repeats that fill for them. If you change the grid's table
typography/density/border, you are changing every table in the app — do it in the token contract,
not inline. Full details in **`pplcrm-table`**.

## Non-goals

- **The lighter presentational table for non-grid surfaces, and the shared token contract** → `pplcrm-table`.
- **Detail-page composition and the pager that consumes the nav context** → `pplcrm-page-layout-ux`.
- **Design rules the grid already embodies** (filter chips, empty state, saved-flash motion,
  semantic tokens) → `pplcrm-design-principles`; don't restyle the grid against them.
- **The backend `getAll` implementation** behind `AbstractAPIService` → `pplcrm-trpc-backend`.
- **Adding the whole entity the grid lists** (service, routes, detail view) → `pplcrm-add-entity`;
  this skill is only the grid step.
