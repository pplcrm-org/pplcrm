---
name: pplcrm-forms
description: "The 'living funnel' Forms experience — the web_forms lifecycle (draft/published/archived), the FormField model + normForm() email-identity invariant, the three-mode forms page (browse / New-form stepper / live edit), form_submissions, the public /f/:slug page, and why donation forms stay on /d/:slug. USE WHEN editing anything under experiences/forms, the web-forms backend module, web_forms / form_submissions schema, the public form page, or reconciling forms with donations. EXAMPLES: 'add a field type to forms', 'why is the email field locked', 'the public /f/:slug page 404s'."
---

# pplCRM Forms (living-funnel model)

A form is a **living page with a lifecycle**, not a static field editor. Status is the single source
of truth: `draft → published → archived` on `web_forms.status` (there is no boolean). The old
grid + form-editor model is gone; `forms-grid.ts` and `form-editor.ts` were deleted.

## The five product rules (resolve most design questions)

1. **Email is the identity key.** Every form always has an `email` field, always on + required. A
   submission upserts a person by email. Enforced server-side by `normForm()`, not just the UI.
2. **One verb per state transition.** Publish / Unpublish / Archive / Restore / Delete — five distinct
   tRPC mutations, never a status dropdown. Restore always lands in **draft** (reopening a link is a
   deliberate act).
3. **Archive, don't delete.** `deleteDraft` hard-rejects unless `status='draft' && submissions=0`;
   everything else is archived (public link → closed notice, data intact).
4. **Responses are people.** `form_submissions` (answers jsonb + `person_id` FK) is written inside the
   existing submit transaction; the Responses tab links each row to the person record.
5. **Types are chips, not nav.** `type ∈ signup|pledge|rsvp|request|survey` is a creation template +
   display chip. One Forms page. The stored types `pledge` and `rsvp` are SHOWN as **Promise to give** and
   **Headcount** (2026-12-27: "Pledge" and "RSVP" read as the monthly pledges of Donations and the
   registration of Events). The chip takes its text from the template card's title (`typeChip`).

## Where things live

- **Shared model** — `libs/common/src/lib/schemas/web-forms.schema.ts`: `FormFieldObj`
  (`{ key,label,type:'text'|'area'|'select'|'checks'|'checkbox',options?,placeholder?,help?,on,required }`;
  `checkbox` is one yes/no box, submitted as `'yes'`),
  `FORM_TEMPLATES`, `fieldsForTemplate(type)`, and **`normForm(rawFields)`** — the single source of
  truth that coerces stored JSON into a valid `FormField[]`, guarantees name+email exist, **forces
  email on+required**, and appends the standard optional catalog (`FORM_STANDARD_CATALOG`:
  mobile/street1/city/zip, and the `yard_sign` checkbox that makes a delivery request). Both API
  and editor call it, so the preview always matches what saves. New lifecycle schemas: `CreateFormObj`,
  `UpdateFormObj`, `FormSubmissionObj`. Legacy `AddWebFormObj`/`UpdateWebFormObj` still exist for the
  donation path.
- **Backend** — `apps/backend/src/app/modules/web-forms/`: `controller.ts` (lifecycle methods; it
  delegates `submitFormPublic` + `getPublicFormBySlug` to `services/public-submission.service.ts`,
  whose `submitFormPublic` is a sequence of stage calls — the stages that touch no database are
  functions in `services/public-submission.stages.ts`, the steps inside the write transaction are
  functions in `services/public-submission.writes.ts`). **`submitFormPublic` carries the `forms` plan gate
  (2026-07-27)** — right after the published-status check, so BOTH the keyless embed and the keyed
  server-side submit are covered in one place. A visitor gets the "This form is closed" notice
  (`hasPlanFeature` → `closedError`, a `PublicPageClosedError`); a submission with the workspace's
  own API key, and a sign-up sheet entry, get `assertPlanFeature(db, tenantId, 'forms')`, which names
  the plan. The
  tRPC router gates authoring only, which meant a downgraded tenant could not edit a form but every
  already-embedded form kept quietly accepting submissions. Consequence for specs: a tenant row must
  seed `subscription_plan: 'grassroots'` or every submission test fails on the gate. **List
  targeting** lives in the `map_web_forms_lists`
  join table (FK ON DELETE CASCADE — source of truth; the controller write paths sync it via
  `syncTargetLists` and the submit path reads it). The JSONB `web_forms.target_lists` column is
  legacy dual-write only, slated to drop. `target_tags` stays JSONB deliberately: it holds tag
  _names_ with get-or-create-at-submit semantics, not ids. `repositories/web-forms.repo.ts`
  (`listForms`/`getFormSubmissions`/`countSubmissions`/`slugExists`/`getBySlugPublic`),
  `trpc.router.ts` (`list`/`getForEdit`/`create`/`updateLive`/`publish`/`unpublish`/`archive`/
  `restore`/`deleteDraft`/`submissions`), `routes/web-forms-public.route.ts` (public REST, all under
  the `/api/forms` prefix and ALL tenant-scoped by slug via `lib/public-tenant.ts`:
  `GET /f/:slug` JSON config for the SPA page, `GET /d/:slug` server-rendered donation page,
  `POST /submit/:slug` for both. There are **no UUID-keyed public routes** — `/view/:formId` and
  `/submit/:formId` were removed in the tenant-subdomain URL convergence, July 2026).
