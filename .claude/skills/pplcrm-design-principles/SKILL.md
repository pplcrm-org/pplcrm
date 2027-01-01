---
name: pplcrm-design-principles
description: "The app-wide UI/UX doctrine for pplCRM — the three orientation questions, disclosure over suppression, guide-don't-error, one-idiom-per-job, semantic color tokens, DaisyUI-first/CSS-over-JS, and the motion rules. USE WHEN designing or building ANY new UI (page, dialog, form, grid feature, empty state, error message), adding an animation/transition/hover effect, choosing colors, type sizes or button labels, writing user-facing copy, reviewing a UI change for polish/consistency, deciding how to surface an error or disabled state, or when asked to 'make it beautiful/modern/professional'. EXAMPLES: 'what color should this badge be', 'how should I word this error', 'should this button be disabled?', 'flash the row after save'."
---

# pplCRM design principles

The doctrine every UI decision in this app answers to. Written down so it survives any one
developer or agent. The approved source design proposals are the two artifacts:
[Grid · View · Edit — "One shell, three questions"](https://claude.ai/code/artifact/0d26dc20-3a1c-4a36-a9e9-3edeac8b2c0b)
and [Newsletter UX](https://claude.ai/code/artifact/c765baa0-9498-47ac-9a79-09e6540ebbb3).
This skill is the durable distillation; when in doubt, re-read those.

[UX-GUIDELINES.md](UX-GUIDELINES.md) in this directory is the **lookup reference** — open it
when you need an exact button class string (its §B), an idiom for a job §4 below doesn't list
(§A), a specific type/density value (§C), a pinned ruling (§D), or the leak rules for URLs and
error copy (§E). It is not required reading for every change; this file is. Where this
doctrine is silent, that document rules.

## 0. The north star: beauty is a trust proxy

The bar, verbatim from the product owner: _"the first-time user should look at it and think —
there is so much attention to detail in the frontend, the rest of it must be reliable as well."_

Users cannot see your test suite or your tenant-scoping lint rule. They infer reliability and
security from surface care: aligned edges, consistent casing, colors that survive theme switch,
buttons that say what they do. **Sloppy or inconsistent UI reads as broken functionality** — a
rainbow of off-palette stat tiles quietly says "assembled from parts", and the user starts
distrusting the data too. So polish is not decoration here; it is the confidence mechanism.

Corollary: never ship a "works but ugly" intermediate state to a user-visible surface. If the
full pattern is too big for this change, do the smaller thing _completely_ instead.

## 1. Every screen answers three questions

Judge every page — new or changed — against these before anything else:

| Question              | What it means concretely                                                                                                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Where am I?**       | The title is the **record's real name** ("Amira Hassan"), never the template's name ("Person Profile"). Entity type is an eyebrow above the title. Status is a chip beside the name, not buried in a field.                                                   |
| **Where was I?**      | A named breadcrumb trail reflecting **real hierarchy** (People / Amira Hassan / Edit). No fake "Home" crumb — the sidebar logo is the way home. Returning to a grid restores it exactly (filters, page, scroll): "back" means _back_, not "start over".       |
| **Where am I going?** | Destinations carry **numbers before clicks**: tab labels have counts ("Donations 12"), the grid states "5,012 total · 43 match your filters", the detail pager says "4 of 43 filtered", a bulk action says "Send to 1,284 people". Nothing is a mystery door. |

The mechanics that implement this on detail pages (pc-detail-layout, pc-breadcrumbs,
injectRecordNavigation) are owned by **`pplcrm-page-layout-ux`** — use its checklist. This
section is the _why_ that also governs pages that skill doesn't cover (wizards, settings,
dialogs, dashboards).

## 2. Disclosure over suppression — narrate state, never hide it

A first-time user trusts the app when it narrates its own state. Whenever the UI is doing
something on the user's behalf — filtering, selecting, hiding, disabling, holding unsaved
work — it must **say so, with numbers**:

- **Filters** are visible, removable chips plus a count sentence — never state hidden inside a
  dropdown. Live example: the datagrid's chips row with "Clear all"
  (`apps/frontend/src/app/shared/components/datagrid/ui/datagrid-filter-chips.html`).
- **Disabled controls explain themselves.** A greyed button with no reason is a
  confidence-killer. Either attach a state-aware tooltip that names the unmet condition
  ("Select exactly 2 people to merge — 1 selected") or hide the control if it would mislead.
  Never a bare `[disabled]` with a generic tip.
- **Dirty state is narrated, not implied**: "Unsaved changes · 2 fields" in the header, and the
  leave-guard dialog names the fields at risk (see §4).
- **Selections narrate scale**: "All 25 rows on this page are selected — select all 5,012."
- **No hover-only affordances.** If an action exists, it is visible at rest. (The old
  hover-revealed open-record icon was replaced by an always-visible first-column link for
  exactly this reason.)
- **No dead or misleading affordances.** A control must do exactly what its placement implies —
  a bookmark star on a record page that actually bookmarks the _section_ is a bug, and was
  fixed by scoping the favourite toggle to exact-route matches
  (`apps/frontend/src/app/layout/favourite-toggle/favourite-toggle.ts`).

## 3. Guide, don't error

When we can guide the user, we guide — an error message that just states failure and lets the
user guess is a design defect. In order of preference:

1. **Prevent** — make the invalid path unreachable, and say why it's unreachable (the
   explained-disabled pattern above; "Simple filters are active — clear them to use the query
   builder").
2. **Coach inline** — validation message under the field with an error icon, as the user types.
   The Save button **stays enabled** even when the form is invalid; clicking it scrolls to the
   first problem. A disabled save with no explanation is the classic dead end.
3. **Offer the exit** — every empty or failed state ends with one concrete action. The canonical
   empty state is icon + plain sentence naming the cause + one action button
   (see `datagrid.html`: funnel icon, "No people match your filters", "Clear all filters"
   button). A list that could not be read is not empty: it shows `pc-load-failed` (§4). Empty tabs use the same pattern with the record's own next step: "Not part of a
   household yet" → **Assign household**. Never an italic grey "No tags assigned" string.
4. **Fail specifically** — when something truly fails, the toast says what failed in the user's
   terms, not the exception's. Raw backend errors never reach the client (that boundary is
   owned by `pplcrm-trpc-backend`/`pplcrm-debugging`); the frontend's job is to translate the
   sanitized failure into "what should I do now".

   The wording of a failure, in the frontend and the backend:
   - Start with "We couldn’t" and name the thing: "We couldn’t save the event." Never "Failed to …",
     "Could not …", "Unable to …", "Update failed" or "Something went wrong" on its own.
   - Then the next step: "Try again." for an action, "Refresh the page to try again." for a page that
     did not load. Do not advise a refresh where typed text would be lost. If the server refuses,
     the shared code replaces this sentence with the server's reason (`held-errors.ts`).
   - A record that is gone: "We couldn’t find that list. It may have been deleted."
   - Wrong input: say what to enter ("Enter a start date."), not what is wrong ("Start date is required").
   - Use the words on the screen: "workspace" not "tenant", "page address" not "URL slug", "map" not
     "boundary set", "automation" not "workflow". No ids. No "please". End with a full stop.

