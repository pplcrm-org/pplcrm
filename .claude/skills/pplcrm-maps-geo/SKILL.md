---
name: pplcrm-maps-geo
description: Maps and geocoding — the single `<pc-map>` Google Maps primitive (placeholder-safe, and the only thing that draws boundaries), the household geocoding transactional-outbox job, the `geocode_cache` memo, the boundary-set/feature/household_districts tables and the point-in-polygon matcher, and the geocode-status chip contract. USE WHEN adding a map to any page (household card, canvassing turfs, delivery outings), drawing or uploading boundaries, reading a household's electoral areas, surfacing geocode status, wiring a geocoding/boundary background job, or configuring the Google Maps API key. EXAMPLES: 'draw turf polygons on a map', 'why is my map a grey placeholder in tests', 'what does geocoding_status mean', 'which district is this household in'.
---

# Maps & geocoding (§6 / §13 / §14)

**§13 maps ruling: Google Maps Platform only — no mixed providers.** Maps
JavaScript SDK for coverage/turf maps, Places Autocomplete for addresses,
Geocoding for the voter file, and the maps deep-link for door/route navigation.

## The one map primitive — `<pc-map>`

`@uxcommon/components/map/map` (exported from the `@uxcommon` barrel). Full
binding contract in `docs/spec/pc-map-usage.md`. Do **not** hand-roll a
`new google.maps.Map(...)` in a component — use `<pc-map>`.

- Inputs: `markers`, `polygons`, `polylines`, `center`, `zoom`, `fitBounds`,
  `interactive`, `deepLink`, `mapId`, `ariaLabel`, `userLocation`. Value types
  (`PcMapMarker`, `PcMapPolygon`, `PcMapPolyline`, `PcLatLng`, `PcMapVariant`)
  come from `@uxcommon/components/map/map-types` and carry **no** Google SDK
  types, so you can build inputs in a plain `computed()`.
- `userLocation` (`PcLatLng | null`) draws the device's own position as a haloed
  info-coloured dot. It is deliberately not a marker: it never joins
  fit-to-content (the map frames the work, not the walker) and a moving fix
  redraws only the dot. Feed it from the companion's `GeoPosition` service,
  which asks for location **only on an explicit tap** — never wire it to an
  automatic request.
- A marker's optional `label` (1–2 chars) draws inside the pin — that's how a
  delivery route numbers its stops. `polylines` are **open paths** and default to
  `dashed: true`: a route line shows the visit order we computed, not a road path
  we didn't. Don't switch one to solid to make it look tidier. (One exception: the
  canvassing Live surfaces draw a walked path solid, because it IS measured
  positions, in the `live` variant.)
- Markers also take `size` (px diameter override), `halo` (selected treatment) and
  `dimmed` (translucent hollow dot for a stale reading) — added for the canvassing
  Live tab (2026-08-14); leave them unset elsewhere. The `live` `PcMapVariant`
  resolves the `--color-live` token (violet, both themes) and means exactly one
  thing: a person in the field right now — never a door or turf status.
- Outputs: `markerClicked`, `polygonClicked` — each echoes the item's `payload`.
- Give it a height (`class="block h-48"`); it has a `min-h-40` floor.
- Marker/polygon colours resolve from DaisyUI `--color-*` tokens at runtime and
  redraw on a light/dark theme flip. Pass a semantic `variant`, never a hex.

### Drawing mode — the same component, off by default

Two more inputs: `drawingEnabled` (default `false`) and `selectedPolygonId`
(default `null`, highlights that polygon id with a heavier stroke and denser
fill). With `drawingEnabled` on:

- A map click places a vertex. A vertex landing within
  `VERTEX_SNAP_TOLERANCE_PX = 12` **screen** pixels of a vertex already on the
  map snaps onto it exactly — that is how two neighbouring areas share an edge
  instead of leaving slivers. `snapToleranceInDegrees(zoom)` converts pixels to
  degrees, and the distance test corrects for the Mercator 1/cos(latitude)
  stretch, so the tolerance is not far too generous north–south in Canada.