- **Frontend** — `apps/frontend/src/app/experiences/forms/ui/`: `forms-page.ts/html` (the three-mode
  shell: browse, in-page New-form flow — a 2-step stepper of template cards then a name, no dialog —
  and live edit). **The URL, not a signal, decides which mode and which form** — see "The Forms URL
  contract" below. `form-render.ts` (the preview card of the pane and the editor; it must look like `public-form.ts`, so it
  takes no clicks but nothing in it is `disabled`),
  `public-form.ts` (the unauthenticated `/f/:slug` page, registered in `app.routes.ts` — NOT the
  dashboard shell). The same component is the form inside the one-page website: with
  `embeddedSlug` it renders the form alone and prefixes its field ids with the slug (see `pplcrm-website`). `services/forms-service.ts` carries both the legacy grid contract and the new
  lifecycle methods.

## The New form preview asks the server for its fields

The name step of `/forms/new` previews the draft. Its fields come from `webForms.templateFields`
(`controller.templateFields` → `draftFields`, the same function `createForm` stores from), because a
survey's issue checklist is the campaign's own `canvass_issues`, which the browser does not have.
`fieldsForTemplate(type)` stands in until the answer arrives or when it cannot be read. Change what a
draft starts with in `draftFields`, and the preview follows.

## The public pages share one frame

- **SPA pages** (`/f`, `/e`, `/v`, `/volunteer`, `/g`, `confirm-subscription`): `apps/frontend/src/app/shared/components/public-page/`
  has `pc-public-page` (frame, loading, footer), `pc-public-message` (what happened, with the organization's name and
  "Try again") and `pc-public-field` (label, control, autofill, help, error).
- **Server-made pages** (`/d/:slug`, payment result, unsubscribe, tenant approval):
  `apps/backend/src/app/lib/public-page-shell.ts` (`renderPublicPage`, `renderPublicMessage`). The donation texts are in
  `modules/web-forms/routes/donation-page.ts`. The amount on the thank-you page comes from a signed address
  (`paid-amount-link.ts`); without a valid signature the page names no amount.
- **Any other address on the public domain** shows "Page not found" (`routing/public-domain-route.ts`, the first entry in
  `app.routes.ts`). Add a new supporter page there, in `PUBLIC_ROUTE_PREFIXES` (`routing/public-routes.ts`), and in the list in `index.html`.

## Showing a public page inside another website

`apps/frontend/src/app/shared/embed-code.ts` is the one place for this (2027-01-01).

- `framedPageCode(url, title)` makes the code a customer pastes: an `<iframe data-pplcrm-embed>` and a
  one-line `<script>`. `framedPageEmbed(...)` wraps it as the `embed` of `pc-public-link-panel` for a page
  with one code. Forms offer it as **The form as it is** beside **Plain HTML**; events (`event-form`,
  `event-view`) and shifts (`shift-form`, `shift-view`) offer only the frame. Donation pages keep their
  own HTML form (`fundraising-form.ts`, `form-view.ts`): `/d/:slug` is sent by the API, which forbids framing.
- **The frame fits itself.** The framed page and the customer's page are on different addresses, so
  `pc-public-page` (every `/f`, `/e`, `/v` page) calls `reportFrameHeight`, which posts
  `{ type: 'pplcrm:height', height }` to the page around it, and the pasted script sets the frame's
  height. It measures `#content`, not the `min-h-screen` background around it: the background fills the
  frame, so its height could never shrink again. The script only acts on a message whose `source` is
  the window of a frame marked `data-pplcrm-embed`.
- **Pasted code is out of our hands.** A customer's page keeps the code it was given. Keep the message
  type and the attribute name; a change to either leaves every frame already pasted at its start height.