Error/confirm copy rule: **specific enough to earn the interruption**. "Leave without saving?
Your changes to Amira Hassan (email and mobile phone) are not saved yet." Vague warnings train
users to ignore dialogs.

Corollary — **offer the way out, not just the ways to lose**. A leave prompt whose only options
are "Discard" and "Keep editing" is a trap: it interrupts the user to tell them their work is at
risk, then refuses to rescue it. Where the page can save, the prompt is a three-way `choose()`
— **Save changes** (emphasized default) / **Discard changes** / **Keep editing** — and a failed
save keeps the user on the form with their edits intact. The shared implementation is
`confirmDiscardIfDirty(recordName, save?)` in
`apps/frontend/src/app/services/unsaved-changes-guard.ts`; pass the save handler unless the page
genuinely cannot save (it falls back to the two-way confirm without one). The handler must not
navigate — the router is already mid-navigation — which is what each form's `save(done, stayPut)`
`stayPut` flag is for.

**One save at a time.** The leave prompt can start a save while one is running, so the `save()` of a
form that creates a record begins with `if (this.saving()) return false;` (Angular's `submit()` helper
refuses a second run by itself). A form that is left after a save has
`[attr.inert]="saving() ? '' : null"`, so that nothing typed meanwhile is lost. A page that stays open
after a save uses `markSaved` (`shared/saved-form.ts`) instead. Reset the form after a delete, before
navigating. `apps/frontend/src/app/routing/saving-an-edit-form.spec.ts` checks this for the team,
campaign, company, person, household, list, event, shift and task forms; add a new form to its table.

## 4. One idiom per job — the consistency contract

The difference between "designed" and "assembled" is that the same problem is always solved the
same way. These are the assigned idioms; do not invent a parallel one:

