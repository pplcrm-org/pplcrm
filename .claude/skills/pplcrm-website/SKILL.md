---
name: pplcrm-website
description: "The one-page public website of a workspace (`<org>.pplforms.com/`): the `sites` table (one row per workspace), the six templates (church / campaign / office / community / issue / event) and their scoped styles, the `/website` editor, the public `GET /api/site` route, and how the page shows live forms, events, shifts and the donation page. USE WHEN editing anything under experiences/sites or the sites backend module, adding a template or a section, changing what the front page of the public domain shows, or embedding the live form in another page. EXAMPLES: 'add a fourth template', 'why is the website preview different from the live page', 'add a text to the website', 'the root of pplforms.com says Page not found'."
---

# pplCRM one-page website

One page per workspace, at the root of its public address. It is a template filled in with a few
texts, not a page builder: there are no blocks to drag. Added 2027-01-01.

## Where things are

| Part                                                         | Path                                                                              |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Shared model: templates, text limits, defaults, `PublicSite` | `libs/common/src/lib/sites.ts`                                                    |
| Zod input `SaveSiteObj`                                      | `libs/common/src/lib/schemas/sites.schema.ts`                                     |
| Table `sites` (UNIQUE `tenant_id`, RLS)                      | `apps/backend/src/app/_migrations/2027-01-01-sites.ts`                            |
| Backend module (repo, controller, tRPC router, public route) | `apps/backend/src/app/modules/sites/`                                             |
| Upcoming published events for a workspace                    | `GET /api/event-pages/org` in `modules/events/routes/events-public.route.ts`      |
| Templates, container, public page, editor                    | `apps/frontend/src/app/experiences/sites/ui/`                                     |
| Editor's form model (pure functions)                         | `apps/frontend/src/app/experiences/sites/site-editor-model.ts`                    |
| Template styles (global)                                     | `apps/frontend/src/app/experiences/sites/site-templates.css`                      |
| Front-page route on the public domain                        | `publicDomainSiteRoute` in `apps/frontend/src/app/routing/public-domain-route.ts` |
| Help article                                                 | `website` in `libs/common/src/lib/help/articles/engagement.ts`                    |

## Rules that are easy to break

- **The site stores text and choices, never a copy of a form or an event.** `sites` holds the ids of
  up to three `web_forms` rows (main form, email sign-up form, donation page) and two switches. The
  page reads the forms, events and shifts each time it is opened, so they are never stale.
- **A form shows only when it is published and of the right kind.** `SitesController.getPublic` gives
  a slug only then; `previewSite()` in the editor model applies the same rule, so the preview and the
  live page agree. Change one, change the other.
- **Ready-made forms.** A new site starts with a contact form (main) and a newsletter sign-up (updates), defined in
  `libs/common/src/lib/site-ready-forms.ts`. Until the first save the editor holds `SITE_READY_FORM` ('ready') in place
  of the id, and the preview draws the form from its definition (`readyPlaceOf` in the editor model, `definition` on
  `PublicFormComponent`). `SitesController.save` turns 'ready' into a published `web_forms` row in the same transaction,
  or uses the workspace's own unarchived form of that name again. Renaming an entry of `SITE_READY_FORMS` breaks that
  match. A saved site with no form keeps none: null means "taken off".
- **Plan:** a site is on the plans with `forms`. `sites.save/publish/unpublish` are
  `adminOrOwnerProcedure` + `planFeatureGate('forms')`; `sites.editor` (the read) has no plan gate,
  so a workspace that moved to Free still sees what it made. `getPublic` returns null without the
  feature, and the public route answers 404.
- **Saving never changes the status.** `SitesRepo.save` upserts on `tenant_id` and leaves `status`
  alone; only `publish`/`unpublish` set it. Saving a published site changes the live page at once.
- **The picture** must be one of the workspace's own newsletter images (`refuseForeignPicture`
  compares the address with `newsletterImageUrl(...)`). `newsletter-images.repo.ts`
  `isUsedInContent` counts a site's `photo_url`, so the 30-day sweep of unused images leaves it.
- **Text limits live in one table,** `SITE_TEXT_LIMITS` (per text) and `SITE_TEXT_MAX` (per kind).
  The Zod schema, `normSiteContent` and the editor's validator all read it.
- **A new text** needs: `SiteContent`, `SITE_TEXT_LIMITS`, `SiteContentObj`, `normSiteContent`,
  `defaultSiteContent` (every template), `SITE_TEXT_KEYS` in the editor model, a field in
  `site-editor.html`, and the template(s) that show it. `sites.spec.ts` (common) checks the limits
  of every key in the table.

## Templates and styles

- Each template is a component extending `SiteTemplateView` (`site-template.ts`), which holds the
  inputs and the "is there anything to show" computeds. A template shows a section only when it has
  content; in the editor (`preview`) an empty place says what goes there,
  except a form place: with no form it is left out, and a chosen draft form (`DRAFT_ADDRESS`) says it is not published.
