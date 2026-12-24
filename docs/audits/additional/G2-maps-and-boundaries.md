# G2 — Maps and boundaries

Investigator G2 of the December 2026 correctness audit. Commit 6cc9539ea. Database slot 21.

## 1. Scope and method

Scope: `modules/boundaries`, `lib/gis`, `lib/routing`, the turf cutting engine and its choice of map, address lookups and their cache, `household_districts`, the electoral area columns in lists, grids and exports, `jurisdictions` and the published map catalog in `libs/common`, the Boundaries settings page, and the shared map component.

Method: read the code of each part from the action of the user to the stored row and back to the screen; listed the rules the code states for itself; tried to break each one with changed addresses, renamed areas, unreadable files, overlapping requests, empty maps and equal names; then tried to disprove every suspicion against callers, constraints, comments, existing tests, the Help Center and the repair report. Twelve of the thirteen findings are reproduced by tests that fail today. No production code was changed. Nothing was sent to an outside service; the address provider was replaced by a fixed reply.

Tests written (all new files):

| File                                                                                   | Failing tests | Passing controls                         |
| -------------------------------------------------------------------------------------- | ------------- | ---------------------------------------- |
| `apps/backend/src/app/modules/households/seat-status.auditG2.spec.ts`                  | 6             | control assertions inside the tests      |
| `apps/backend/src/app/modules/canvassing/turf-areas.auditG2.spec.ts`                   | 2             | 1                                        |
| `apps/backend/src/app/modules/boundaries/maps.auditG2.spec.ts`                         | 3             | control assertions inside the first test |
| `apps/backend/src/app/lib/gis/inexact-answer.auditG2.spec.ts`                          | 1             | 1                                        |
| `apps/frontend/src/app/experiences/settings/boundaries/parts/fit-card.auditG2.spec.ts` | 1             | 1                                        |

## 2. Business invariants checked

| Invariant                                                                        | Where enforced                                         | Result                       |
| -------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------- |
| A point in a hole is outside the area; any part of a multi-part area counts      | `lib/gis/point-in-polygon.ts`                          | Holds                        |
| A point on an edge shared by two areas with equal corners belongs to one of them | same, half-open comparison                             | Holds                        |
| Coordinates are longitude first in stored maps and latitude first elsewhere      | `boundary-geojson.ts`, `boundary-store.ts`             | Holds                        |
| A point in two overlapping areas gets the same area on each run                  | `boundary-store.ts`, ordered by name                   | Holds                        |
| A map that cannot be read does not erase areas already stored                    | `boundary-match.ts`                                    | Holds                        |
| "Outside the map" is said only after the household was tested against that map   | `households.boundary_checked_at`, `electoral-areas.ts` | Broken: G2-5, G2-8           |
| "In your riding" means the riding the campaign contests                          | `campaign_areas`, compared by name                     | Broken: G2-1, G2-4           |
| The main area column shows the campaign's own level of government                | `resolveSeatSetId`                                     | Broken for voter files: G2-3 |
| A turf never spans two areas                                                     | `cutting-engine.ts`, `turf-boundary.ts`                | Broken: G2-6, G2-7           |
| "Located" means that the address was found                                       | `geocode-address.ts`                                   | Broken: G2-2                 |
| A late lookup is not stored for a changed address                                | `geocoding.ts`                                         | Holds (repaired)             |
| Two edits of one area both survive                                               | `modules/boundaries/controller.ts`                     | Broken: G2-9                 |
| A map belongs to one workspace                                                   | every query filters on the workspace                   | Holds                        |
| An export refuses a filter on a deleted map                                      | `export-filters.ts`                                    | Holds                        |

## 3. Findings

### G2-1 — On the national US maps, every state's district with the same number counts as "in your district"

