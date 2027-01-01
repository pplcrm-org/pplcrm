---
name: pplcrm-campaigns
description: How Campaigns (§15) scope data — office/election contexts, which office a campaign contests (the nine jurisdiction/seat columns and the jurisdiction vocabulary registry), the shared-rolodex vs campaign-scoped-facts split, the four-layer email consent model (with the organization-wide unsubscribe in email_opt_outs), and admin-assigned membership. USE WHEN touching modules/campaigns, experiences/campaigns, campaign_person_facts / campaign_subscriptions / email_opt_outs / email_suppressions, campaigns.jurisdiction / seat_type / chamber or libs/common/src/lib/jurisdictions, labelling a riding/district/ward in the UI, support level or voting status, DNC, newsletter sendability, domain scoping via options.campaignId, authusers.campaign_id, archive/carry-over rules, or adding a campaign_id column to any table. EXAMPLES 'why is this person not getting the newsletter', 'which campaign does a knock update', 'why is this editor forbidden from another campaign'.
---

# Campaigns (§15): office/election contexts

## The model in one paragraph

A campaign is a **context**. Every tenant permanently has one `kind='office'` campaign (created at
signup, cannot be archived or deleted); elections are additional `kind='election'` rows created and
later archived (`status='archived'` = read-only history; campaigns are NEVER hard-deleted — the
controller's `delete` throws). People/households/companies/tags are ONE shared tenant-wide rolodex;
what varies per campaign is the FACTS about people and the operational domains. The dividing rule:
**tags are freeform multi-valued human labels; anything with a fixed enum, a single value per
person, machine updates, or send/knock logic is a structured concept** — that rule retired the
supporter/non-supporter/undecided/subscriber/unsubscribed/do-not-contact/donor system tags, and
(2026-07-12) the last two holdouts: `volunteer`/`staff` became `persons.volunteer_status`
(prospective/active/inactive/former) and `persons.staff_status` (active/inactive/former) — global
person columns, NULL = "not one". No system tags remain; the `system-tags.ts` machinery was deleted.

## Tables

- `campaigns` — + `kind ('office'|'election')`, `status ('active'|'archived')`, plus the nine
  office columns below. Backed by `modules/campaigns/` (repo/controller/router registered as
  `campaigns` in `modules/trpc.ts`).
- `campaign_person_facts` — one row per (campaign, person): `support_level`
  (strong/leaning/neutral/leaning_against/against/undecided — **Unknown = no row/NULL, never
  stored**), `voting_status` (will_vote/voted_advance/voted_eday/not_voting/ineligible), each with
  source/recorded_by/recorded_at. Upserts touch only provided fields (a knock recording support
  must not wipe voting status). Enums live in `libs/common/src/lib/schemas/campaigns.schema.ts`.
- `campaign_subscriptions` — per-campaign email CONSENT: `status subscribed|pending|unsubscribed`;
  express-vs-implied is `consent_source (form|import|manual|copied|canvass|donor_portal)`, not a status.
  `import` rows are written by the people import when the user answers that everyone in the file agreed
  (`subscribeImportedPersons`; who and when is in `data_imports.metadata.email_consent`). It never changes an
  existing row and starts no `new_subscriber` automation. The wizard shows the new price first
  (`billing/import-subscribers.ts`, `imports/ui/subscriber-price-note.ts`).
- **Subscribed people are what a workspace pays for** (`billing/subscriber-count.ts`). A new code path that
  subscribes people must end in `queueUsageLimitCheck`. Emitting `person.subscription_changed` (one person) or `people.subscribed` (many) does that.
- `email_opt_outs` — the person's own unsubscribe, for the WHOLE organization. See the next section.
- `email_suppressions` — GLOBAL address health per (tenant, email): hard_bounce / spam_complaint /
  manual. Fed by the SendGrid webhook route.
- `persons.do_not_contact` + `do_not_contact_channels` — global person override (null = all channels).
- `persons.campaign_id` / `households.campaign_id` are **nullable provenance only** — never filter by them.

**Sendable in campaign X** = subscribed row in X ∧ no opt-out in force ∧ no suppression for the email ∧
not DNC(email). The choke point for newsletters is `NewslettersController.buildRecipientQuery`, and for
automation emails `resolveAutomationSendConsent` — change sendability there.

## An unsubscribe applies to the whole organization (owner decision 2026-12-24)

It replaces the older rule that a newsletter unsubscribe ended one campaign's subscription.

- **What it stops:** every newsletter and automation email of the tenant, from every campaign, including
  campaigns created later. Not receipts, sign-in emails or form confirmations. The contact stays.
- **Where:** `lib/email-opt-outs.repo.ts` (`EmailOptOutsRepo`). One row per
  address and person; it matches a person by address OR person id. In force while `resubscribed_at` is null.
  `record` also sets all of the person's subscribed and pending rows to 'unsubscribed', and keeps
  `consent_at` and `consent_source`.
- **Every query that selects, counts or shows subscribers must check it:** `.where(personNotOptedOut())` or
  `personOptedOut()` in a query on `persons`, `findActive` for one person. A `campaign_subscriptions` row
  that says 'subscribed' is not enough. Used by newsletter recipients, automation consent, the billing count,
  the people grid and lists (`PERSON_SUBSCRIPTION_STATUS_SQL`), the lapsed-supporter scan and `copySubscribed`.
- **It survives** an edited address, a merge (`combine`), and a deleted contact who is imported again. A
  trigger on `persons` (`keep_email_opt_out`) does the first and the last.
- **Who can end it:** only the person. With the link in a confirmation email
  (`modules/campaigns/subscription-confirmation.ts`), or by turning a newsletter on in the donor portal. Both
  subscribe one campaign (**Subscribe again** on the unsubscribe page only sends that email,
  `modules/newsletters/services/subscribe-again.ts`); the others stay unsubscribed. A signup form and a tick at the door only queue that
  email, because either can be given somebody else's address; the same goes for a person who is unsubscribed
  in just that campaign. A link made before the unsubscribe does not work (`asked_at` in the token).
- **Staff cannot end it.** `setSubscription('subscribed')` throws PRECONDITION_FAILED. Staff who set one
  campaign to 'unsubscribed' change that campaign only, and store no opt-out.
- **The link** is pplCRM's own signed `/api/unsubscribe/<token>` in the footer, in `{UnsubscribeUrl}` and in the
  List-Unsubscribe header. SendGrid's own (`subscription_tracking`) is always off, because its list is shared by
  every tenant on the same SendGrid account. See `docs/deliverability-w1-list-unsubscribe.md`.
- **The report** counts an unsubscribe once per person, for the newsletter whose link caused it
  (`countNewsletterUnsubscribe`).

## What office a campaign contests (nine columns, added 2026-08-02)

`campaigns` has nine office columns (now part of the `schema.sql` baseline; the dated migration
that added them was folded in by the re-squash). Three carry CHECK
constraints; keep those value lists in step with `JURISDICTION_IDS`, `SEAT_TYPES` and `CHAMBERS` in
`libs/common/src/lib/jurisdictions/`.

| Column                | Values / type                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `jurisdiction`        | NOT NULL, default `'other'`. CHECK: `ca_federal` `ca_provincial` `ca_municipal` `us_federal` `us_state` `us_local` `other` |
| `seat_type`           | NOT NULL, default `'district'`. CHECK: `district` / `at_large`                                                             |
| `chamber`             | nullable. CHECK: `upper` / `lower`. Only `us_state` uses it                                                                |
| `office_region`       | Province/territory or state code (`'AB'`, `'OH'`)                                                                          |
| `office_locality`     | Municipality or county                                                                                                     |
| `seat_name`           | The seat's own name — free text, not yet a reference into `boundary_sets`                                                  |
| `seat_position`       | Free text for multi-member districts: "Position 2", "Seat B"                                                               |
| `seat_label_override` | A campaign's own word for its seat                                                                                         |
| `office_title`        | What the officeholder is called (MP, MLA, Councillor, Representative)                                                      |

**One flat seven-value enum, not country × level**, so invalid combinations are unrepresentable
(same shape as the receipt-regime enum). `other` is the honest default — every campaign that
existed before this migration, plus school board, county commission, band council, anything outside
Canada and the US. `seat_type` is a **separate axis**, not a local-government case: a US Senator, a
governor, a mayor and the single at-large congressional seat in six states all have no seat area.
`chamber` is **not derivable** — a state senate and a state house campaign agree on everything else
yet match different boundary layers.

### The vocabulary is data, never a hard-coded word

`libs/common/src/lib/jurisdictions/` holds one reviewable file per jurisdiction
(`ca-federal.ts`, `us-state.ts`, …), aggregated in `JURISDICTIONS` in `index.ts`. A
`JurisdictionSpec` carries the default seat/subdivision words and their plurals, the regional
exception tables, `supportsAtLarge` / `usesChamber` / `requiresRegion` / `requiresLocality`, the
expected `boundaryLayers`, the `officeTitles` picker list, and `suggestedReceiptRegime(region)`.

Resolve display words through `seatLabelFor` / `seatLabelPluralFor` / `subdivisionLabelFor` /
`subdivisionLabelPluralFor` — never hard-code "riding" or "ward". Seat resolution is **override →
regional exception → spec default**, so an Alberta provincial campaign reads "Constituency" with
nothing configured (also SK Constituency, NL and PE District, QC Circonscription; NY says "Election
district" for the subdivision). `subdivisionLabelFor` takes **no override** on purpose: the
override renames the seat the campaign is contesting, and the subdivision word is a property of
where you are.

**The areas a campaign represents** are rows in `campaign_areas` (`name`, `set_id`, `code`), not
`seat_name`. An area chosen from a map carries that map's `set_id` and the area's `code`; a typed one has
neither. `seatStatusForHousehold` / `seatStatusSelect` compare names, and also codes when the area was
chosen from the campaign's own map, because a national map repeats "Congressional District 12" in every
state. `getAreaSuggestions` offers only the campaign's own state from the published US maps
(`censusStateCode`).

**Never infer meaning from a word.** An Ontario ward is a seat area; a Massachusetts ward is a
voting subdivision. Meaning lives in `boundary_sets.role` (`seat_area` / `subdivision` /
`locality`) — see `pplcrm-maps-geo`.

### Validation

`checkOfficeFields` in `libs/common/src/lib/schemas/campaigns.schema.ts` does the cross-field
checks, because each rule is only answerable once the jurisdiction is known: an `at_large` seat is
refused where `supportsAtLarge` is false and must have no `seat_name`; a `district` campaign in any
jurisdiction other than `other` must name its seat; `chamber` is required exactly when
`usesChamber`; `office_region` must be in `regionsForCountry(spec.country)`. On an **update** the
whole block is skipped when `jurisdiction` is absent, so editing only a name or dates does not force
the office to be restated — but sending a jurisdiction means restating the office block with it.

`requiredSetIdsForTenant` (`apps/backend/src/app/lib/gis/boundary-match.ts`) reads
`jurisdiction` + `office_region` + `chamber` off **active** campaigns to decide which boundary
layers a workspace's households are matched against.

## Context plumbing (admin-assigned since 2026-07-23)

- **Membership is admin-assigned.** `authusers.campaign_id` (nullable FK; NULL = office) is the
  campaign an Editor/Viewer belongs to — set by an admin on the Users page / user detail page /
  invite dialog (`InviteAuthUserObj`/`UpdateAuthUserObj.campaign_id`, validated by
  `resolveAssignableCampaignId` in `modules/auth/services/user-admin.service.ts`: must be a live
  tenant campaign; office stores as
  NULL). Admins/owners are never scoped by it ("All campaigns"). Archiving a campaign clears its
  members' `campaign_id` back to NULL, closes its deliveries — retires its delivery turfs (links
  revoked, undelivered requests back in the pool) and declines open yard-sign requests via
  `DeliveryRequestsService.closeCampaignDeliveries` (the open-request slot
  is per-household tenant-wide; see `pplcrm-deliveries`) — and unschedules its newsletters
  (`unscheduleNewsletters`), all in the same transaction (`CampaignsController.archive`), which
  first takes `lockForArchiving` so a send, a schedule or a public submission is either finished
  before it or refused.
- No campaign in the auth token. For **admins/owners** the active context lives in
  `profiles.preferences.active_campaign_id`; `campaigns.getContext` returns every campaign + active
  id (falls back to the office), `setActiveCampaign` (admin/owner-only) persists it. For
  **Editors/Viewers** `getContext` returns exactly their assigned campaign (office when unassigned
  or the assignment is archived/dangling) — they cannot switch.
- **Enforcement**: `isAuthed` in `apps/backend/src/trpc.ts` recursively scans the raw input of every
  authed procedure for `campaignId`/`campaign_id` keys when the caller is role `user`/`viewer` and
  throws FORBIDDEN unless each id equals the caller's assigned campaign (office id when
  unassigned). The `/api/emails/send` REST route mirrors this check inline. Campaign management
  (crud + add/archive/unarchive/carryOver/getSwitcherList/setActiveCampaign) is
  `adminOrOwnerProcedure`; person-fact/subscription procedures stay `authProcedure`.