- A builder that removes scripts (or puts the code in its own frame: Wix, GoDaddy, Google Sites) leaves
  the frame at 640px with its own scroll bar. The help article `website-embed` says what to do in each
  builder; `pc-public-link-panel` links to it under the code.
- The Plain HTML form carries the hidden `_hp` field (`HONEYPOT_FIELD`), like the donation HTML.
- Headless Chromium draws a frame from another site at half size when `deviceScaleFactor` is 2. Drive
  this with `deviceScaleFactor: 1`.

## Fields on the public pages

- **Input type and autofill** come from `contactFieldInput(key)` (`libs/common/src/lib/contact-field-input.ts`).
  The form page, the event page and the server-rendered donation page all use it, so a new contact field
  goes in that table once.
- **Checking before sending** on the form and event pages: `answerErrors()` and `focusFirstError()` in
  `apps/frontend/src/app/shared/public-answers.ts`. The send button stays enabled; pressing it shows the
  errors under the fields and puts the cursor in the first one.

## Non-obvious traps

- **Sending a form is consent to email, unless the form asks.** A form that has `FORM_NEWS_FIELD` (`email_updates`, today
  only the website's ready-made contact form) subscribes only people who tick it, and nobody while it is switched off
  (`consentsToEmail` in `public-submission.stages.ts`). Do not add it to `FORM_STANDARD_CATALOG`: `normForm` would put
  it, switched off, on every form, and none would subscribe anyone.

- **The public submit body is validated and then filtered to the form's own fields.**
  `POST /api/forms/submit/:slug` is unauthenticated, so `submitFormPublic` now (a) parses the body
  with `FormSubmissionPayloadObj` (`libs/common/src/lib/schemas/web-forms.schema.ts`: at most
  `FORM_SUBMISSION_MAX_FIELDS` answers, `FORM_SUBMISSION_MAX_KEY_LENGTH` per key,
  `FORM_SUBMISSION_MAX_VALUE_LENGTH` per answer; scalars coerced to string, objects/arrays
  rejected) and (b) **drops every key the form's own `fields` list does not claim**, via
  `allowedPayloadKeys` + the `ANSWER_KEY_ALIASES` table (`allowedPayloadKeys` and
  `DONATION_ALWAYS_FIELDS` live in `services/public-submission.stages.ts`, the alias table in
  `lib/public-submission.ts`). Consequences: adding a field to a
  template is not enough for its answer to be stored — the key must be in that form's saved
  `fields`; and a stale embed's extra hidden input is discarded silently rather than erroring.
  `email` and the `_hp` honeypot are always accepted; donation forms additionally always accept
  `DONATION_ALWAYS_FIELDS`, which must stay in step with `ALWAYS_REQUIRED` in
  `routes/donation-page.ts`. The route also caps the body at 64 KiB, under the server-wide
  1 MiB limit.
- **Matching an existing person is a LINK, not permission to edit them.** When the submitted email
  matches a contact, the submit path may only fill a `first_name`, `last_name` or `mobile` that is
  currently empty. It does **not** re-point their `household_id` (so no household is created for an
  existing person's submitted address), does **not** append to their `notes` (the answers are on
  the `form_submissions` row instead), and does not run an UPDATE at all when nothing needs
  filling. A brand-new person is still created with a household resolved or created from the
  submitted address — that path must not be broken while tightening this one.
- **Two rate limits per visitor, on purpose.** The in-memory per-IP window (5/minute, `lib/rate-limiter.ts`)
  smooths bursts; a durable per-tenant-per-IP window (30/hour, `lib/durable-rate-limiter.ts`,
  counters in Postgres) bounds sustained abuse across deploys and replicas. The durable one fails
  OPEN on a database error, which is why the in-memory one is kept in front of it. Specs that
  submit repeatedly must clear `rate_limits` rows keyed `web-form-submit:<tenantId>:%`.
  Two more durable limits count per workspace, whatever the address: accepted submissions in a day
  (`WORKSPACE_DAILY_SUBMISSION_LIMIT` = 10,000, key `web-form-day:<tenantId>`) and donation checkouts
  started in an hour (30, key `donation-checkout:<tenantId>`). A submission with the workspace's API
  key and a sign-up sheet entry skip the visitor and daily limits (`skipsVisitorLimits`).
- **Two field shapes coexist.** New forms store `FormField[]` objects; donation/older forms store the
  legacy `string[]` (`"mobile:required"`). Any code reading `web_forms.fields` must handle both — see
  the required-field validation in `submitFormPublic` and `normForm` (which silently drops non-object
  entries).
- **A gift remembers its donation page (2026-12-27).** `donations.web_form_id` and
  `donation_pledges.web_form_id` (nullable). The form id travels like `formMailJobId`: Stripe metadata `formId`
  (in Mock Mode the success address carries `form_id`), then `resolveGiftPage` in `donations.service.ts`,
  which keeps only a donation-type form of the same workspace and otherwise stores null without failing. A monthly
  installment copies its pledge's value. Staff-entered gifts, staff checkouts and older gifts are null (no
  backfill). `donations.getPageTotals` (ledger rules: succeeded gifts, `kept_amount`, per currency, campaign pin)
  feeds **Gifts** and **Raised** on the Donation pages tab and the page view.
  A public monthly gift in Mock Mode is recorded as a pledge: its success address carries
  `monthly_amount_cents` and `mock_sub_id`, and the success route confirms a pledge when both are there.