- Clicking the first vertex again — or `finishDrawing()` — closes the ring
  (minimum three vertices) and emits `polygonDrawn: PcLatLng[]`.
- Saved polygons become editable/draggable; each shape change emits
  `polygonEdited: { id, path }`. Clicking one emits `polygonSelected: string`.
  Right-clicking a polygon's **body** emits `polygonDeleted: string`;
  right-clicking a **vertex** of an editable saved shape removes that vertex —
  the component implements the gesture itself (Google provides no
  remove-a-vertex gesture). Shapes above the component's vertex threshold stay
  view-only in edit mode, with a note explaining why. Escape cancels an
  in-progress trace; Enter finishes a closable one (three or more vertices).
- Public methods `finishDrawing()`, `cancelDrawing()`, `undoLastVertex()` and
  the signals `draftVertexCount()` / `canFinishDrawing()` are how a host page
  drives its toolbar.

Every drawing payload is plain `PcLatLng` values and string ids — no Google SDK
object ever leaves the component.

**There is no `DrawingManager`.** Google removed it: `@types/google.maps`
(`^3.67.1` in `package.json`) marks `google.maps.drawing.DrawingManager`
`@deprecated` — "no longer available in the Maps JavaScript API as of version
3.65". `<pc-map>` therefore places vertices from raw map `click` events itself
and renders the shape in progress as a `Polyline` plus one marker per vertex.
Do not "simplify" it back onto the drawing library; it is gone.

**`<pc-map>` renders no drawing toolbar of its own** — deliberately. The finish,
undo and cancel controls belong to the host page, which calls the methods above
on a `viewChild(PcMap)`. Live example: the boundary map editor,
`apps/frontend/src/app/experiences/settings/boundaries/` (the `viewChild(PcMap)` and the toolbar
are in `parts/boundaries-map-view.ts`).

### Why it never breaks tests

`<pc-map>` and `<pc-address-autocomplete>` inject the `GOOGLE_MAPS_LOADER` token
**optionally** (`inject(GOOGLE_MAPS_LOADER, { optional: true })`), defined in
`libs/uxcommon/src/components/map/google-maps-loader.ts`. Each app (frontend, companion)
provides it once in its `app.config.ts` via `provideGoogleMapsLoader(() => ({ apiKey, libraries }))`
with `environment.googleMapsApiKey` (`VITE_GOOGLE_MAPS_API_KEY`). It wraps the
`setOptions`/`importLibrary` functions of `@googlemaps/js-api-loader` v2 — that version's
`Loader` class is an empty deprecated stub, so never inject or construct `Loader`. A test
that needs the SDK path provides `{ provide: GOOGLE_MAPS_LOADER, useValue: { importLibrary: vi.fn() } }`.

- Real browser + key → lazy-loads `maps` + `marker` and draws.
- No `GOOGLE_MAPS_LOADER` (unit tests) / offline / bad key / a partial SDK → renders a
  deterministic **placeholder** (pin + count/label), never touches the network,
  never throws. `buildMap` is wrapped so any SDK error falls back to the
  placeholder. Component tests provide **no** `GOOGLE_MAPS_LOADER` and assert `[role="img"]`
  (see `map.spec.ts`). Degrade honestly — never fake a pin.

## Geocode-status chip — the binding contract

`households.geocoding_status` is `'pending' | 'success' | 'failed' | 'skipped' | null`.
Surface it with `<pc-geocode-chip [status]="...">`
(`@uxcommon/components/geocode-chip/geocode-chip`) or the pure `geocodeChipSpec()`
helper — **never invent your own labels**, and never hide the row:

| DB status        | Chip label          | Tone (semantic)     |
| ---------------- | ------------------- | ------------------- |
| `success`        | **Located**         | success (done)      |
| `pending` / null | **Locating…**       | info (in progress)  |
| `failed`         | **Address problem** | warning (attention) |
| `skipped`        | **Not geocoded**    | neutral (not sent)  |

A `pending` / null address reads **Waiting: lookup limit** (still info) when the chip's second
argument `overLimit` is true: today's paid lookups are used up and the address is looked up on a
later day. The backend answers that with `isWaitingForGeocodeLimit` (`lib/gis/geocode-queue.ts`).