- The look is a **scoped DaisyUI theme**, not custom colour classes: `pc-site-view` renders
  `.pc-site[data-site=<template>][data-theme=light]` and `site-templates.css` maps `--color-primary`
  and friends from the site's own properties. That is how the embedded DaisyUI form controls take the
  template's look.
- **Colour schemes.** A template has its own list (`SITE_TEMPLATE_INFO[template].schemes` in
  `libs/common/src/lib/sites.ts`; the lists differ in length). A scheme is every colour of the page
  chosen together: `accent` plus `colours` keyed by the `--site-*` property they set (`ink`, `soft`,
  `ground`, `line`, `band`, `alt`, `alt-ink`, `rule`, `form-btn`, `band-btn`, `field-line`, `grey`…).
  `pc-site-view` sets them all inline (`siteSchemeStyle(siteScheme(template, accent))`).
  - **A site stores only the scheme's `accent`** (`sites.accent`, a hex value; the schema requires it
    to be one of the template's). So an accent is a scheme's identity: never change or drop the
    accent of a scheme in use, or those sites fall back to the first scheme. `sites.spec.ts` (common)
    lists the ones that must stay.
  - **In the style sheet, a colour that differs between schemes is a `var()`, never a value.** The
    values in a template's block are its first scheme's, for a page drawn without one.
  - **Text follows what it sits on:** inside `.site-band` it takes `--site-band-soft`; inside
    `.site-card` (always white) it goes back to the page's own. A button on the dark band takes
    `--site-band-btn` where the scheme's second colour is the band's own.
  - **Adding a scheme:** add it to the template's list; `sites.spec.ts` holds every scheme to its
    contrast (text on page, cards and bands; buttons against their band). Then look at it: the
    numbers do not say whether it looks designed.

- The CSS is a **global file** imported from `apps/frontend/src/styles.css`, because a component's
  styles may be 4 kB at most (`apps/frontend/project.json`). `styles.spec.ts` requires every class
  used in a template to be ruled there or be a Tailwind/DaisyUI class.
- Sizes use **container units** (`cqw`, `@container`), not the window's: in the editor the site is a
  panel. The preview is also drawn at `zoom: 0.6` (`.site-in-preview`) so the panel shows the desktop
  layout.
- Fonts are self-hosted `@fontsource-variable/*` packages (Newsreader, Figtree, Archivo, Public
  Sans, and the display faces Bricolage Grotesque for community, Fraunces for issue, Syne for
  event). Do not load fonts from another host: the privacy page says public pages load nothing from
  third parties.

- **Adding a template** needs: its name in `SITE_TEMPLATES`, an entry in `SITE_TEMPLATE_INFO` with
  its schemes, a `defaultSiteContent` case, a component + HTML in `ui/`, a `@case` in
  `site-view.ts`, a CSS block under `.pc-site[data-site='<name>']`, and a **migration** that
  re-adds `chk_sites_template` with the new name (see `2027-01-04-site-templates.ts`). The common
  spec checks every scheme's contrast; draw each scheme in a browser too.
- **Template-only texts.** `quote` / `quote_by` show on `issue` and `directions` on `event`; the
  editor asks for them only where `SITE_TEMPLATE_INFO[template].uses` says so. They are kept when
  the template changes.
- **The event template's date is live.** `SiteEvent.nextEvent` is the first upcoming published
  event (when events are switched on); it fills the big date and, without a headline, the `h1`.
  `laterEvents` is the rest. There is no stored date and no map (nothing loads from third parties).
- `templateForMode`: a non-profit workspace starts on `community`.
- **Editor sections** are `<pc-disclosure [section]="true">`, closed except **Top of the page** (and
  **Template** on a new site). A new one needs a `[status]`
  (`statuses` in `site-editor.ts`) and a line that says how to add what it shows.
- **Private preview link.** `sites.preview_token` (random, NULL = off) lets someone who is not signed
  in see the saved site, published or not, at `https://<address>/?preview=<word>`
  (`SITE_PREVIEW_PARAM`). `sites.sharePreview` makes it (an existing word is kept),
  `sites.stopPreview` clears it. `GET /api/site?preview=` answers through
  `SitesController.getPreview` with `no-store` and `noindex`; a wrong or cleared word is the same
  404 as no site. `PublicSiteComponent` shows it `inert` under a bar and marks the page private, and
  the pplforms Worker serves `/?preview=` as the plain (noindex) shell.
- **Two previews.** `[preview]="true"` is the editor's panel: drawn at `zoom: 0.6`, empty places say
  what goes there, forms send nothing. `[inert]="true"` is the full-page preview (the **Preview**
  button, an overlay in `site-editor.html`): the page exactly as a visitor gets it, at full size,
  with forms that send nothing. Both draw the editor's current fields, saved or not. The phone
  size is a 390px holder; it works because the site sizes itself by container units.

## The live form inside the page