- **Donations are separate, on purpose.** `form_type ∈ donation|recurring_donation` keeps the legacy
  `add`/`update` path, the Stripe checkout in `submitFormPublic`, and the `/donation-pages`
  (fundraising) UI. **Since 2026-12-27 donation pages are NOT in the Forms list or pane**: they are the
  **Donation pages** tab of Donations (`/donations/pages`, `donations/ui/donation-pages-page.ts`), whose rows
  open `/donation-pages/:id` (`form-view.ts`) and `/donation-pages/:id/edit`. `forms-page.ts` drops them from
  the list answer, sends an old `/forms/<donation id>` on to `/donation-pages/<id>` and the old
  `/forms?show=donation-pages` on to `/donations/pages`. The rest of this bullet describes the Forms pane as
  it was before that, kept for the mechanics of the donation model. `listForms` **now includes donation types** (the old `form_type not in (...)`
  filter was removed) so every form shows in one list. Selecting a donation form previews it
  **inline in the same pane** as every other form — a read-only card rendered by `pc-donation-render`
  (`donation-render.ts`, also the preview of the fundraising editor), which mirrors the fixed `/d/:slug` shape (amount + contact + address) rather
  than the normalized standard-form `fields`. The pane's chrome is donation-aware: no Form/Responses
  tab (donations don't write `form_submissions`), the public-link row points at `/d/:slug`
  (`publicUrl()` branches on `isDonationForm`), no embed code is offered, and an **Edit donation
  form** button (`openDonationEditor()`) hands off to the Stripe-backed fundraising editor at
  `/donation-pages/:id/edit`. `typeChip()`/`isDonationForm()` still render a **Donation** chip and the
  list row shows its type without a response count. `form_submissions` is
  still **not** written for them, and their public page is still `/d/:slug`. `type` (the template
  chip) is NULL for donation forms. Don't merge the two field/type sets — the editor and public
  rendering stay separate.
  Every form (donation included) now has a NOT NULL per-tenant-unique `slug` (legacy `addForm`
  generates one via `uniqueSlug`; NULLs were backfilled by `2026-07-29-b-web-forms-slug-backfill`).
  Donation forms render only on the server-rendered `GET /api/forms/d/:slug` page (it has the amount
  field + Stripe); `getPublicFormBySlug` deliberately 404s them so they never render on the /f/ SPA
  page without an amount field.
- **`status` mapping.** The legacy add/update path accepts `active` and maps it to `published`
  (`mapLegacyStatus`), because the fundraising UI still sends `active`. The DB CHECK only allows
  `draft|published|archived`; the column default is `draft`.
- **Every public route resolves the tenant from the subdomain, then scopes the lookup.** Form slug
  is unique **per tenant**; the tenant is identified by the Host (`<tenantSlug>.<baseDomain>`, base from
  `env.publicBaseDomain` / `environment.publicBaseDomain`, default `localhost` in dev). Routes read
  `?t=<tenantSlug>` (the SPA passes its own subdomain — robust across hosts) or fall back to the Host,
  via the shared **`apps/backend/src/app/lib/public-tenant.ts`** (`resolveTenantFromRequest`,
  `tenantSlugFromHost`, `publicOrgName`; the `tenants` table is tenant-safety allow-listed), then call
  the **tenant-scoped** `getBySlugPublic(tenantId, slug)`. There is no cross-tenant form query — do not
  reintroduce one. Tenant slugs are DNS-safe, globally unique, chosen at signup and changeable later
  (see "The workspace's address" below), exposed to the SPA via
  `currentUser.tenant_slug`, and used to build public URLs via the shared frontend helper
  `apps/frontend/src/app/shared/public-pages.ts` (`publicPageUrl` → `https://<tenantSlug>.<base>/f/<formSlug>`;
  event pages use `/e/<slug>`, volunteer pages `/volunteer` + `/v/<slug>` — same model, see the
  events/volunteer-events modules). Ships behind wildcard DNS + cert; in dev, `<slug>.localhost` works
  in Chrome.
- **`full_name` split.** New forms collect one `full_name`; `submitFormPublic` splits it on the last
  space into first/last so the person record still gets a name. The person model has no full_name.
- **Live edit has no Save.** `forms-page` debounces `forms.updateLive`; every control mutates
  immediately and the preview re-renders. The form name and the redirect address are checked when the
  person leaves the field, with the message under it; an invalid value is not sent, and the autosave
  while typing shows no toast. The confirmation-email dialog is the exception
  (explicit Save). The public address and the embed codes are one `pc-public-link-panel` above the preview
  (`linkUnavailable` / `embedCodes`). The New form page and the editor have a `pc-detail-header`; Archive and
  Delete draft are in its ⋯ menu. That header clears the breadcrumb trail when it goes away, so the page
  publishes its own trail after each render.

## The private preview link of a draft (2027-01-08)

`web_forms.preview_token` (random, NULL = off; helpers in `lib/preview-link.ts`, shared with the
website). `webForms.sharePreview` makes it (an existing word is kept; donation pages too, since 2027-01-09),
`webForms.stopPreview` clears it. `GET /api/forms/f/:slug?preview=<word>` (`PREVIEW_LINK_PARAM`)
answers a **draft** as `{ status: 'open', preview: true, form }` with `no-store`; a wrong or cleared
word, an archived form or a Free plan is the ordinary `closed`. A published form ignores the word.
`public-form.ts` then shows a bar, disables the button and marks the page private; submitting to a
draft is refused by the server whatever the page does. The word must never be in a public answer:
`getPublicFormBySlug` picks its fields by name, so keep it that way.

**Donation pages and events (2027-01-09).** A draft donation page uses the same column: `GET
/api/forms/d/:slug?preview=<word>` draws it with a notice, a disabled button, no page script and no
security check, and skips the residency gate (it takes no money); the control is in
`fundraising-form.html`, and the link is the page **as last saved**. An unpublished event has
`events.preview_token` (`events.sharePreview` / `events.stopPreview`, `GET
/api/event-pages/e/:slug?preview=<word>` answers with `preview: true`); the control is in
`event-view.html` and `public-event.ts` shows the bar. `rsvpPublic` only finds published events.
**Shifts have no preview link**: a shift's `/v/:slug` page is live from creation, and `is_private`
only keeps it off the public list.

**Trap:** `/f/:slug` is a routed page and the router sets every input it has no value for to
`undefined` (`withComponentInputBinding`). Compare such inputs with `== null`, never `=== null`:
`embedded` once read `undefined` as "inside another page" and the form lost its frame.

## The Forms URL contract

`apps/frontend/src/app/experiences/forms/forms-url-matcher.ts` maps four URLs onto **one** route
config (registered as the single child of the `forms` route in `dashboard.routes.ts`):

| URL                          | route params                       | page state                                             |
| ---------------------------- | ---------------------------------- | ------------------------------------------------------ |
| `/forms`                     | —                                  | wide: first form auto-selected; phone: the list alone  |
| `/forms/new`                 | `formMode='new'`                   | the New-form stepper                                   |
| `/forms/new?template=<type>` | `formMode='new'`, query `template` | step 2 of the stepper: name + preview of that template |
| `/forms/:id`                 | `formId`                           | that form, read-only preview                           |
| `/forms/:id/edit`            | `formId`, `formMode='edit'`        | that form, live editing                                |

Things that will bite you here:

- **The New-form step is in the address too.** `selectTemplate`/`backToTemplates` only navigate;
  `applyRoute` reads the `template` query input (step 2 when it names a template card, else step 1), so
  the browser's Back goes from the name step to the cards. Step 2 shows the name beside a
  `pc-form-render` preview built from `fieldsForTemplate(type)`, and its on-page back link is
  "All templates", not "All forms".
- **Only real form templates are cards (2026-12-26).** Donation pages, event pages and volunteer shifts
  used to be cards in the same grid that jumped into another module's editor, whose Cancel then landed on
  that module's list. They are now plain links under "Made somewhere else" (`ELSEWHERE_LINKS`) to
  `/donations/pages`, `/events` and `/shifts`, where each has its own New button. Don't add a card that
  leaves the Forms flow.
- **Below `lg` the list and a form are two screens** (`sideBySide`, `showsList`, `showsForm` in
  `forms-page.ts`): `/forms` is the list, `/forms/:id` is that form alone with an "All forms" link, because
  the top bar shows no trail on a phone. So `reconcileUrlWithLoadedForms()` opens the first form only when
  they are side by side.
- **One route config, not four siblings, on purpose.** `CustomRouteReuseStrategy.shouldReuseRoute`
  keeps a component only while `future.routeConfig === curr.routeConfig`. Split these into sibling
  routes and every click in the left column destroys and rebuilds the page, refetching the whole
  form list.
- **Params are `formId`/`formMode`, not `id`/`mode`.** `withComponentInputBinding()` binds route
  params onto same-named inputs and the page already owns an internal `mode` signal.
- **The URL is the source of truth.** `select`/`enterEdit`/`exitEdit`/`openNewForm`/`cancelNewForm`
  only navigate; `applyRoute()` is the single place that writes `selectedId`/`mode`, and it never
  navigates (that would loop). Add a new mode by extending the matcher AND `applyRoute`.
- **`reconcileUrlWithLoadedForms()` runs once, after the list loads** — the list isn't known when
  `applyRoute` runs, so bare `/forms` → `/forms/<first>` and a dead `/forms/<gone>` → the first form
  both happen there, always with `replaceUrl` so neither lands in back history.
- `select()` flushes the debounced patch itself, before navigating, so a queued edit survives a
  blocked navigation. `flushPatch` targets the captured `pendingPatchId` either way.

Covered by `forms-url-matcher.spec.ts` (the matcher) and `dashboard.routes.spec.ts` (the URLs
resolving against the real route table).

## Donation-forms convergence — decided, deferred (2026-07-08)

Spec §12 (Fig. 15) describes donations as folding into the Forms living-funnel model — a
"donation" template alongside signup/pledge/rsvp/request/survey. The app deliberately does **not**
do this today; the tradeoff was re-examined and the decision was to **keep them separate for now**
rather than converge in the same change that shipped the Donations page/dialog work. Concrete
reasons, so the next agent doesn't have to re-derive them:

- **Two field shapes are incompatible today.** Living-funnel forms store `FormField[]` objects;
  donation forms store the legacy `string[]` (`"mobile:required"`). Converging means either
  migrating every donation form's stored fields or teaching `normForm()`/the editor to branch on
  form_type forever — either way it's a real migration, not a template addition.
- **Donation forms carry Stripe checkout logic baked into `submitFormPublic`** and render via a
  **server-rendered** page (`GET /api/forms/d/:slug`) because they need an amount field + Stripe
  Elements that the SPA's `/f/:slug` client page doesn't support. `getPublicFormBySlug`
  deliberately 404s donation types so they never hit the SPA page without an amount field.
  Converging requires either bringing Stripe Elements into the SPA form renderer or keeping a
  parallel render path forever — both are their own design/build effort.
- **`form_submissions` isn't written for donations** — the donation ledger is
  `donations`/`donation_pledges`, not `form_submissions`. (Donation forms now appear in the Forms
  _list_, but their row shows no response count, and their responses
  are not reconciled into the Responses tab.) Fully unifying the response view still means reconciling
  two different response models, not just two field shapes.
- **The donation-collection UX changed underneath this decision.** The Donations work added the Fig. 15
  "Record donation" dialog (`record-donation-dialog.ts`) for offline gifts and rebuilt the
  Donations page stats/table to match spec — i.e. the _product_ gap the spec cared about (no way
  to record a gift by hand) is now closed without touching the forms model at all. That lowers the
  urgency of convergence: the spec's donation-recording story works today via `/donation-pages`
  (fundraising) for public giving pages and the new dialog for offline gifts. The dialog is used on the
  Donations page and on a person's Donations tab, which passes the donor to `open(donor)`. That tab's
  other button, "Take a card payment", is a separate flow that ends on Stripe Checkout.

**What shipped instead:** the "New donation page" action (on the Donations page and the donation-pages-only
empty state of Forms, not the New-form picker) links to the existing
`/donation-pages/add` (fundraising) creation flow — the one true "create a donation page" path
today. (Until 2026-12-27 a "Donation pages" button on Donations opened `/forms?show=donation-pages`; that
list is now the Donation pages tab of Donations.) It was the Forms list
narrowed to donation pages. No dead end, no new UI invented.

**Reversed 2026-12-27 (owner found one list for two kinds of page confusing):** donation pages left the
Forms list for the Donation pages tab of Donations. What follows is history.

**Partially shipped (light surfacing, 2026-07-15; inline preview added 2026-07-20):** donation forms
_appear_ in the Forms list (`listForms` no longer filters them; no response count) and now **preview inline** in the same pane as every other form via
`pc-donation-render`. They remain **not** editable inline (the **Edit donation page** button opens the
fundraising editor at `/donation-pages/:id/edit`) and still do **not** render on `/f/:slug` (their
public page stays `/d/:slug`). This closes the "see and preview all my forms in one place" gap without
touching the field model, Stripe, or the public render path.

**Full convergence is still deferred.** Revisit when the Forms field model natively supports a
payment-type field (amount + a Stripe Elements-equivalent widget) AND the public page architecture can
serve both the SPA (`/f/:slug`) and payment (`/d/:slug`) cases from one route. Until then, treat
"donation forms are _edited/rendered_ like living-funnel forms" as **won't-fix by design**, not a bug —
the non-obvious traps below explain the mechanics.

## Campaigns (§15) — how forms interact with contexts

- `web_forms.campaign_id` (NOT NULL): every form belongs to one campaign context. `createForm`
  stamps the caller's active context (frontend `FormsService.createForm`); backend falls back to
  the office via `CampaignsRepo.resolveForWrite`.
- **Submissions write consent into `campaign_subscriptions` for the FORM's campaign**, not the
  legacy `persons.opt_in_status` (dropped 2026-07-15 migration). Double opt-in → `status='pending'`;
  the confirm link flips every pending row for the person to `subscribed` (allowed even if the
  campaign was archived meanwhile). An existing row wins over a re-submit (`ON CONFLICT DO NOTHING`).
- **Someone who unsubscribed is never subscribed by a submission** (owner decision 2026-12-24): anybody can
  type somebody else's address. `recordFormConsent` then stores nothing and queues the confirmation email, also
  when double opt-in is off, within the daily limit of `maySendConfirmationLink` (a trusted API key does not
  bypass it here). The click subscribes only the campaign of that form and ends the organization-wide opt-out,
  unless the person unsubscribed after the link was made. The response to the visitor is the same for everybody.
- Donation-form submits no longer apply a `donor` tag: donor is DERIVED from the donations table.
- The forms grid filters by the active context (`options.campaignId` → web-forms repo).
  See `pplcrm-campaigns` for the full contexts model.

## Sign-up sheet mode (a form on a volunteer's tablet, 2026-12-26)

A published non-donation form can be shown on a volunteer's tablet at a stall (`/s/:code` in
`apps/companion`), one member of the public after another, also with no connection. Campaign add-on
(`planFeatureGate('forms')` + `planFeatureGate('companions')`).