- **UI surfaces**: management lives in Workspace settings → Campaigns
  (`experiences/settings/campaigns/campaigns-settings.ts`, custom section id `campaigns`). Every
  campaign page nests under that section's own URL: `/workspace/campaigns/add`,
  `/workspace/campaigns/:id`, `/workspace/campaigns/:id/edit`, declared as children of the
  `workspace` route **before** its `:section` child and covered by that route's `roleGuard`. The
  old top-level `/campaigns`, `/campaigns/add`, `/campaigns/:id` and `/campaigns/:id/edit` are
  redirect-only back-compat entries in `dashboard.routes.ts` (the `:id` ones substitute the id
  into the target), asserted in `dashboard.routes.spec.ts`. There is no avatar-menu entry and no
  switcher for non-admins. The profile page shows the user's campaign; the Users list grows a Campaign column
  once an election exists.
- Frontend: `CampaignContextService` (`services/campaign-context.service.ts`) holds the
  `activeCampaignId` signal (for non-admins the backend pins it to their assignment). Scoped
  services stamp `campaignId` into getAll options and `campaign_id` into add payloads.
- **Scope is server-derived, not client-supplied (changed 2026-07-27, audit finding C4).** The
  `isAuthed` middleware resolves the caller's pin (their assignment, or the office context) for
  everyone who is not an admin/owner and binds it to the async context
  (`lib/tenant-context.ts` -> `pinnedCampaignId()`). `BaseRepository` consults that pin **first**,
  and applies it to `getAll`, `getOneById`, `update` and `deleteMany`. Consequences:
  - Omitting `campaignId` no longer disables scoping — it narrows to the caller's own campaign.
    (It used to return every campaign's rows.)
  - By-id procedures are scoped too, even though they carry no campaign key. A pinned Editor can
    no longer fetch, update, delete, or **send** another campaign's record by knowing its id.
  - A client-supplied `campaignId` that disagrees with the pin is still refused by the middleware,
    which also fails closed on a campaign key whose shape it cannot compare (it runs pre-Zod).
- Backend reads: `options.campaignId` filters generically in `BaseRepository.getAll` for tables in
  `CAMPAIGN_SCOPED_TABLES` (base.repo.ts) — `newsletters`, `donations`, `donation_pledges`,
  `donation_periods`, `web_forms`, `lists`, `events`, `turfs`, `delivery_requests`,
  `delivery_routes`. The lists, forms and events grids apply the filter in their own custom queries
  with `this.campaignScope(options)`; a custom query that uses only `campaignPin()` shows an
  administrator every campaign.
- A page about the whole workspace (the automation editor) passes `{ allCampaigns: true }` to
  `getAll` of the lists, forms and events services, and names a record of another campaign with that
  campaign. The pin still limits Editors to their own.
- Dashboard: counts that open a page of the selected campaign take `campaignId` from the client
  (`dashboard.getStats`); averages and closed counts cover every campaign.
  Child tables (form submissions, turf households/knocks, delivery route stops, event
  registrations) inherit context via their parent and are never scoped directly.
- Inbox & mailboxes (per-campaign, §15): `ms_oauth_tokens` / `google_oauth_tokens` are
  `UNIQUE (tenant_id, campaign_id)` — one Microsoft + one Google connection **per campaign**, not
  per tenant. `emails` and `email_drafts` carry `campaign_id NOT NULL`. These are **not** in
  `CAMPAIGN_SCOPED_TABLES` (the inbox uses custom queries, not `BaseRepository.getAll`): the OAuth
  flow binds a connection to the campaign via the HMAC-signed `oauth-state` (`campaignId` field),
  the `ms_sync`/`google_sync` job payloads carry `campaignId`, and every sync/ingest/read/send path
  threads `campaignId` explicitly (`getValidToken`, `getConnectionStatus`, `ingestEmail`,
  `getByFolderWithAttachmentFlag`, the `/api/emails/send` REST route's `campaignId` form field).
  The child email tables (`email_bodies`, `email_recipients`, `email_headers`, `email_attachments`,
  `email_read_states`, `email_comments`, `email_trash`) inherit context via `emails.id`. Switching
  context switches both the connect UI (settings/mailbox-sync) and the visible mail.
- Backend writes: `CampaignsRepo.resolveForWrite({tenant_id, campaign_id?})` — validates an
  explicit id (exists, tenant-owned, ACTIVE) or falls back to the office. Campaign-scoped fact
  writes go through `assertWritable` (archived → BadRequestError). One deliberate exception:
  a double-opt-in confirmation still lands after its campaign is archived.
- Gifts from a campaign's donation form are recorded under that campaign: the campaign id travels in
  the Stripe metadata and `resolveGiftCampaign` reads it back. The Stripe webhook accepts an archived
  campaign too, because the money has already been taken.

## Lifecycle & carry-over

An archived campaign's volunteer join link (`/j/:code`) takes nobody new; an approved volunteer still
signs in with it. Archiving ends the access of its volunteers (owner's decision, 2026-12-24): a volunteer who joined
through its link, or whose only turf assignments are in archived campaigns, browses no turfs until staff assign
them to one in an active campaign or they open the join link of an active campaign.

`archive`/`unarchive` (office never archivable). `carryOver` (one transaction): copies
`support_level` rows as `source='carryover'` without clobbering existing target rows; **voting
status never copies**; subscriptions copy only with `copy_subscriptions: true` — the UI
(campaign-view carry-over card) puts a compliance confirmation dialog in front of that flag, and
copied rows get `consent_source='copied'` with the original `consent_at` preserved. People who unsubscribed
from the organization are skipped.

## Traps

- Adding a new campaign-scoped single-valued person concept = new nullable column on
  `campaign_person_facts` (+ enum in campaigns.schema.ts), NOT a new tag and NOT a new table.
- Spec cleanups must delete campaign-scoped tables BEFORE `campaigns` (FK), and every insert into a
  scoped table needs `campaign_id` — the NOT NULL constraint is the net that catches misses.
- Service specs that build services via `Object.create` must stub
  `(service as any).campaignContext = { activeCampaignId: () => null };`.
- "Donor" is derived from the donations table (statusChip in person-view); do not reintroduce a tag.
- Workflow triggers: `new_subscriber`/`new_unsubscriber` fire from
  `WorkflowsController.triggerSubscriptionChanged` on consent writes — not from tag attaches.