- Severity P2. Status: reproduced.
- Where: `apps/backend/src/app/modules/households/electoral-areas.ts:193-202`, `:248-252`, `:299`; `apps/backend/src/app/modules/campaigns/controller.ts:308-316`; `libs/common/src/lib/schemas/campaigns.schema.ts:85-90`.
- What happens: the published US maps are one file for the whole country. Their area names are "Congressional District 12" and the like, without the state. The state is only in the code. A campaign's area is stored and compared by name, and the form offers each name once. An Ohio campaign for District 12 therefore reads "In your congressional district" on households in District 12 of Texas.
- Trigger: a US workspace adds a published congressional, state senate or state house map, chooses its district in the campaign form, and holds households in more than one state, for example donors.
- Evidence: `scripts/boundary-catalog-sources.ts` says that the code "is what keeps District 12 in Texas distinguishable from District 12 in Ohio", but no seat comparison reads it. `campaign_areas` has a code column that is never written.
- Attempts to disprove: the campaign's state is used to choose the map, and a national map has no region, so nothing narrows it to the state. The form gives no way to choose the state's own district. List rules on the main area column have the same limit.
- Reproduction: `seat-status.auditG2.spec.ts`, "counts only the district of the campaign's own state". `expected 'in' to be 'other'`.
- Regression test: the same.
- Repair: store the area's code when it is chosen from a map and compare the code when both sides have one. Offer areas of the campaign's own state, or show the state beside the name.

### G2-2 — An address the provider could not find is stored as "Located" in the centre of the town

- Severity P2. Status: reproduced with a fixed reply; the provider itself was not called.
- Where: `apps/backend/src/app/lib/gis/geocode-address.ts:112-122`; `apps/backend/src/app/lib/gis/geocoding.ts`.
- What happens: for a street it does not know, the provider usually answers with the town, marked `partial_match` and `APPROXIMATE`. The code takes the first result and ignores both marks. The household becomes "Located", gets the ward and riding of the town centre, and is cut into a turf there. The answer is also remembered for that address.
- Trigger: a misspelled street, a rural route or a post office box with a town, on a plan with address lookups.
- Evidence: `partial_match` is not read anywhere. `location_type` is stored in `households.type`, and no code or screen uses it. The Help Center says that an address that could not be found shows "Address problem".
- Attempts to disprove: `isIncompleteAddress` stops only addresses without a street, or without both town and postal code. The chip, the grid and the turf preview show nothing that tells the two cases apart. No comment accepts this.
- Limit: how often the provider answers this way was not measured.
- Reproduction: `inexact-answer.auditG2.spec.ts`. Received `{ status: 'success', areas: ['Downtown ward'] }`, expected no areas.
- Repair: treat a town-level answer as not found, or keep it with a separate status that is left out of matching and turf cutting. Decide separately about postal-code level answers.

### G2-3 — A voter file with several district columns makes the wrong column the campaign's own map