- **Backend** — `apps/backend/src/app/modules/stall/`: `StallLinksService` (staff tRPC router
  `stallLinks`: `forForm`, `create`, `revoke` (admin/owner), `reviewList`, `acceptReview`,
  `discardReview`, `waitingForVolunteer`) and `StallDeviceService` (REST `GET /api/stall/:code`,
  `POST /api/stall/:code/entries`, in `routes/stall-public.route.ts`). Shared schema:
  `libs/common/src/lib/schemas/stall.schema.ts`. Migration `2026-12-26-stall-sign-up.ts`
  (`stall_links`, `stall_devices`, `stall_review_entries`, five provenance columns on
  `form_submissions`, `companion_ops` scope `'stall'`).
- **The stall module imports no other module** (`local/no-new-cross-module-import`). It declares the
  methods it calls on web-forms, companion-access and notifications as interfaces in
  `modules/stall/ports.ts`; `modules/stall.wiring.ts` (outside every module) builds the one
  `StallController` with the real objects, and `modules/trpc.ts` (`createStallLinksRouter`) and
  `routes.ts` (the `controller` plugin option) use it. A new call into another module = a new method
  on a port, never an import.
- **No second copy of the submission logic.** An entry runs `PublicSubmissionService.submitFormPublic`
  with `PublicSubmitOptions.origin` (`StallOrigin` in `lib/stall-origin.ts`, shared by both
  modules). `origin` does
  four things and nothing else: `claim(trx)` runs first inside the write transaction and makes a
  retried upload a no-op (`EntryAlreadyAppliedError`); `submittedAt` becomes the consent time
  (`recordFormConsent({ consentAt })`) and `form_submissions.submitted_at`; the row gets
  `source = 'stall'`, `stall_link_id`, `companion_session_id`, `volunteer_person_id`; and the
  notification job is queued with `alertStaff: false` (thank-you email yes, staff alert no).
  Consent source stays `'form'` (owner decision). The bot check and the anonymous IP limit are
  skipped (`skipBotCheck`, `skipIpRateLimit`): the device session is the credential.