Canvassing readiness and delivery coverage read these same states.

**`skipped` = plan-gated, not broken.** Real (paid) geocoding comes with Movement (500 lookups a month) and the Campaign add-on (10,000 more)
(cost control): households on lower tiers are never sent to the Google Geocoding
API — the enqueue helper marks them `skipped`. Mock/test/no-key geocoding is free
and stays ungated (demo/dev/CI still get pins). The gate lives in the ONE enqueue
helper `apps/backend/src/app/lib/gis/geocode-queue.ts` (`enqueueGeocodeJobs`) — both
`HouseholdRepo.addMany` and the single-address update path call it. The plan check is
`workspaceAllowsGeocoding` (`@common`). After a billing change `queueSkippedHouseholds`
also starts what waited for the next month.

**Movement without the add-on makes paid lookups only for opened households** (`looksUpEveryAddress` in
`@common` is false, `geocodeStanding` answers `when_opened`; owner decision 2027-01-02). Imports, edits,
merges and plan changes queue a job that reads only the free address files (`placeFromFreeFiles`); what they
do not have becomes `skipped`. The household page, for a `skipped` or approximate household, calls `households.lookUpOpened`, which queues one
job with `opened: true` and a normal claim priority, and then checks for the pin for about a minute. "Try
again" on a failed address counts as opened too. A job without that flag never makes a request, so jobs left
from a removed add-on drain without one. Viewers start no lookup. Beside every
filter by area the app says that it finds only opened or imported households (`areaFilterNote`).

**Three limits on paid requests**, counted when a request is about to be made, not when a
job is queued (`lib/gis/geocode-limits.ts`, `takeGeocodeRequest`). Two are per UTC day: one per
workspace (`GEOCODE_DAILY_BUDGET`, default 25,000) and one for all workspaces together
(`GEOCODE_DAILY_BUDGET_ALL_WORKSPACES`, default 50,000). One is per calendar month (UTC) and per
workspace: `addressLookupsPerMonth` (`@common`), what the plan and the Campaign add-on include,
read by `geocodeLimitsFor`. The daily counts are `rate_limits` rows; the monthly count is on the
`tenants` row. A count that cannot be written means no request. When a limit is used up,
`handleGeocodeHousehold` moves the waiting jobs to later days in turn order, or to the next month
for the monthly limit (`moveGeocodeJobsToLaterDays`), so they wait and never fail. A workspace
that is suspended, paused or scheduled for deletion is `on_hold` (`geocodeStanding`) and its jobs
are postponed.

## Geocoding runs as a transactional-outbox job

A household address change enqueues `geocode_household` **inside the write's
transaction** (see `households/controller.ts` + `households.repo.ts`). The worker
handler `handleGeocodeHousehold` (`jobs/handlers/maintenance.handlers.ts`) calls `geocodeAndMapHousehold`
(`apps/backend/src/app/lib/gis/geocoding.ts`), which:

1. Skips + marks `failed` if the address is blank/incomplete.
2. Looks in the **official address files** first (`findOfficialAddress`, see below). Only an address that
   is not there goes on. When Google has no such address, the approximate files are asked.
3. Resolves coordinates through `geocodeAddressCached` (`lib/gis/geocode-cache.ts`),
   which answers from `geocode_cache` when this tenant looked the same address
   fingerprint up before and otherwise calls `geocodeAddress`
   (`lib/gis/geocode-address.ts`) — **unless** `isMockOrTestGeocode()`
   (`!apiKey || apiKey.includes('mock') || NODE_ENV==='test'`), which returns
   deterministic dev coordinates, skips the cache and never touches the network.
   `null` (ZERO_RESULTS) marks the household `failed`. `geocodeAddress` throws one
   of three errors (`lib/gis/geocode-errors.ts`) and none of them marks the household
   failed: `GeocodeLimitReachedError` (a daily limit is used up), `GeocodePausedError`
   (Google refuses the key or account, or failed 5 times in a row over all workspaces;
   the state is one `ops_heartbeats` row, `lib/gis/geocode-provider-state.ts`, and the
   handler moves every waiting lookup past the pause) and `GeocodeTemporaryError`
   (no answer this time; the handler rethrows it as `OutsideServiceError`).