| Job                              | The one idiom                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Never                                                                                                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page frame (record views)        | `pc-detail-layout` (see `pplcrm-page-layout-ux`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | hand-rolled headers/shells                                                                                                                                                                                        |
| Door from a page to its guide    | `pc-grid-header`'s `helpArticle` input (a Help Center article id) — the ⓘ panel ends with "Read the full guide". The datagrid resolves it from the route for free via `helpArticleForRoute()` (`apps/frontend/src/app/shared/help-doors.ts`, with checked ids so a renamed article cannot leave a dead door), and the navbar's avatar menu offers "Help for this page" from the same map. Add the section to that map when you add a page. For any other link: `<a pcHelpLink="id">` (new tab)                                                                                                                                                                                                                                                                                                                                                                                       | a bespoke "Learn more" link per page, or leaving a jargon-heavy page with no way into the Help Center                                                                                                             |
| Blocking decision                | `ConfirmDialogService` (`libs/uxcommon/src/components/confirm-dialog.service.ts`) — `variant: 'danger'` for destructive; `confirm()` supports styling **cancel as the safe default** (`emphasizeCancel`), and `choose()` is the idiom whenever there is a third, non-lossy way out (leave prompts: Save / Discard / Keep editing)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | browser `confirm()`, hand-rolled modals                                                                                                                                                                           |
| Form/tool dialog (real content)  | `pc-modal-shell` (`libs/uxcommon/src/components/modal-shell/modal-shell.ts`) — house header (primary icon, bold title, ghost-circle close), `[pc-modal-footer]` action slot, declarative `[open]` or imperative `show()`/`close()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | hand-rolled `<dialog>`/`.modal-box` chrome per feature                                                                                                                                                            |
| Fire-and-forget feedback         | `AlertService.showSuccess/showError/showInfo` (`libs/uxcommon/src/components/alerts/alert-service.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `window.alert`, inline banners                                                                                                                                                                                    |
| Empty state                      | `pc-empty-state` (`libs/uxcommon/src/components/empty-state/empty-state.ts`) — icon + sentence naming the cause + one projected action; `bordered` off inside already-framed surfaces, `compact` inside a part of a page (the datagrid's in-table empty is the same pattern inline)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | italic grey placeholder text, bespoke dashed containers                                                                                                                                                           |
| A load that failed               | `pc-load-failed` (`libs/uxcommon/src/components/load-failed/load-failed.ts`): a whole sentence ("We couldn’t load your tasks."), the server's reason when it gave one, and Try again; `compact` in a panel, a tab or a table cell. Shown when `gate.failed()` and nothing is on screen to keep; after a failed refetch the old rows stay and a toast is enough. `pc-detail-layout` shows it itself, and the datagrid has its own block with the same words and button                                                                                                                                                                                                                                                                                                                                                                                                                | an empty state or a zero for a list that could not be read; a toast as the only sign when the page is blank                                                                                                       |
| Rest of a cut list               | `pc-load-more` (`libs/uxcommon/src/components/load-more/load-more.ts`): "Showing 20 of 1,204" and one button, for a list that is not a datagrid                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Short list of people             | `pc-people-list` (`libs/uxcommon/src/components/people-list/people-list.ts`): initials, linked name and a second line; an `#rowExtra` template for a button or a badge per row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Notice on a page                 | `pc-notice` (`libs/uxcommon/src/components/notice/notice.ts`): one tone, a heading, one action. For something the plan does not include: `pc-plan-notice` (`apps/frontend/src/app/shared/components/plan-notice.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `alert alert-*`, a tinted `div`, a second box that repeats the first                                                                                                                                              |
| Choosing a file                  | `pc-file-picker` (`libs/uxcommon/src/components/file-picker/file-picker.ts`): click or drop, the chosen file with Remove, a message for the wrong kind                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | a raw `<input type="file">` or a drop area per page                                                                                                                                                               |
| New task                         | `pc-new-task-dialog` (`experiences/tasks/ui/new-task-dialog.ts`, `open({ name, person, mine })`) on a page that must stay open; the New task page shows the same fields (`pc-task-fields`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | a task form of its own per page                                                                                                                                                                                   |
| Comments of the team             | `pc-comment-thread` (`apps/frontend/src/app/shared/components/comment-thread/`): comments, mentions and the box to write one, on a task and an email                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | a second composer                                                                                                                                                                                                 |
| Number in a sentence             | `countOf(n, 'person', 'people')` / `formatNumber` (`@uxcommon/number-text`), in a template the pipe `pcNumber`. Never `toLocaleString()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Date and time on screen          | `pcDate` / `pcDateTime` / `pcDay` with `'compact'` in lists: no year for a date in this year, and the zone only when the reader's clock differs. Text that leaves the screen (email, export, print): `formatDateTimeForRecord`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | the `date` pipe, a zone behind every time                                                                                                                                                                         |
| Kicker / section micro-label     | the `.pc-eyebrow` utility (`libs/uxcommon/src/styles/themes.css`, so all apps have it) — one pinned size/weight/tracking/opacity; pair only with margin utilities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | hand-rolled `uppercase tracking-* text-base-content/NN` stacks                                                                                                                                                    |
| Part of a page                   | a **line**, not a box: `pc-section` (titled part of a record page), `pc-card` (titled part of a form; it has no box in spite of its name), the `pc-part` utility (any other page). `pc-page` gives a page that is not a record page its edges. Exception: the dashboard (`experiences/summary`) outlines each part and each number with `md:pc-panel` by the owner's choice, as its lists are outlined on a phone                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | a frame or a grey background round each part of a page                                                                                                                                                            |
| Numbers at the top of a page     | a `pc-stat-strip` of `pc-stat-card`s: name, number, one line about it, between two lines                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | coloured tiles, a box per number                                                                                                                                                                                  |
| Steps of a wizard                | `pc-stepper` (`libs/uxcommon/src/components/stepper/stepper.ts`): numbered circles, a ✓ for a finished step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | a second step row per wizard                                                                                                                                                                                      |
| Name of an icon button           | `title` on the button. `TitleTooltips` (`libs/uxcommon/src/components/title-tooltips/title-tooltips.ts`, started by the Dashboard) shows every `title` in the app's own tooltip after 400 ms; `.pc-tooltip` and DaisyUI's `.tooltip` share the same look                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | a bespoke hover label                                                                                                                                                                                             |
| Box round one separate thing     | the `.pc-panel` utility (`libs/uxcommon/src/styles/themes.css`, so the companion app has it too) — rounded-xl, `--color-panel-line` border, base-100 surface, no shadow. For things that are objects of their own: a team, a template, a choice; pair with padding/spacing utilities only (`pc-panel p-5`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `pc-panel` round a part of a page; inlined `rounded-* border border-base-* bg-base-100 shadow-*` stacks                                                                                                           |
| Floating surface (over the page) | the `.pc-overlay` utility (`libs/uxcommon/src/styles/themes.css`, so the companion app gets it too) — for toasts, the tour bubble, every menu (`dropdown pc-overlay rounded-box p-2`), and anything else outside the document flow. Reads `--color-overlay` / `--color-overlay-line` / `--overlay-shadow`, which are set per theme; pair with radius/padding utilities only. Dimming layers use `--color-scrim`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `.pc-panel` or an inlined `bg-base-100 shadow-*` on a floating element — see the dark-mode elevation note in §5; a scrim mixed from `--color-neutral`                                                             |
| Status chip                      | `pc-status-badge` (`libs/uxcommon/src/components/status-badge/status-badge.ts`) for any chip whose color communicates record state (`type`: success/warning/error/info/neutral/ghost); plain count/tag chips stay raw `badge`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | per-callsite `badge badge-success` status recipes deciding the state→color map locally                                                                                                                            |
| Async status                     | one indicator per surface, chosen by what is being waited for. **Content read for the first time:** `pc-loading-block` (`libs/uxcommon/src/components/loading-block/loading-block.ts`; `rows` / `form` / `page`) or `[loading]` on `pc-table` / `pc-stat-card`, shown until the gate's `loaded`; it stays invisible for its first 300ms (set `[gated]="true"` only when the gate's `visible` shows it). **Work with a known total:** `pc-progress-bar` with the figures written beside it. **A busy button:** `loading loading-spinner loading-xs` inside the button. **Rows being read again:** keep them; the datagrid draws one thin line above them. Record pages get all of this from `pc-detail-layout` — hand it the gate (`[gate]="_loading"`), never `gate.visible()` or an expression mixing loading with the record check, which cancels the gate's minimum-display timer | a bar without a total; a raw `<progress>`; a large centred spinner or a "Loading…" sentence in place of content; two indicators for one wait; a zero, "No …" or an empty state before the first read has finished |
| Icon/state toggle                | `pc-swap` (`libs/uxcommon/src/components/swap/swap.ts`) — DaisyUI swap with `rotate` (default) or `flip`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | JS-driven icon switching, bespoke toggle CSS                                                                                                                                                                      |
| Tabs (page/record sections)      | one component in two variants — `pc-tab-bar` / `pc-tabs` (`libs/uxcommon/src/components/tabs/tabs.ts`) with count badges, labels only. `variant="underline"` for tabs that **switch surface** (People/Households/Companies, Form/Responses, Turfs & assignments/Requests); `variant="pill"` (default) for tabs **within** one surface (record sections, status filter rows). `pc-grain-tabs` is the reference underline row and renders through this component                                                                                                                                                                                                                                                                                                                                                                                                                       | DaisyUI `tabs-lifted`/`tabs-bordered`/`tabs-box`, a `join` button group used as tabs, hand-rolled tab rows of either look                                                                                         |
| Pick one of a few short options  | `pc-segmented-choice` (`libs/uxcommon/src/components/segmented-choice/segmented-choice.ts`): two to five options, all in view, real radio buttons; `size="lg"` in the volunteer app. Not for sections (tabs), a choice that a second tap clears, or options that need a sentence each (radio list)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Fields most people skip          | `pc-disclosure` (`libs/uxcommon/src/components/disclosure/disclosure.ts`): "More details", "Enter address manually". The browser's `<details>`, opening smoothly                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Row / kebab (⋯) actions          | `pc-row-actions` (`libs/uxcommon/src/components/row-actions/row-actions.ts`) — the ⋯ trigger + popover menu; project `<li>` items, pass `[label]`. Renders as a top-layer `popover` dropdown so it is never clipped by the table shell's scroll box. See `pplcrm-table`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | a hand-rolled `dropdown dropdown-end` per page (drifts on width/z-index; gets clipped by `overflow` ancestors)                                                                                                    |
| Destructive action placement     | demoted to the ⋯ overflow menu (`pc-row-actions`), behind the danger confirm                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Delete at equal rank beside Edit in the header                                                                                                                                                                    |
| Reorder / drag placement         | `@angular/cdk/drag-drop` — handle-only drag when the row holds interactive content (checkboxes, inputs, links); whole-card drag on kanban cards. `*cdkDragPlaceholder` uses the shared `.pc-drop-indicator` (slim rows) or `.pc-drop-slot` (card-sized) from `styles.css`; optimistic apply with rollback + error toast; always keep a click/keyboard path: `pc-move-buttons` with `createOrderSaver` (`apps/frontend/src/app/shared/components/move-buttons/`), or "+" insert. Live: newsletter blocks, tasks board, subtasks, form fields, workflow steps, ticket types                                                                                                                                                                                                                                                                                                            | native HTML5 dragstart for new surfaces (no touch support; the datagrid header reorder is grandfathered legacy), hand-rolled pointer dragging, per-surface placeholder styling                                    |
| Any other dropdown menu          | `button [pcMenuTrigger]="menu"` + `ul pcMenu #menu="pcMenu"` from `@uxcommon/directives/menu.directive`: a browser popover that closes after a choice (`[closeOnChoice]="false"` keeps it open) and returns the focus to the button. No `flex`/`grid`/`block` utility on the panel. A submenu is a `<details>` inside the `menu`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | focus-based `.dropdown` (`tabindex="0"` + `:focus-within`): Safari never focuses clicked buttons, so the menu closes before the item's `click`; this bug shipped twice                                            |

**Cursor affordance:** every clickable (route, button, link) shows `cursor-pointer`. A base-layer
rule in `apps/frontend/src/styles.css` covers `a`, enabled `button`/`[role=button]`, and `summary`
(needed because Tailwind v4 preflight makes buttons `cursor: default`, and route-reuse
reattachment can drop the UA `a[href]` pointer in Chromium). Any _other_ clickable element
(a `(click)` on a div/span/li, or inside a shared component's template) must carry the
`cursor-pointer` utility itself. Overlay/backdrop click-to-dismiss targets are the exception:
they keep the default cursor so they don't advertise themselves as buttons.

**Casing and copy:** sentence case everywhere ("Save person", "Add filter") — never ALL CAPS,
never bare verbs when a noun clarifies ("Save person" beats "Save" beats "SUBMIT"). Buttons
state exactly what they will do, with numbers when acting on a set. Create actions are labeled
**"New {noun}"** ("New person", "New campaign"), never "Add"/"Add person" — the datagrid toolbar
derives this from `entityNoun`, so every grid config must set it. Their icon is always `plus`, never a
picture of the record.

**Punctuation — the em-dash is not a default.** In user-facing copy (help articles, labels,
toasts, dialog/empty-state/error text, placeholders, tooltips), do **not** reach for the em-dash
(`—`) to join clauses. It reads as one long breathless thought; two clear sentences or a semicolon
almost always read better. Rank your options in this order:

1. **Two sentences** (a period, capitalize the next word) when the second clause can stand alone. This is the default fix and covers most cases.
2. **A semicolon** when the clauses are tightly linked and a full stop feels too hard.
3. **A colon** when a label introduces its explanation or a list ("Offline: 3 results queued").
4. **A comma or parentheses** for a short non-essential aside; convert dash-bracketed asides ("X — aside — Y") to commas or parentheses.
5. **Keep an em-dash only** when it is genuinely the best tool and every alternative reads worse (rare). Never keep one out of habit.

Legitimate non-prose dashes stay: the standalone `—` empty-value glyph in a grid cell or
interpolation, list-option separators between interpolated values, and en-dashes/hyphens in
ranges or times (`4–8 pm`, `9–5`). This rule is about **prose that connects clauses**, not glyphs.
Applies to the Help Center too. (This skill's own dev-facing prose is exempt; the rule
governs what ships to users.)

**Button roles have one class string each** — main `btn-primary` (right-most, one per surface),
cancel `btn-outline btn-accent`, secondary `btn-outline btn-primary` (the outline is the
demotion — a secondary action shares the primary hue rather than adding a second one), the middle
button of a row of three `btn-soft btn-primary`, archive
`btn-outline btn-warning`, delete `btn-outline btn-error`, icon-only tertiary
`btn-ghost btn-xs btn-circle`. The full table with sizes, placement, and exceptions is
**UX-GUIDELINES §B** — apply it verbatim; any other combination is drift. Button rounding comes
only from the `--radius-field` token in `themes.css` (both themes) — never a `rounded-*` utility
on a button. Every list page's header is `pc-grid-header` with actions projected right — never a
hand-rolled h1 + button row.

**Toasts.** `showSuccess(text, { label: 'Undo', run })` adds one button; the toast then stays at least
8 seconds. Offer Undo for a quick action that can be reversed instead of asking first (live: "Marked
done." and "Moved to Trash." in the inbox, `email-actions.store.ts`). Errors stay until the user closes
them; other toasts leave by themselves and wait while the pointer or the focus is on them. At most
three show at once. A page with a bar fixed to the bottom gives that bar the class `pc-bottom-bar`, so
that toasts appear above it (`apps/companion/src/styles.css`).

## 5. Color: semantic tokens only

The app has two DaisyUI themes defined in `libs/uxcommon/src/styles/themes.css` (shared by
the CRM and the companion app; not in `apps/frontend/src/styles.css`) — `light`
(primary `#2175b0`) and `dark` (primary `#3ea6ff`, dark
surfaces `#0b1220`–`#1a2b45`). Every token differs between them, which is exactly why:

- **Only semantic classes**: `text-base-content`, `bg-base-200`, `text-primary`, `btn-error`,
  `badge-success`. A hardcoded hue (`text-indigo-500`, `bg-[#0a66c2]`) renders identically in
  both themes and therefore _breaks_ dark mode. This is the #1 recurring violation — the old
  stat tiles hardcoded six decorative hues (indigo/emerald/amber/purple/pink/violet) and are
  the anti-example; do not copy any surviving instances.
- **Color must mean something.** Neutral content uses `base-content` shades with `primary`
  icons; color returns only to _say_ something — `success` when a number is good news, `error`
  when it needs attention, `warning` for unsaved/dirty state. Decorative rainbow = "assembled
  from parts".
- **The one exception: the circle behind a person's initials** (chosen by the owner, 2026-12-30).
  `pc-user-avatar` gives each name one of six quiet colours (`--color-avatar-1..6` in `themes.css`),
  so a long list is easier to scan. The colour means nothing, and the tokens are for that circle
  only: not for companies, tags, tiles or charts. What the circle _says_ is its badge
  (`avatarStatusOf(person)`: do not contact, then volunteer, then staff), which has a shape and a
  label besides its colour. Always draw a person with `pc-user-avatar`, never a hand-made circle,
  or the same person gets two colours. On a detail page pass `avatarName`; `avatarText` is the plain
  circle for a record that is not a person.
- No `tailwind.config.js` exists or should exist — Tailwind v4 is configured in CSS. New tokens
  are a theme change in `themes.css`, made in **both** theme blocks, not a one-off utility.
- **Elevation is not the same operation in the two themes, so it needs its own token — never
  a shadow utility.** In light, a raised surface is lighter than the page and a black shadow
  reads, so `bg-base-100` + `shadow-*` works. In dark, `--color-base-100` **is** the page
  background (`#0b1220`) and a black shadow is invisible against a near-black page, so the
  identical recipe produces a card with no fill contrast and no shadow — it reads as a faint
  outline. Raising a surface in dark means **lightening** it and using a **white** hairline
  border. That is what `.pc-overlay` and the `--color-overlay*` tokens exist for (§4); use them
  for anything that floats. The same trap applies to dimming layers: a scrim mixed from
  `--color-neutral` is nearly the page colour in dark and dims nothing — use `--color-scrim`.
- **Fill shade and text shade are separate tokens.** `--color-success/warning/info` are fills and
  too pale to read as text on white. `--color-*-text` in `themes.css` holds the readable shade, and
  `libs/uxcommon/src/styles/readable.css` (loaded by the CRM and the companion app, not the website)
  applies it to `text-success`, `text-warning`, `text-info`, status badges and `btn-outline`
  automatically. Keep writing the normal class names. A notice is a tint, never a solid fill:
  `alert alert-warning` gives the pale tint and the line by itself (`readable.css`).
- **Muted text has two names.** `text-muted` for secondary text and `text-faint` for the least
  important (`themes.css`). Each is the lightest amount that still reads at 4.5:1 in its theme
  (`--muted-text-strong`, `--muted-text`); field borders are at 3:1 (`--field-border`). Do not write
  `text-base-content/40` to `/60` on text: `readable.css` raises them to the same two amounts, only
  as a safety net. On a `pc-icon` those opacities are fine and stay as written. Use weight or size
  for a further step.
- **Every class must exist.** `apps/frontend/src/styles.spec.ts` fails on a class in a template that
  Tailwind, DaisyUI and our style sheets do not know. DaisyUI 5 removed `input-bordered`,
  `select-bordered`, `textarea-bordered`, `form-control`, `label-text` and `card-compact`.
- **A dot is DaisyUI's `status`**: `status status-success`, or `status bg-live` for our own colours;
  `size-2.5` for a larger one.
- **Set every content token in both blocks.** DaisyUI silently derives any token a theme omits,
  and its guesses are not safe: the dark theme's omitted `--color-primary-content` derived to a
  near-white, giving 2.2:1 on the azure primary. Omitting `color-scheme` is worse — DaisyUI
  emits `color-scheme: normal`, so native scrollbars and form controls ignore the theme.
- This applies **inside animations too**: the datagrid's saved-row flash animates
  `color-mix(in srgb, var(--color-success) 22%, transparent)` (`styles.css`), so the
  flash is theme-correct for free. Never hardcode a hue in a keyframe.

## 6. Prefer the platform: DaisyUI first, CSS over JavaScript

The implementation preference ladder, in order:

1. **A DaisyUI component or modifier** — `btn`, `badge`, `tab`, `tooltip`, `collapse`,
   `dropdown`, `swap`, `skeleton`, `loading`, `toast`… Check DaisyUI's catalog before building
   _any_ new widget; it ships theme-token styling, states, and accessibility for free.
2. **Plain CSS** — a transition, a keyframe, a `:hover`/`:focus-visible` rule, a grid/flex
   layout. Shared keyframes live in the animations `@theme` block of `styles.css`;
   component-scoped ones next to the component (`datagrid.css`).
3. **TypeScript, last** — only when genuine state logic is involved (what to show, when),
   never to move pixels. The datagrid's cell flash is the model split: TS decides _which_
   cells flashed (the `flashedCells` signal in `datagrid.ts`); CSS does all the animating
   (the shared `animate-saved-flash` utility in `styles.css`).

**`btn-outline` always pairs with a color modifier.** `btn-outline` alone renders in
`base-content` and reads as a disabled/dead button next to real DaisyUI buttons. Which color is
not a per-callsite choice — it comes from the action's **role** (UX-GUIDELINES §B):
`btn-primary` for secondary actions, `btn-accent` for cancel/dismiss, `btn-error` for
destructive, `btn-warning` for archive. A bare `btn-outline`/`btn-outline btn-sm`/etc. with no
color class is never correct — fix it on sight.

This is already the house reality — the frontend has **zero** `@angular/animations` usage and
no JS animation library; keep it that way. Worked example: `pc-swap`
(`swap.ts`) is a complete animated icon toggle in ~10 lines of template — a DaisyUI
`swap swap-rotate` label, two `pc-icon`s, no animation code at all. It's used in the sidebar,
navbar, and email compose. That's the bar: if your animated widget needs a `setInterval`, a
resize observer, or manual style mutation, you're on the wrong rung of the ladder.

Old complicated approaches (jQuery-style class juggling, `ngClass` timers for transitions,
measuring DOM to animate heights) are rejected in review even when they work.

## 7. Motion: subtle, purposeful, CSS-only

Animation here is micro-delight in service of narration — the same disclosure principle as §2,
expressed in time. A good animation answers a state question the user would otherwise have to
infer: _did my save land? where did that panel come from? is this toggled on?_ It may also simply
make the app more enjoyable to use, as long as it is not overdone.

**The test:** it explains something or marks a moment worth enjoying, and it would still be welcome
the 50th time that person sees it. If not, cut it.

**How often someone sees it decides how much it may do:**

| How often               | Motion                  | Examples                                                                      |
| ----------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| All day                 | Almost none, very quick | Grid rows, typing, tabs, marking a door                                       |
| Now and then            | Smooth and gentle       | Opening a section, dialogs, cards settling after a drag                       |
| Rare, worth celebrating | A little joy, once      | Newsletter sent, turf finished, fundraising goal reached, workspace goes live |

Whatever the row, motion never makes people wait, never loops for decoration and never plays on an
error. Purely decorative effects (DaisyUI's `aura`, `text-rotate`, `hover-3d`) stay out of the app;
the marketing website may use them.

**The blessed vocabulary** — reuse before inventing:

- **Enter/exit**: `animate-up/down/left/right`, `animate-drop` (scale-fade), and the matching
  `animate-exit-*` set — all defined once in `styles.css`, entering **200 ms**, leaving **120 ms**.
  That is the house timing; don't introduce new durations casually. To animate something in and out
  of the page, use `@if` with Angular's built-in `animate.enter="animate-…"` /
  `animate.leave="animate-exit-…"` (live: `navbar.html`, `alerts.html`). Angular keeps the element
  until its leave animation ends; never write a directive or a `setTimeout` for that.
- **Success feedback**: the saved-cell flash — `animate-saved-flash`, 1.2s ease-out fading from
  22% success-color to transparent (`styles.css`), triggered after inline save and
  undo/redo. This is the canonical "your change landed" moment; reuse the pattern (semantic
  token, one-shot, fade to nothing) for any new mutation feedback.
- **Toggles**: `pc-swap` rotate/flip (§6).
- **Spinners**: `animate-spin` only while genuinely working, and only behind a loading gate
  (e.g. `tool-button.ts`) so nothing spins on a sub-300ms response.

**The rules:**

- **Felt, not watched.** Transitions are 150–300ms and run once. Feedback fades may take ~1.2s
  to decay. Two things may loop, each only while it is true: a spinner that is honestly still
  working, and a quiet pulse on a small dot for something still going on (live: "Sharing your
  location" in the companion app, a volunteer who is in the field). It stops when the thing stops.
- **Motion never blocks input** and never delays data appearing. Animate the container's
  entrance, not the user's wait.
- **Animate `transform`, `opacity` and height** (plus `background-color` for flashes). Height is
  for something that grows, shrinks, opens or closes. Do it in CSS: DaisyUI's `collapse` for a
  section that opens (live: the door script in `canvass-survey.ts`), or `interpolate-size` /
  `grid-template-rows` elsewhere, never heights measured in TypeScript (§6). Do not animate width,
  top or margin: it's janky and it moves things out from under the cursor.
- **One moment of motion per interaction.** A save may flash the cell — it does not also
  bounce the button and slide the toast in from three directions.
- **Honor `prefers-reduced-motion`.** The global guard is `libs/uxcommon/src/styles/motion.css`
  (it collapses all animation/transition durations and stops loops), loaded by the CRM and the
  companion app, not the website —
  new animations are covered automatically; don't add per-component opt-outs.
- New keyframes, if truly needed, go in the animations `@theme` block of `styles.css` (app-wide)
  or the component's own CSS file (scoped), use `var(--color-*)` tokens (§5), and get an
  `animate-*` utility name consistent with the existing set.

## 8. Typography & hierarchy

- App font is **Inter** at body weight 400 — Roboto 300 is retired (300 is too fragile below
  14px, especially in dark mode). Inter is **self-hosted** via the `@fontsource-variable/inter`
  package, imported at the top of `styles.css` and bundled at build time — the SPA makes no
  external font requests; never add a `fonts.googleapis.com` link to `index.html`.
- **Body text is `text-xs` (13px) app-wide** — grids, detail pages, settings, activity logs,
  dialogs. Enforced globally by the `body` font-size rule in `styles.css`, so unsized elements
  default to 13px and larger type is always an explicit opt-in. `text-sm` is the one-notch-up
  reserved for `pc-detail-item` values and weighted section headings; the Help Center is the
  deliberate larger exception. The full numeric scale lives in UX-GUIDELINES §C.
- Headings earn weight (600–700), so **weight is hierarchy** — don't reach for size or color
  first. Monospace is `ui-monospace`/system mono, reserved for IDs, routes, and kbd hints.
- Kickers/eyebrows are small muted labels in sentence case, never capitals; record names are the big type.
- Tabular numerals for counts and money so columns don't shimmy.
- Hover states are subtle (the table row's pale fill) and never the only signal (§2).

## 9. Proposing new design work

For anything bigger than applying the existing patterns — a new page type, a new flow — the
owner wants a **visual artifact mockup in the app's own theme first** (one white surface,
the `themes.css` primary, small muted labels, the mock-kit style of the two source artifacts), reviewed
before implementation. Pins-and-annotations format: show the mock, then a numbered list
explaining each design decision and the principle it serves. Do not jump straight to code for
novel UI.

## 10. The ten-second litmus test

Before shipping any UI change, ask:

1. Does the page still answer the three questions (§1)?
2. Is anything hidden that the user would want narrated — a filter, a selection, unsaved work,
   a reason for a disabled control (§2)?
3. Does every failure/empty path end in a guided next step, not a dead end (§3)?
4. Did I reuse the assigned idiom for every job I touched (§4)?
5. Toggle the dark theme: does everything still read (§5)?
6. Is every new behavior on the lowest possible rung — DaisyUI, then CSS, then TS (§6)?
7. Does every animation explain something or mark a moment worth enjoying, suit how often it is
   seen, use the house timing, and live in CSS (§7)?
8. Read every button label aloud: sentence case, verb + noun, honest about scale (§4)?

Then run the `pplcrm-page-layout-ux` checklist if a record page changed, and the
`pplcrm-quality-gate` pipeline before committing.

## Non-goals

- **Detail-page composition mechanics** (layout/header/breadcrumbs/pager/activity-log wiring
  and its per-page checklist) → `pplcrm-page-layout-ux`.
- **Component-internal code conventions** (signals, `form()`, loading-gate call pattern,
  `pc-icon` names/sizes) → `pplcrm-angular-components`.
- **Backend error sanitization and tracing** → `pplcrm-trpc-backend`, `pplcrm-debugging`.
- **Chart/data-viz styling** → the global `dataviz` skill.