- **Per-entry answers** (`StallAckStatus`): `accepted`, `duplicate`, `review` (the tablet deletes
  its copy for these three), `retry`, `refused` (the tablet keeps it).
- **Needs review** (`stall_review_entries`): an entry the form refused at upload, one from a session
  whose access ended (7 days of grace, `STALL_GRACE_DAYS`), or one made after the link was turned
  off. Staff accept (same `submitFormPublic`, original tablet time) or discard (answers erased) in
  `ui/form-stall-review.ts`, shown above the responses. Links are managed in
  `ui/form-stall-links.ts` (the form's **Sign-up sheet** tab).
- **Limits**: 25 entries a request; entries, not requests, are counted: 1,000 an hour per device
  session and 10,000 a day per link (durable limiter); 512 KiB body. Constants in `stall.schema.ts`.
  An entry sets `fromSignUpSheet`, which skips the limits per visitor address and per workspace but
  keeps the daily limit on emails to one address: anyone at the stall can type any address.
- **Deleting a draft form** is refused while one of its sheet entries waits for review
  (`countSheetEntriesWaiting`, counted in the delete transaction); the delete also removes the
  volunteer gates of the form's sheet links (`deleteSheetLinkGates`).
- **`answerErrors()`** moved to `libs/common/src/lib/public-answer-errors.ts` so the tablet checks
  an entry with the same rules as the public page.
- Tests: `modules/stall/stall.spec.ts`, `apps/companion/src/app/stall/*.spec.ts`,
  `experiences/forms/ui/form-stall.spec.ts`. Help article id `sign-up-sheet`.

## After changes

Update the Forms Help Center article (`libs/common/src/lib/help/articles/engagement.ts`, id `forms`) and
run `npx nx test common`. Then the `pplcrm-quality-gate` pipeline. Schema changes
go through `pplcrm-migrations`; new queries through `pplcrm-tenant-safety`.

## The workspace's address (`tenants.slug`, since 2027-01-02)

One name per workspace, `<slug>.pplforms.com`, for every public page (site, `/f/`, `/e/`, `/v/`, `/d/`),
the unsubscribe links in its email, and its sender address on the shared sending domain.

- **Rules, shared by both ends:** `libs/common/src/lib/workspace-address.ts` — 3 to 40 characters,
  lowercase letters, digits and single hyphens, not in `RESERVED_SUBDOMAINS` or the platform's own
  names (`workspaceAddressProblem`, `WorkspaceAddressSchema`, the messages, `suggestWorkspaceAddress`).
- **Sign-up:** step 1 of `auth/signup-page` has a box that follows the organization name until the person
  writes their own; `signUpInputObj.slug` is optional, and `createTenant` falls back to
  `generateTenantSlug` without one. Public query `auth.checkWorkspaceAddress` (rate-limited by IP).
- **Change:** `<pc-workspace-address>` in the Organization section of Workspace settings
  (`experiences/settings/address/`), over `settings.getWorkspaceAddress` / `checkWorkspaceAddress` /
  `changeWorkspaceAddress` (admin or owner; `settings/services/workspace-address.service.ts`).
- **Former addresses are kept, forever:** `tenants.former_slugs` (jsonb `[{slug, at}]`, migration
  `2027-01-02-tenant-former-slugs`). `resolveTenantBySlug` finds a workspace by its current slug or a
  former one (`findWorkspaceAddressHolder` in `lib/workspace-address.ts`), so shared links keep working;
  no other workspace may take one, which is also what stops someone collecting another organization's
  visitors or sending as its old sender address. A workspace may go back to its own former address freely.
- **Limit:** 3 changes to a _new_ address in 30 days (`WORKSPACE_ADDRESS_CHANGES_MAX`,
  `WORKSPACE_ADDRESS_CHANGE_WINDOW_DAYS`), counted from the `at` of the former entries.
- **One lock for every claim:** sign-up and change both take `lockWorkspaceAddresses(trx)` before they
  check, because the unique index covers `slug` only, not the former lists.
- **What a change rewrites:** `communications.default_from_email` when it was the old shared address, and
  `newsletters.from_email` of drafts and pending/scheduled/paused sends. It logs `workspace_address_changed`.
- **Frontend:** the as-you-type check is `shared/workspace-address-check.ts`
  (`createWorkspaceAddressChecker`), used by both screens. After a change the block reloads the signed-in
  user, whose `tenant_slug` every copied link is built from.