4. Sets lat/lng, `formatted_address`, `type` and `geocoding_status = 'success'`.
5. Calls `matchHouseholdBoundaries` (`lib/gis/boundary-match.ts`) to write one
   `household_districts` row per required boundary layer — point-in-polygon in
   this process, no external service.

Marking a household `failed` also clears its `household_districts` rows, because
they were derived from coordinates now known to be wrong or unobtainable.

### Official address files (`lib/gis/address-data/`)

Two global tables, `address_sources` (one row per file) and `address_points`, hold the address files of 23
Ontario cities and counties and, as `approximate`, Statistics Canada's National Address Register. Nothing a
workspace enters is stored there. The tables are empty until somebody loads them; then everything goes to Google.

| File              | What it does                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| `address-keys.ts` | One spelling for streets, numbers, places and postal codes. After a change, load everything again |
| `find-address.ts` | The lookup. Unsure means null, because Google comes next                                          |
| `sources.ts`      | Where each file is and how to read it                                                             |
| `load-source.ts`  | Replaces one source in one transaction; a file that is too small changes nothing                  |
| `read-source.ts`  | Downloads (ArcGIS, CKAN) or reads a folder. Only `address-data-cli.ts` uses it                    |

- **Add a file:** read its licence, add the credit to `ADDRESS_DATA_CREDITS` (`libs/common/src/lib/geo/`; the
  Help Center article prints it), add the entry to `sources.ts`, load it, and try some real addresses.
- **Load:** `npx tsx apps/backend/src/app/address-data-cli.ts cities`, or the "Address data" workflow for
  production. Ottawa's server needs about ten minutes, the others seconds.
- **Statistics Canada** lets only people download its file. Unpack it and run
  `... address-data-cli.ts statcan-on --folder=<path>`. For production, make it small, upload it to the private
  storage container `uploads` as `catalog/addresses/Address_35_ontario.csv.gz`, and run the workflow with the
  source `statcan-on`. In DuckDB, in the unpacked folder:

  ```sql
  COPY (SELECT DISTINCT CIVIC_NO, CIVIC_NO_SUFFIX, OFFICIAL_STREET_NAME, OFFICIAL_STREET_TYPE,
    OFFICIAL_STREET_DIR, CSD_ENG_NAME, MAIL_MUN_NAME, MAIL_POSTAL_CODE, BG_LATITUDE, BG_LONGITUDE,
    BF_REPPOINT_LATITUDE, BF_REPPOINT_LONGITUDE
    FROM read_csv('Address_35_part_*.csv', all_varchar = true))
  TO 'Address_35_ontario.csv.gz' (HEADER, COMPRESSION gzip);
  ```

- **What an approximate position is for** (owner decision 2027-01-02): ridings and wards, never walking or
  delivery routes. Every query that leads somebody to a door uses `isAtTheDoor` / `doorPosition`
  (`lib/gis/door-position.ts`). Near a border, `matchPointsToSets` sets `household_districts.unconfirmed`, and
  the household and person pages write "(not confirmed)".
- **The register as translator:** a county's file says "Greater Napanee" where people write "Napanee". The
  register knows both the village and the postal code, so `findOfficialAddress` takes the door from the
  county's file within 2 km of where the register puts the address.
- Measured 2027-01-02: 99% of 1,500 Toronto addresses found, none wrong; all of 100 in rural Ottawa. About
  0.6 ms a lookup. The city files take 430 MB, and 4.3 million register rows about 800 MB more.
- A limit that is used up does not stop these files. Jobs run anyway; one that needs Google is marked
  `needs_google` (`waitForGoogle`), and only marked jobs are moved to later days.

### The cost split — memorise this before touching either half

**Geocoding costs money per address; boundary matching does not.** Geocoding is billed per
Google request, so it is plan-gated, metered per tenant per day, and memoised by
address. Matching a coordinate to polygons is CPU and memory in this process, so it
has no meter: it runs again every time a map is drawn, redrawn, uploaded or deleted.
Do not bypass the cache/queue on the geocoding side.