`PublicFormComponent` (`experiences/forms/ui/public-form.ts`) has an embedded mode: `embeddedSlug`,
`tenant` and `inert`. Embedded, it renders the form alone (no `pc-public-page`, no heading, no page
title), names the `<form>` with `aria-label`, and prefixes its field ids with the slug
(`answerId(key, scope)`) so two forms on one page do not share ids. `inert` (the editor's preview)
disables Send. `pc-site-form` wraps it. Use `publicApiBase()` (not `apiBase()`) in anything shown
both to supporters and inside the CRM.

## Routing

`publicDomainSiteRoute` must stay first in `app.routes.ts`, before `publicDomainNotFoundRoute`: on
the public domain the empty path is the site, every other non-supporter address is "Page not found".
The page itself shows "Page not found" when `GET /api/site` answers 404. The pplforms Worker needs
no change: it already serves the SPA for every path and proxies `/api/*`.

## Seeing it locally

The public page needs `<slug>.localhost:4200`, and the dev backend's CORS accepts only
`localhost:4200`. Launch the test browser with `--disable-web-security` for the public page only;
in production the page and its API share one address. The editor at `/website` needs no such step.

## The workspace's own domain (Custom domain add-on, 2027-01-03)

The site, and every other public page, also opens at one domain of the customer's (`www.example.org`).
Help article `custom-domain`; the block is `<pc-custom-domain>` in Workspace settings → Organization
(`experiences/settings/domain/custom-domain.ts`).

- **Add-on:** `CUSTOM_DOMAIN_ADDON` in `libs/common/src/lib/billing/plans.ts`: $10 a month or $100 a
  year (the plan's interval), on Grassroots and Movement, one domain. A Stripe subscription of its own
  with metadata `kind: 'custom_domain_addon'`, like the Campaign add-on:
  `modules/billing/custom-domain-addon.ts`, columns `tenants.domain_addon_*`. When it ends, or the plan
  goes Free, or the workspace is deleted, the domain is disconnected.
- **The domain:** `tenants.custom_domain*`; rules in `libs/common/src/lib/custom-domain.ts` (a first part
  is required, since a bare domain cannot carry a CNAME); `modules/settings/services/custom-domain.service.ts`
  and `lib/custom-domain.ts`.
- **One DNS record, which names the workspace:** a CNAME from the domain to `<slug>.pplforms.com` (a
  former slug counts). It routes visitors to Cloudflare and proves that the domain's owner chose this
  workspace. A domain is `'active'` only when its record names the workspace **and** Cloudflare serves
  it, and only an active domain resolves. A recorded domain that never went live can be taken by
  another workspace; a live one moves only when its record names the workspace that asks.
- **Cloudflare for SaaS:** `lib/cloudflare-custom-hostnames.ts` registers the hostname (HTTP-validated
  DV certificate) with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID`. Without them (development,
  tests) a domain is recorded and stays pending. Setup: `infra/pplforms-edge/README.md`.
- **Routing:** the pplforms Worker sets `?h=<host>` (and drops `t`) on a host outside `pplforms.com`;
  `resolveTenantFromRequest` finds the workspace by it. The SPA treats a production host outside
  `environment.staffDomains` as a public domain (`isOrganizationDomain`, and the same test in the
  loading script of `index.html`).
- **Links pplCRM copies or emails** stay on the pplforms address. Both addresses work.

## Search engines

`index.html` says `noindex` for every page of the shell, and a crawler that reads `noindex` does not
run the page's script, so the page cannot lift it alone. A published site is the one page meant to be
found:

- **The pplforms Worker** (`infra/pplforms-edge/src/site-page.ts`, called from `searchPage` in
  `index.ts`) serves `/` of an organization's address with `index, follow`, the site's title,
  description, picture and `<link rel="canonical">` in place of the shell's, when `GET /api/site`
  answers with a site. Without one, or with the backend down, it serves the plain shell. It also
  answers `/robots.txt` and `/sitemap.xml` there. `wrangler.toml` lists those three paths in
  `run_worker_first`; without that the Worker never sees them.
- **`PublicSite.canonicalUrl`** (backend, `SitesController.getPublic`) is the one address to list: the
  workspace's own domain when it is live, else `<slug>.pplforms.com`. A former address and the other
  domain point at it.
- **The page** calls `PublicPageMeta.allowSearch(canonicalUrl)` once the site loads, so the head in
  the browser agrees with the one the Worker sent. The title and description use the same order in
  both places (name or organization; intro, headline, tagline): change one, change the other.
- Form, event, shift and donation pages stay `noindex`, and the sitemap lists the front page only.
- The Worker's head is tested against a cut-down shell. If `index.html`'s `<meta name="robots">` is
  removed or renamed, `siteHead` returns null and the site silently goes back to hidden.

## Not built

- A redirect from the pplforms address to the custom domain.
- Nothing is needed for Apple Pay or Google Pay on a custom domain: a donation page (`/d/:slug`, on
  either address) only collects the amount and contact, then sends the donor to Stripe's hosted
  Checkout, which shows the wallets itself. Registering a domain with Stripe
  (`payment_method_domains`) is for Elements and embedded Checkout, which pplCRM does not use. If a
  payment form is ever drawn on our own pages, each custom domain must then be registered on the
  workspace's connected account.

- More than one page, a blog, or free-form blocks.