- Severity P2. Status: reproduced.
- Where: `apps/backend/src/app/modules/households/electoral-areas.ts:609-647` (list of columns), `:684-701` (sets created without a chamber, all with the campaign's jurisdiction), `:69-89` (choice).
- What happens: each imported column becomes a set. State house, state senate, congressional and ward sets are all created as seat areas of the campaign's jurisdiction, with no chamber. The choice between them falls to the highest id, which is the last column in the fixed list, normally Ward. A state senate campaign then sees ward names in its own district column, and every household inside its district reads "Outside your legislative district".
- Trigger: a US campaign imports a voter file with, for example, state house, state senate and ward columns, and has no map with outlines for that office.
- Attempts to disprove: the chamber filter accepts sets without a chamber, so it removes nothing. An existing test fixes only that the choice is the same each time, not that it is right. Adding a published map for the office corrects it, because maps with outlines come first. The user is not told this.
- Reproduction: "answers a state senate campaign from the state senate column". `expected 'other' to be 'in'`. With only the senate column the answer is right.
- Repair: give each imported column its own chamber and jurisdiction, and prefer an exact chamber match to a set without one.

### G2-4 — Renaming an area on the map takes it away from the campaigns that represent it

- Severity P2. Status: reproduced.
- Where: `apps/backend/src/app/modules/boundaries/controller.ts:566-617`; `apps/backend/src/app/modules/boundaries/repositories/boundary-features.repo.ts:63`; `apps/backend/src/app/modules/households/electoral-areas.ts:299`.
- What happens: the rename updates the area and the turfs cut from it, but not `campaign_areas`, which also stores the name. After the next match every household in the campaign's own area changes from "in" to "other".
- Trigger: an Admin corrects the name of an area on a drawn or uploaded map that a campaign represents.
- Evidence: the code explains why turfs must follow a rename. The Help Center says "the new name shows everywhere immediately".
- Attempts to disprove: no other code updates `campaign_areas`. The campaign form keeps showing the old name, with no warning, and saving it again changes nothing.
- Reproduction: "stays the area the campaign represents". `expected 'other' to be 'in'`.
- Repair: rename the campaign's areas of the same map in the same transaction, or refer to the area by id or code.

### G2-5 — Matching one map marks the households as checked against every map

- Severity P2. Status: reproduced.
- Where: `apps/backend/src/app/jobs/handlers/boundaries.handlers.ts:156-166`, `:212-229`.
- What happens: a job for one map stamps `boundary_checked_at`. That stamp is one value for the household and means "tested against the current maps". If another map was not tested, because its file was unreadable or its job failed, its households now read "Outside the map", and the nightly pass, which looks only for older stamps, never tests them.
- Trigger: a published map cannot be read, or its job fails for good; then an Admin adds or edits an area of another map.
- Evidence: the comment at this place says that the stamp must not be written while a map is unreadable. The check compares only with the maps of this job, so it does not cover this case.
- Attempts to disprove: the next change of the untested map, or "Re-match households", corrects it. Nothing prompts the user to do that. The nightly job is described as the safety net for exactly this case.
- Reproduction: two tests. `expected 'outside' to be 'unknown'`; and after the nightly pass `expected [ 'Ward 1' ] to deeply equal [ 'Milton', 'Ward 1' ]`, while a household never matched before gets both.
- Repair: stamp only after a pass over all required maps, or keep the time per map.

### G2-6 — Creating an empty precinct map stops turfs from following the ward map

- Severity P2. Status: reproduced.
- Where: `apps/backend/src/app/modules/canvassing/lib/turf-boundary.ts:160-188`; `apps/backend/src/app/modules/canvassing/services/turf-cutting.service.ts:123-127`.
- What happens: a voting subdivision map is always preferred to a seat map, even with no areas in it. All doors then have no area, and turfs cross ward lines. The preview still says "a turf never crosses a boundary line".
- Trigger: somebody presses "Create map and start drawing" for a voting subdivision map and leaves it unfinished; then turfs are cut. By reading, the same false statement appears for a new map whose first matching pass has not finished.
- Evidence: `resolveSeatSetId` has a rule that puts such empty maps last, with a comment that names this case. The choice for turfs did not get the rule.
- Attempts to disprove: `feature_count` is 0 for the empty map, and the ordering only compares maps of the same role. The dialog has no other warning. Deleting the empty map and cutting again corrects it, but turfs already cut stay.
- Reproduction: `turf-areas.auditG2.spec.ts`, "keeps cutting against the ward map after an empty precinct map was created". `expected false to be true`. The control passes.
- Repair: leave out maps with a count of 0, and set `bounded` from the doors that have an area.

### G2-7 — Two areas with the same name on one map are cut as one area

- Severity P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/canvassing/lib/cutting-engine.ts:138-151`; `apps/backend/src/app/modules/canvassing/repositories/turfs.repo.ts:301-320`.
- What happens: doors are grouped by area name. "Precinct 1" of two counties, or the same district number of two states, becomes one group, and one turf can hold doors far apart.
- Trigger: an uploaded map of several counties, or a national US map, with doors in two areas of the same name.
- Attempts to disprove: the upload accepts equal names without a notice, and the code that tells them apart is stored on the household but not read here. Large groups are split by position, so only the turfs at the border between the two groups mix them.
- Reproduction: "does not put the doors of two different precincts with the same name into one turf". `expected false to be true`.
- Repair: group by map, code and name. Same root cause as G2-1.

### G2-8 — After an address change the household reads "Outside the map" before the new address was looked up

- Severity P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/households/services/households.service.ts:42`, `:252-253`; `apps/backend/src/app/modules/households/repositories/households-merge.repo.ts:144-153` (by reading).
- What happens: the change clears the position and the areas but keeps `boundary_checked_at`. The record page and the grid then say "Outside the map", a finished answer, instead of "Not placed on the map yet".
- Trigger: staff type another address for a located household. It lasts until the lookup succeeds, and stays when the lookup fails or the plan has no lookups.
- Evidence: the comment on the status names this confusion as the thing to avoid.
- Attempts to disprove: no trigger clears the stamp. A failed lookup keeps it as well.
- Reproduction: "is not reported as outside the map before the new address was looked up". `expected 'outside' to be 'unknown'`.
- Repair: clear the stamp together with the position, in the edit, the merge and the failed lookup.

### G2-9 — Two overlapping edits of one area: the later one puts back the older value

- Severity P3. Status: reproduced with the two reads held together.
- Where: `apps/backend/src/app/modules/boundaries/controller.ts:571-598`.
- What happens: the area is read before the transaction, and name, code and outline are written together. A rename that overlaps the saving of a new outline restores the old outline, or the other way round. Both show a success message.
- Trigger: "Save name" while a reshape is being saved, because the page saves the outline by itself after a pause; or two Admins on one map.
- Attempts to disprove: `renameSelected` checks its own saving state, not that of the outline. Without holding the reads the test passed, so the time window is short.
- Reproduction: `maps.auditG2.spec.ts`, "keeps both changes when an area is renamed while its new outline is being saved". Received name "Ward 1", expected "Riverside".
- Repair: write only the fields that were sent, or lock the row and read it inside the transaction.

### G2-10 — A map file that starts with a byte order mark is accepted by the page and refused by the server

- Severity P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/boundaries/controller.ts:832`; `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-upload-view.ts` (`file.text()`).
- What happens: the browser drops the mark, so the page lists the areas. The server keeps it and answers that the file "is not valid JSON".
- Trigger: a GeoJSON file saved by a Windows tool as UTF-8 with the mark.
- Attempts to disprove: no step between upload and parsing removes the mark.
- Reproduction: "reads an uploaded file that starts with a byte order mark". Received `"wards.geojson" is not valid JSON, so it cannot be read as GeoJSON.` The same file without the mark is added.
- Repair: remove a leading mark before parsing.

### G2-11 — A map file in metres is refused with a wrong reason

- Severity P3. Status: reproduced.
- Where: `apps/backend/src/app/modules/boundaries/controller.ts:866-913`; `libs/common/src/lib/schemas/boundaries.schema.ts:128`.
- What happens: the page says how many areas it found. After the upload the server says "None of the shapes in that file are areas", although they are. The real reason, coordinates that are not degrees, is not given. In a file where only some outlines are invalid, those are left out with only a server log line.
- Trigger: a city's GeoJSON file exported in a projected coordinate system.
- Attempts to disprove: the page checks only the structure, on purpose, and leaves the values to the server.
- Reproduction: "says that the coordinates are the problem when a file is not in degrees".
- Repair: tell a wrong kind of shape from an invalid outline, name the coordinate range, and return the number left out.

### G2-12 — A new, empty map says "No household has coordinates yet"

- Severity P3. Status: reproduced.
- Where: `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-fit-card.ts:41-43`.
- What happens: the server examines nothing when the map has no areas and still sends the number of located households. The card looks only at the examined number and states that no household has coordinates. It is shown each time a map is created to draw in, and for a published map whose file cannot be read.
- Trigger: "Create map and start drawing" in a workspace with located households.
- Attempts to disprove: the card is shown for every open map, whether or not it has areas.
- Reproduction: `fit-card.auditG2.spec.ts`. The page text contains the sentence with 120 located households. The control passes.
- Repair: use `total_geocoded` to choose the sentence.

### G2-13 — The notes typed for a new drawn map are lost

- Severity P3. Status: code-confirmed, no test.
- Where: `apps/backend/src/app/modules/boundaries/controller.ts:345-374`; `libs/common/src/lib/schemas/boundaries.schema.ts:249-252`; `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-draw-new-view.ts:62`.
- What happens: "Notes (optional)" is sent and accepted, but not stored. `boundary_sets` has no column for it, and no screen shows it.
- Trigger: fill in the field and create the map.
- Attempts to disprove: searched the module for the field; the only uses are the form and the schema.
- Suggested regression test: create a map with notes and read them back.
- Repair: store and show the notes, or remove the field.

## 4. Rejected suspicions

- **A refresh keeps a door whose corrected address is in another area.** The confirmation says that doors still in the list "stay exactly as they are".
- **An address change keeps the area names from a spreadsheet, and those of a map that cannot be read.** An existing test in `households/controller.spec.ts` states both on purpose.
- **A list rule that names a deleted map matches everyone.** The rule builder offers only the two general area fields, and exports refuse the filter.
- **A deleted map breaks turfs and campaigns.** The turf keeps its area name, refresh adds nothing and says why, and the campaign keeps its area by name.
- **Moving a whole area that has a hole leaves the hole behind.** True in `replaceOuterRing`, but it needs an uploaded area with a hole that is dragged as a whole; too small to report as a finding.
- **The driving order is not the shortest.** The number of improvement steps is limited on purpose; no stop is lost or repeated.
- **Two match jobs of one workspace wait for each other for ever.** The lowest job id continues.
- **A national map is shown cut off.** The page says so.
- **The Help Center says that only maps of active campaigns are matched, while the code matches every map.** Wrong text, no wrong result.

## 5. Coverage ledger

| Area                                        | Depth     | Note                                                                |
| ------------------------------------------- | --------- | ------------------------------------------------------------------- |
| `lib/gis`                                   | Full read | Tests run against five paths                                        |
| `lib/routing`                               | Full read | Retired route planner included; no test run                         |
| `modules/boundaries`                        | Full read | Tests of upload, create, update                                     |
| `boundaries.handlers.ts`                    | Full read | Tests of one-map and nightly passes                                 |
| `electoral-areas.ts`                        | Full read | Tests of the record page answer; the grid's SQL compared by reading |
| Turf cutting engine, choice of map, refresh | Full read | Tests of cutting                                                    |
| `households.service.ts`                     | Full read | Test of the address change                                          |
| Household merge, position and areas         | Partial   | By reading                                                          |
| `campaign_areas`, campaign form area picker | Partial   | Suggestions tested                                                  |
| Imports of district columns                 | Partial   | Tested through the shared functions, not a file                     |
| Exports and their filters                   | Partial   | By reading                                                          |
| `jurisdictions`, map catalog                | Partial   | Catalog entries and sources in full                                 |
| Settings, Boundaries page                   | Full read | One test                                                            |
| `pc-map`                                    | Full read | No test                                                             |
| Coverage report                             | Partial   | By reading                                                          |

## 6. Not examined and limits

- The published map files themselves were not opened. Their area names come from the publisher's field named in the source list.
- The address provider was not called.
- No browser was used. Drawing, dragging and snapping were read only.
- Time and memory for files near the 20 MB limit were not measured.
- Maps near the 180th meridian were not tested.