**Both need the same thing: Movement or the Campaign add-on** (`GATED_FEATURES.boundaryMaps`,
owner decision 2026-12-31).

- Router: `mapProcedure` in `modules/boundaries/trpc.router.ts` gates add, upload, draw, every change to an
  area, and rematch. Viewing, validating and deleting stay open on every plan.
- Matching: the one check is in `requiredSetIdsForTenant`, which returns no maps without the plan. So a save
  or a job does nothing and does not fail. Do not add a second check in a caller.
- Existing `household_districts` rows stay after a downgrade, with two exceptions that would otherwise be
  wrong for ever: a home that moves loses its matched areas, and deleting an area removes it from its homes.
- A purchase or an upgrade calls `catchUpAddresses` (`modules/billing/address-catch-up.ts`), which queues the
  skipped lookups and an `unmatched` pass.
- `source = 'import'` sets, filters and columns are never gated.

`geocode_cache` (per tenant, keyed on `fingerprintGeocodeRequest` in
`lib/address-normalize.ts` — not on `households.address_fp_full`, whose spelling
rules may change while this key must stay the same) caches **`zero_results` as well as `success`** — a permanent "no
such address" is worth as much as a positive answer, otherwise every typo is
billable forever. It deliberately has **no foreign key to households**: it must
survive household deletion, which is what stops import → delete → re-import from
buying the same lookups twice. It is per tenant, not global, because a shared
cache would disclose that another workspace holds a given address.

**Company enrichment** (`enrich_company_google`) follows the identical pattern
(`companies/services/companies-enrichment.service.ts`) — a Places text search +
details lookup that fills website/phone/industry/description **only where blank**.
The user-facing **Enrich / Re-check Google** button
(`companies.enrich` tRPC mutation → `queueEnrichment`) passes `force: true` to
re-run even when already enriched; the first-load auto-queue does not.

## Electoral geography — `boundary_sets` / `boundary_features` / `household_districts`

`households.district`, `households.precinct` and `households.ward` **no longer
exist** (dropped, along with `turfs.ward`, by a migration since folded into the
`schema.sql` baseline). Three text columns could hold three answers, but one US address
is simultaneously in a congressional district, both state legislative districts,
a council district and a precinct — so each pass overwrote the last.

| Table                 | Holds                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `boundary_sets`       | One named, versioned map layer. `role` ∈ `seat_area` / `subdivision` / `locality` is **the only place meaning lives**         |
| `boundary_features`   | One row per named area of an editable set: `geometry` (GeoJSON Polygon/MultiPolygon) + `bbox` `[minLng,minLat,maxLng,maxLat]` |
| `household_districts` | One row per household per layer — `UNIQUE (household_id, set_id)`                                                             |

**Grid columns: one per map.** The people and household grids show one area
column per boundary map the workspace holds — the campaign's own map first,
headed with the campaign's word for its areas (`electoral_area`), then one
column per other map, headed with that map's own `label` and carrying the field
name `area_set_<boundary set id>`. Built by `listAreaSetColumns` /
`areaSetLateralSelects` / `areaSetOuterSelects` / `areaSetRefs` in
`lib/gis/electoral-areas.ts`, selected by both `persons-grid-query.repo.ts` and
`households-grid-query.repo.ts`, and served to the browser by the `boundaries.areaColumns`
tRPC query (frontend: `services/area-columns.service.ts`). Seat-area maps are
visible by default and subdivision/locality maps start hidden — decided by
`role`, never by the map's name. The CSV export already did the same thing
(`electoralExportColumns`), and the two must keep agreeing.

The unique key is `(household_id, set_id)` and **not** `(household_id, level)`
or `(…, kind)` on purpose: a Massachusetts household is genuinely in a ward and
a precinct (both subdivisions of the same city), and a redistricting year needs
the outgoing and incoming maps on the same household on the same day. Never
infer meaning from a layer's **name** — an Ontario "ward" is a seat area, a
Massachusetts "ward" is not. Read `boundary_sets.role`.

