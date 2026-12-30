---
name: pplcrm-page-layout-ux
description: "How detail/record pages compose (pc-detail-layout + pc-detail-header + pc-breadcrumbs + record-navigation.service), and the review checklist for shipping a page change. USE WHEN building or reviewing a detail/record view, adding breadcrumbs, wiring prev/next record navigation, placing the activity log, or choosing AlertService vs confirm-dialog. EXAMPLES: 'wire prev/next record navigation', 'where does pc-record-activities go', 'review this detail page before I ship it'."
---

# pplCRM page layout & detail-page UX

This is both a how-to and a **review checklist**. Every `*-view` detail page in this app is built
from one shell (`pc-detail-layout`) and three collaborating pieces. Get the composition right and
the orientation rules (below) fall out for free.

## The shell: `pc-detail-layout`

`libs/uxcommon/src/components/detail-layout/detail-layout.ts` is the outer frame for every record
view. It owns the page padding, the loading/error/not-found states, and a
content slot. The page is one white surface: nothing on it stands in a box of its own. **Do not hand-roll a page frame** — pass inputs to this and project your body into it.

Key inputs (`detail-layout.ts`): `title` (required), `gate` (required), `eyebrow`, `subtitle`, `crumbs`,
`icon`, `statusChip`, `hasRecord`, `error`, `notFoundTitle`, `notFoundText`, `loadFailedText`, `showDelete`,
`deleteText`, `btn1Text`, `btn1Icon`, the avatar inputs `avatarName` (a person: `pc-user-avatar` with the
person's colour) / `avatarStatus` (its badge) / `avatarText` (the plain circle of a record that is not a person),
plus the pager inputs `positionLabel`/`hasPrev`/`hasNext`/`prevLabel`/`nextLabel`. Outputs: `save`
(the primary/Edit button), `delete`, `retry`, `prevRecord`, `nextRecord`. Slots passed on to the header:
`[pc-title-suffix]`, `[pc-actions-prefix]`, `[pc-actions-suffix]`, `[pc-overflow-extra]` (more items in the ⋯ menu).

It internally renders `pc-detail-header`, which renders `pc-breadcrumbs`. You almost never
reference the header or breadcrumbs directly on a page — you feed the layout and it wires them.

### Inside the shell: `pc-record-columns`, `pc-section`, `pc-prop`

- **`pc-record-columns`** (`libs/uxcommon/src/components/record-columns/record-columns.ts`) is the body of a
  record page: tabs and working parts on the left, properties in a narrow column on the right
  (`[pc-record-aside]`). On a phone the properties stand above the tabs; `[workFirst]="true"` puts the
  working part first (a turf, which people open on site).
- **`pc-section`** (`section/section.ts`) is one titled part of that column, separated from the next by a line.
- **`pc-prop`** with `pc-prop-label` / `pc-prop-select` (`styles.css`) is one property: name left, value right.
  `pc-prop-select` looks like the value it holds until the pointer or the focus is on it.
- **`pc-stat-strip`** holds `pc-stat-card`s: one number each, between two lines, without a box or a colour.
- **`pc-phone-rows`** (`styles.css`) beside the wide layout's classes turns its children into one outlined list of
  rows below `md`. In it, a `pc-stat-card` takes `phoneRow="link"` (inside a link or button: ends in an arrow) or
  `"plain"` (opens nothing, no arrow). The Dashboard uses it: a phone has no hover to show what can be tapped.
- **`pc-card`** (`card/card.ts`) is a titled part of a **form**. In spite of its name it has no box.
- Pages that are not record pages use the `pc-page` utility for their edges and `pc-part` for their parts.

### Loading, not-found and refetch — the layout owns all of it

**Pass the gate object and the raw record check. Nothing else. Never a hand-derived boolean.**

```html
<pc-detail-layout [title]="pageTitle()" [gate]="_loading" [hasRecord]="!!company()"></pc-detail-layout>
```

That means the page's gate field must be `protected readonly _loading = createLoadingGate();`
(not `private`, or the template cannot bind it). A page needs no `initialized`/`loaded` signal of
its own — the gate already publishes `loaded`, and the layout reads it.

What the layout renders, in the order it decides:

| Situation                                          | Body                                                                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| first load, past the gate's 300ms delay            | skeleton, held for the gate's minimum                                                                                   |
| the load failed (`error` set)                      | error alert                                                                                                             |
| the load called `gate.fail()`, no record on screen | `pc-load-failed` with `loadFailedText`, the server's reason and Try again, which emits `(retry)`                        |
| first load, still inside the 300ms delay           | nothing — page chrome only                                                                                              |
| load finished and returned no record               | `pc-empty-state` with `notFoundTitle` / `notFoundText` and a "Back to {first crumb}" link; the header hides its buttons |
| a record is on screen and a refetch is in flight   | that record, dimmed to 60%                                                                                              |
| otherwise                                          | your projected body                                                                                                     |

Why it is built this way (the numbers are not arbitrary — don't re-tune them casually):

- **Under ~300ms, no indicator at all.** GitHub Primer and NN/g both put the "show nothing"
  ceiling at about 1 second; Vue's async-component default delay is 200ms. An indicator the user
  cannot finish reading makes the page feel slower, not faster.
- **A skeleton, not a spinner, for a whole content area** (Primer, NN/g). A spinner is for one
  small module.
- **The skeleton is latched for the gate's full minimum-display window.** If a record arriving
  mid-hold swapped the skeleton out after 40ms, that swap would be exactly the flash the minimum
  exists to prevent. This is the bug the old per-page `[isLoading]="isLoading() && !record()"`
  expression caused: it cancelled the minimum-display timer.
- **A refetch keeps the previous record on screen and dims it** rather than blanking to a
  skeleton — the same call React's transitions and TanStack Query's `keepPreviousData` make. This
  is what you see pressing J/K through records.

Gotcha: your projected body should still guard its own render on the record existing (e.g.
`@if (company())` in `company-view.html`) — the layout decides _whether_ to project, but the
body's own bindings still run.

The header's buttons, and the avatar's initials, appear only once the record has been read; until then
there is nothing they could act on.

Gotcha: `showDelete` demotes Delete into an overflow (⋯) menu, not an inline button, and it
suppresses the third form-action button to keep the layout stable (`detail-header.ts`).
Set `showDelete=true` + `deleteText` and handle `(delete)` — don't add your own delete button.

## Prev/next record navigation: `record-navigation.service.ts`

The pattern lives in `apps/frontend/src/app/services/record-navigation.service.ts`. Two halves:

1. **The grid captures the filtered id set** on record open. `datagrid/controllers/record-links.controller.ts`
   (`captureRecordNavContext`, reached through `datagrid.ts`) calls
   `fetchCtrl.matchingSelectionForNav()` then `recordNav.setContext(entityKey, ids, matched)`, keyed by the grid's
   own stripped list path (e.g. `/people`). It is persisted to
   `sessionStorage` so a deep-link/refresh survives.

2. **The detail page consumes it** via the `injectRecordNavigation(noun, id)` helper.
   It derives the list route from the activated route itself
   (drops the record's own id segment), so you pass no
   route string. It returns a `RecordNavHandle` of signals:
   `positionLabel` ("N of M filtered"), `hasPrev`/`hasNext`, `prevLabel`/`nextLabel`,
   `goToPrev()`/`goToNext()`.

Wire it in the component (`company-view.ts`):

```ts
protected readonly recordNav = injectRecordNavigation('company', this.id);
```

Then bind the handle straight through to the layout (`company-view.html`):

```html
[positionLabel]="recordNav.positionLabel()" [hasPrev]="recordNav.hasPrev()" [hasNext]="recordNav.hasNext()"
[prevLabel]="recordNav.prevLabel()" [nextLabel]="recordNav.nextLabel()" (prevRecord)="recordNav.goToPrev()"
(nextRecord)="recordNav.goToNext()"
```

The pager renders **inside the detail header** (`pc-detail-header`), left of the action
buttons — matching the design source. The navbar breadcrumb strip shows the trail only; the
header deliberately publishes a null pager to `BreadcrumbsService` so there is no duplicate.
`J`/`K` keys navigate next/prev while the page is open — but **only when `positionLabel` is set**,
the focus isn't in an input/textarea/select/contenteditable, no dialog is open and no Ctrl/⌘/Alt key
is held (`detail-layout.ts`). If the user
deep-linked straight to a record (no grid handoff), `positionLabel` is `null`, the pager is
hidden, and J/K do nothing. That's intended: no fake "1 of 1".

The `noun` argument is only for aria-labels ("Previous person"); it does not have to match the
entity key. Grep `injectRecordNavigation` for the current list of detail views using it.

## The address holds the open tab; Back returns to the same place

- **Tabs:** `protected readonly tabs = injectTabInAddress(['overview', 'activity']);`
  (`apps/frontend/src/app/shared/tab-in-address.ts`), bound as `[activeTab]="tabs.tab()"
(activeTabChange)="tabs.open($event)"`. The first tab is left out of the address. Use `{ param }` for a
  second row of tabs, and `{ keepOnPlainAddress: true }` on a page kept in memory (`shouldReuse`).
- **Other query parameters** are written with `AddressParams.write(route, params)`
  (`shared/address-params.service.ts`), never with your own `router.navigate`: a second navigation
  cancels the first one and its change is lost.
- **Changing the path without navigating** (a record's name in the address): `replaceAddress`
  (`routing/replace-address.ts`). It keeps the query. Previous/next record keeps only `tab`.
- **Scroll position:** mark the element that scrolls with `data-keep-scroll`. The route-reuse strategy
  restores it when a kept page returns. The grid does this for itself.

## Breadcrumbs

**Two layers.** (1) Every route in `dashboard.routes.ts` declares `data: { breadcrumb: '…' }`
(a label, or a pre-built `PcBreadcrumb[]` for flat routes that conceptually nest, e.g.
`/imports/new`). `BreadcrumbDefaultsService`
(`apps/frontend/src/app/services/breadcrumb-defaults.service.ts`, started by the Dashboard
shell) publishes that default trail to the navbar on every NavigationEnd with a new path (not when only
the query string changes, as for `?tab=`, because the page's own trail must survive that) — so the strip is
never empty and never stale (route-reuse pages are detached, not destroyed, so per-page
clear-on-destroy could not be trusted). (2) Pages that know more override it after: detail
views via `pc-detail-header`'s effect, tab pages (Import/export) or record pages without the
detail shell via `BreadcrumbsService.setCrumbs()` in an effect. Effects flush after
NavigationEnd, so the page's richer trail always wins. **No page needs to `clear()` anymore.**

**A route param can never name itself, so layer 1 is not enough for a `:param` route.**
`data.breadcrumb` is a static string; on `/workspace/:section` it can only ever say
"Workspace", which is why changing sections used to leave the strip behind while the URL
moved. Any page whose URL carries a param the user chose must publish layer 2 itself, keyed
off the same signal that renders the body — `settings-page.ts` (Workspace → section),
`list-view.ts` (Lists → list name) and `forms-page.ts` (Forms → form → Edit) are the worked
examples. **The trail must match the URL segment for segment**, root included: a page at
`/workspace/campaigns/:id` publishes `Workspace › Campaigns › <name>`, not `Campaigns › <name>`.

**The first crumb doubles as the visible page title** — `pc-breadcrumbs` renders it
`text-sm font-semibold text-base-content`. List pages therefore do NOT render a visible
in-body title on a desktop screen. On a phone the top bar has no room for the trail, so the page shows
its name itself: `pc-grid-header` and the datagrid do this for their pages, and a bespoke page writes
`<h1 pcPageTitle>` (`PageTitle`, `libs/uxcommon/src/components/page-title/page-title.ts`), which is
visible on a phone and for screen readers only from `sm` up.
Don't reintroduce a visible in-body page title, and don't hand-roll an in-page crumb row.

**The breadcrumb is the only "back" affordance on routed pages.** The first crumb links to
the list; do not add an in-body "Back to …" link or button — edit forms escape via the
header's Cancel action, nothing else. The sanctioned exceptions, all cases where a crumb
routerLink cannot do the job:

- **Empty-state CTAs** — the icon + sentence + action idiom may route "back" as its
  action (`pc-detail-layout`'s own not-found state: "Back to {first crumb}").
- **End-of-flow CTAs** — a wizard's done/error screen offering "Back to import history"
  is a forward action, not header nav.
- **Responsive pane switches** — on a phone the top bar shows no trail, so a page whose list and record
  become two screens has its own way back (the email client's back button, the Forms page's "All forms").
- **Navbar-less public pages** — tokenized routes (the donor portal `/g/:token`, public
  events/forms, the volunteer app's `/t/:token`) have no crumb strip to lean on.

**Title-suffix slot**: tone-colored badges beside the title (a `pc-status-badge`, task
priority badges) project via `[pc-title-suffix]` — the `statusChip` input is fixed
success-tinted and only fits "positive standing" chips. See `newsletter-detail.html`
and `task-view.html`.

For detail views, build a `PcBreadcrumb[]` as a `computed` and pass it as `crumbs`. Convention
(see the `crumbs` computed in `company-view.ts`, `person-view.ts`, `team-view.ts`): first crumb
is the list page with a `route`; **last crumb is the record name with NO `route`** (it renders
as the current page). The record name also becomes the layout `title` — the crumb and the
`<h1>` say the same thing.

```ts
protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
  { label: 'People', route: '/people' },
  { label: this.fullName() || 'Person' },
]);
```

Rules baked into the current design (from the owner's UX judgment, now enforced by the shell):

- **No fake "Home" crumb.** The trail must reflect real hierarchy; the sidebar logo is the way home.
- Title is the **record name**, never a template name ("Person", "Company Profile"). Fall back to
  the entity noun only while data is loading (`company()?.name || 'Company'`).
- Entity type goes in `eyebrow`, not the title.

**The last crumb is also the browser tab title** (`services/tab-title.service.ts`: "Amira Hassan ·
People · pplCRM"), and the shell reads the title out after a page change.

**The shell owns `<main>` and the sidebar's `<nav>`** (`layout/dashboards/dashboard.html`). A page never
adds its own `<main>`.

## Activity log placement (mandatory — CLAUDE.md §4)

Every view that modifies data includes `<pc-record-activities [entity]="..." [entityId]="...">`.
Placement: inside the Activity tab panel on tabbed views
(`company-view.html`, `team-view.html`, `person-view.html`, `household-view.html`).

`entity` and `entityId` are `input.required` (`record-activities.ts`). **`entity` is the DB
table name, not the route** — `'persons'` (route is `/people`), `'companies'`, `'teams'`,
`'households'`. `entityId` is the id of the record on screen (`c.id` inside
`@if (company(); as c)`), not the view's `id()` input: while the next record loads, `id()` already
names that one. Match the table name or the activity feed loads nothing.

## AlertService vs confirm-dialog vs neither

- **`AlertService` (toast)** — fire-and-forget feedback after an action resolves. `showSuccess` /
  `showError` / `showInfo`, each takes one string; `showSuccess` and `showError` also take one
  optional action button, e.g. `{ label: 'Undo', run }` (`alert-service.ts`). Use for "Company
  deleted", load failures, copy-to-clipboard confirmations. Never `window.alert`, never an inline
  banner (CLAUDE.md §4).
- **`ConfirmDialogService`** (imported in views from `../../../services/shared-dialog.service`,
  which re-exports `@uxcommon/components/confirm-dialog.service`) — a blocking decision the user
  must make before you proceed. `confirm()` returns `Promise<boolean>`; `variant: 'danger'` for
  destructive actions (`confirm-dialog.service.ts`). Also `alert`, `prompt`, `choose`.
  Canonical destructive flow (`company-view.ts`):

  ```ts
  const confirmed = await this.dialogs.confirm({
    title: deleteTitle('company', this.company()?.name), // shared/delete-title.ts
    message: 'Employees keep their person records. Only the employer grouping clears.',
    variant: 'danger',
    confirmText: 'Delete company',
  });
  if (!confirmed) return;
  ```

- **Neither** — reversible, low-stakes actions (opening a tab, navigating to Edit). Don't gate
  navigation behind a confirm.

Rule of thumb: **irreversible or lossy → confirm dialog first, toast after. Reversible → just do it,
toast if there's a result worth reporting.**

## Editors of public pages

The editors of the donation page (`fundraising-form`), the event (`event-form`) and the shift
(`shift-form`) share one arrangement. They do not use `pc-card`.

- Settings on the left, in sections headed by `<h2 class="pc-eyebrow">`.
- On the right, a sticky column: `pc-public-link-panel`, then a live preview of the public page fed
  by the unsaved form values. The panel is `[compact]`, and on a new record it has no address and
  says "Create the … to get its link." through `unavailable`.
- Below the breakpoint it stacks, settings first. The donation editor splits at `lg`
  (340px settings, the preview flexes); the event and shift editors split at `xl` (the settings flex,
  420px preview), because the ticket table needs about 540px.
- The preview says only what the editor knows. `pc-event-render` shows "N of N left" on a new
  record and "N in total" on a saved one, because the editors do not load how many people are coming.
- The header eyebrow is the kind of record ("Donation page", "Event", "Shift"), on new and on edit.

The preview components are `pc-form-render` (`/f/:slug`), `pc-donation-render` (`/d/:slug`) and
`pc-event-render` (`/e/:slug` and `/v/:slug`). Each looks like its public page, takes no clicks or
focus and has nothing `disabled`; change it together with the page it draws.

## Review checklist (run before shipping a page change)

The owner's bar: a first-time user should think the page is beautiful, because sloppy UI reads as broken.
Every page must answer three orientation questions:

- [ ] **Where am I?** Title is the record's real name (not a template label); entity type is the
      `eyebrow`; a leading `icon` if the entity has one.
- [ ] **Where was I?** Breadcrumb trail is real hierarchy, first crumb links back to the list, last
      crumb is this record with no link, no fake "Home".
- [ ] **Where am I going?** Counts shown before clicks — tabs carry counts
      (`{ id: 'people', label: 'People', badge: this.employeeCount() || undefined }`, see
      `company-view.ts`); prev/next pager shows "N of M
      filtered" when a grid handed off context.
- [ ] `pc-detail-layout` is the frame (no hand-rolled page shell), fed `[gate]="_loading"` and a
      bare `[hasRecord]="!!record()"` — never a hand-derived loading/not-found boolean; body
      guarded on the record existing.
- [ ] Prev/next wired via `injectRecordNavigation` + bound through to the layout, or deliberately
      omitted (fine — pager self-hides with no context).
- [ ] `<pc-record-activities>` present with the correct **DB table name** as `entity` and the id of
      the record on screen as `entityId`.
- [ ] Destructive actions go through `ConfirmDialogService.confirm({ variant: 'danger' })`; feedback
      via `AlertService` toasts — never `window.alert` or inline banners.
- [ ] **Semantic DaisyUI tokens only** — `text-base-content`, `bg-primary`, `badge-neutral`, etc.
      No hardcoded Tailwind hues (`text-teal-500`, `text-amber-500`, `bg-[#0a66c2]`) — they break
      the dark theme.
- [ ] **Disclosure over suppression** — a disabled control says _why_ (or is hidden if it would be
      misleading); buttons state exactly what they do; no hover-only affordances; no dead/misleading
      affordances (e.g. a bookmark star on a record page that doesn't bookmark the record).
- [ ] Sentence case, one modal idiom (the dialog service), one empty-state pattern
      (icon + plain sentence + action).
- [ ] **Button vocabulary** (UX-GUIDELINES §4b): main action `btn-primary` right-most and one per
      surface; cancel `btn-outline btn-accent`; secondary `btn-outline btn-primary`; the middle
      button of a row of three `btn-soft btn-primary`; archive
      `btn-outline btn-warning`; delete `btn-outline btn-error`; create labels are "New {noun}".
      No `rounded-*`/decoration utilities on buttons.
- [ ] **Body text is `text-xs`** — no `text-sm`/`text-base`/`text-[13px]` body copy
      (UX-GUIDELINES §8; `text-sm` only for `pc-detail-item` values and weighted section headings).
- [ ] **List pages use `pc-grid-header`** (title + count sentence + actions projected right) —
      never a hand-rolled h1 + button row. Datagrid pages get it via the grid itself.

Then run `/verify` and the quality gate (see `pplcrm-quality-gate`).

## Non-goals

- **The app-wide design doctrine** (why the three questions, disclosure over suppression,
  guide-don't-error, the color/copy/idiom contract for _all_ surfaces, proposing new design
  work) → **`pplcrm-design-principles`**. This skill is its detail-page enforcement arm.
- **Component-internal conventions** — `signal()`/`computed()`/`effect()`, the `form()` helper,
  `createLoadingGate()`, `pc-icon` name/size rules → **`pplcrm-angular-components`**. (This skill
  uses those but doesn't teach them.)
- **Adding a whole new entity end-to-end** (schema → migration → tRPC → routing → experience) →
  **`pplcrm-add-entity`**.
- **Zod schema shapes** feeding the edit form → **`pplcrm-schemas-validation`**.
- **Generic review/verify workflow** → the `/code-review` and `/verify` slash commands.