**Four ways a workspace gets a map. Three need Movement or the Campaign add-on; the import works on every plan.** A CSV import that
already carries district columns (`source = 'import'` — those sets hold no
polygons and are skipped by the matcher), an uploaded GeoJSON (`'upload'`),
polygons drawn on the map (`'drawn'`), or a map picked from the published
catalog (`'bundled'`).

**The published catalog holds six maps as of 2026-08-06** (built and checksummed
by `npm run boundary-catalog -- build`): Canadian federal ridings, Ontario and
Alberta provincial ridings, and US congressional, state senate and state house
districts. **Municipal wards and precincts are deliberately absent** — there is
no common publisher or format, and a single state's precinct file exceeds the
5,000-areas-per-set cap. So the product knows a user's riding or legislative
district out of the box, and does **not** know their city council ward. Say
exactly that and no more.

Adding a jurisdiction means a person reads the publisher's licence, then runs
the build and upload commands; the entry file is generated, never hand-edited.
Whenever `PUBLISHED_BOUNDARY_ENTRIES` gains or loses a jurisdiction, the site
and help copy listing the covered jurisdictions changes in the same commit —
see the boundary row in `pplcrm-website-claims` for the exact locations.

### The published catalog (`libs/common/src/lib/boundaries/catalog/`)

| File                 | What it is                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `catalog.types.ts`   | `PublishedBoundaryEntry` — slug, office, vintage, publisher, licence, counts, `sha256`    |
| `catalog.entries.ts` | **Generated.** Written by `npm run boundary-catalog -- build`. Never hand-edit            |
| `index.ts`           | `findPublishedBoundary`, `publishedBoundariesFor(Offices)`, `publishedBoundaryStorageKey` |

Four rules that are load-bearing rather than stylistic:

- **A catalog entry is immutable, and a file is never rewritten in place.** A
  redistricting is a NEW slug with a new `vintage`; the old entry gets
  `supersededBy`. A workspace keeps the edition it added, because a campaign
  fighting an election under the old lines needs the old lines.
- **The bytes are checked against the entry's `sha256` before they are parsed.**
  A file that does not match what the catalog describes is refused.
- **Published features are cached by CATALOG SLUG, not by set id.** Every
  workspace holding the same map shares one parsed, frozen copy. Keyed by set id
  a dozen workspaces would exhaust the whole cache budget with one national map.
- **A layer whose file cannot be read is OMITTED from the answer of `findAreasAt`, not
  returned empty**, and callers scope `applyHouseholdMatchesBatch` to the layers
  they actually got back. "We could not open that map" must never be stored as
  "that map places this household nowhere" — that would erase every household's
  riding because of one failed download.

Files are looked for in `GIS_BOUNDARY_DATA_DIR`, then `gis-boundaries/` beside
the bundle, then `boundary-data/` beside the source, then blob storage under the
reserved `catalog/boundaries/` prefix. The last step is what lets the catalog
cover every province and state without any of it being in the container image.

Maintainer tooling is `scripts/boundary-catalog.ts` (`npm run boundary-catalog --
build | validate | upload`) with its input in `scripts/boundary-catalog-sources.ts`.
It refuses any source whose `licenceVerified` is false.

### The functions in `apps/backend/src/app/lib/gis/`

| File                  | What to call                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boundary-areas.ts`   | `findAreasAt` (points against maps, `'first'` area or `'all'` with a count), `findBoundarySets`, `listAreaNames` and `listStoredAreas` (no outlines), `readOutlines`, `mapReadSlots`  |
| `boundary-match.ts`   | `requiredSetIdsForTenant`, `matchHouseholdBoundaries` (one household, already geocoded), `matchPointsToSets`, `applyHouseholdMatches(Batch)`, `asCoordinate`                          |
| `boundary-store.ts`   | `loadPublishedFeatures` (one file at a time, cached by catalog slug), the cache of single outlines, `featureContainsPoint` (bbox reject, then ray cast), `invalidateBoundarySetCache` |
| `geojson-size.ts`     | `measureGeoJson`: counts the points and values of an uploaded file before `JSON.parse` sees it                                                                                        |
| `point-in-polygon.ts` | `isPointInPolygon`, `isPointInMultiPolygon` — pure ray casting, holes honoured                                                                                                        |
| `boundary-jobs.ts`    | `enqueueBoundaryMatch`, `enqueueBoundaryMatchContinuation`, `runningBoundaryMatchCount`, `BOUNDARY_MATCH_BATCH_SIZE`                                                                  |
| `geocode-cache.ts`    | `geocodeAddressCached`, `lookupGeocodeCache`, `rememberGeocode`                                                                                                                       |

**Never read a whole map into memory.** The API has a heap of 768 MB, which every workspace shares, and a
workspace may hold 100 MB of outlines. `findAreasAt` asks the database which areas have a box (`bbox`)
around a point and reads only those outlines, in groups of at most 2 MB (`boundary_features.geometry_bytes`,
a generated column). Outlines it used are kept in a cache of 48 MB, by area id and version. Work over
many homes runs inside `mapReadSlots.run(...)` (two at once in one process) and handles one map after
another. Do not wait for that slot while you hold a database connection.

**A map that cannot be read is left out of the answer.** `matchPointsToSets` returns the ids of the maps it
consulted. Pass exactly those to `applyHouseholdMatchesBatch`, so stored answers of the other maps stay.

**Limits of uploads and drawings** (`libs/common/src/lib/schemas/boundaries.schema.ts`): 20 MB and 1,000,000
points per file, 5,000 areas per map, 50,000 points per area, 50 maps, and 100 MB of outlines per workspace
together (`assertTotalSize`, under an advisory lock, published maps not counted). One upload is read at a
time; the next one waits up to 30 seconds. An edit that makes an outline smaller is always allowed.

`requiredSetIdsForTenant` derives the layers to match from the workspace's
**active campaigns** (jurisdiction + region + chamber must agree), **plus** every
layer the workspace made itself (uploaded or drawn), always — otherwise drawing
a map would appear to do nothing until a campaign was configured.

Overlapping hand-drawn areas are resolved by a fixed sort (name, then code, by
code point — not `localeCompare`, whose collation varies by Node/ICU build) so
the same household never flips between two areas between runs; overlaps are
reported through validation counts instead of being resolved silently.

`households.boundary_checked_at` means "this position was tested against **every** map". Clear it wherever
the position is cleared or replaced. A pass over one map renews it only for households already tested
against the current version of the other maps; if any household is left, that pass queues an `unmatched`
pass over all maps. `matchHouseholdBoundaries` sets it for one household.

Two background jobs (`jobs/handlers/boundaries.handlers.ts`):
`match_boundaries` (enqueued inside the transaction of any boundary write;
`scope: 'all' | 'unmatched'`, keyset `cursor`, re-queues itself per batch) and
the nightly `sweep_unmatched_boundaries`.

### Gone — do not reach for these

`apps/backend/src/app/lib/gis/boundaries.geojson` (three rectangles over
downtown Chicago labelled "Ward 1/2/3") is **deleted**, and with it
`loadBoundaries()` and `matchCoordinatesToDistrict()` from `geocoding.ts`. It
never worked: any address outside those boxes resolved to nulls, it was never
copied into a deployed build, and the loader resolved a source-tree path from
the process working directory. `isPointInPolygon` / `isPointInMultiPolygon`
moved to `point-in-polygon.ts` and are re-exported from `geocoding.ts`.

## Adding a new geo/Google background job

Same rules as `pplcrm-trpc-backend`'s outbox section: add the payload to the
discriminated union in `lib/jobs/job-payloads.ts`, a handler in `jobs/handlers/`, wire it in
`jobs/job-handlers.ts`, and insert the job row inside the triggering
transaction. Always gate real API calls behind the `isMockOrTest` check so tests
and un-keyed environments never hit the network.

## Config

`GOOGLE_MAPS_API_KEY` (backend `env.ts`, falls back to `VITE_GOOGLE_MAPS_API_KEY`)
and `VITE_GOOGLE_MAPS_API_KEY` (frontend `environment.ts`). No key configured →
addresses still save, the geocode job marks dev coordinates or the status chip
says it will geocode once configured, and `<pc-map>` shows its placeholder.
Never crash on a missing key.
