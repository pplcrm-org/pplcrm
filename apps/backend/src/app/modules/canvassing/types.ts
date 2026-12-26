import type { LocationPrecision, TurfMode, TurfTravel } from '../../../../../../libs/common/src';
import type { CutPreview } from './lib/cutting-engine';
import type { TurfCanvasser } from './repositories/turf-assignments.repo';
import type { ResponseMix } from './repositories/turf-knocks.repo';

/** One resident as the companion payload needs them — see `peopleByHousehold`. */
export interface ResidentRow {
  id: string;
  name: string;
  last_name: string | null;
  dnc: boolean;
  deceased: boolean;
  senior: boolean | null;
  has_email: boolean;
}

/** Derived display status — computed from stored lifecycle + knock activity. */
export type TurfDisplayStatus = 'draft' | 'assigned' | 'in_field' | 'complete' | 'retired';

export interface TurfListItem {
  id: string;
  /** The turf's own campaign, which is also the campaign its join links belong to. */
  campaign_id: string | null;
  name: string;
  status: TurfDisplayStatus;
  /** What the outing is for — controls chips, door screen and report words. */
  mode: TurfMode;
  /** How the volunteer moves — street view (walk) or ordered route view (drive). */
  travel: TurfTravel;
  list_id: string | null;
  list_name: string | null;
  /**
   * The cut's doors-per-turf setting, null for a turf added by hand. With a null list this is
   * what tells "cut from the Everyone universe" apart from "built by hand" in the UI.
   */
  target_doors: number | null;
  /**
   * The area this turf covers — 'Ward 12', 'Poll 043'. Null means the turf has no area of its
   * own: it was cut with no boundary map, or its doors fell outside every area of the map that
   * was used. Either way the doors were grouped on geography alone, and the UI says so rather
   * than showing a blank.
   */
  boundary_name: string | null;
  /**
   * The map the turf was cut against, null when it was cut with no map or the map was later
   * deleted. A named area with a null map id is the "map is gone" state: refresh can remove
   * doors but cannot add any, and the refresh explainer/toast say so instead of promising growth.
   */
  boundary_set_id: string | null;
  centroid_lat: number | null;
  centroid_lng: number | null;
  door_count: number;
  attempted: number;
  conversations: number;
  /** Everyone currently walking this turf. Several volunteers can share one turf. */
  canvassers: TurfCanvasser[];
  /** Whether any active companion link exists. The raw token is never returned (M5). */
  has_link: boolean;
  last_activity_at: string | null;
}

/**
 * What a companion data request has been authorized against, whether it arrived with a
 * capability link or a device session. Structurally the useful subset of a resolved
 * assignment, so both paths feed the same payload/ops code.
 */
export interface CompanionContext {
  /** The assignment row — the identity a street claim is filed under. */
  id: string;
  tenant_id: string;
  turf_id: string;
  volunteer_person_id: string | null;
  created_by: string;
  expires_at: Date | null;
}

export interface FieldSummary {
  turfCount: number;
  inFieldCount: number;
  doorsAttempted: number;
  doorsTotal: number;
  /** Turfs with nobody assigned, see `turfWaitsForCanvasser`. */
  waitingCount: number;
  /** Canvassers with an open shift right now — the Live tab's count pill. */
  outNowCount: number;
}

// ---- Live tab payloads --------------------------------------------------------------

/**
 * A turf as the live board reads it, distinct from the stored lifecycle. `waiting` is the same
 * "nobody is assigned" that the turf table and the header sentence use (`turfWaitsForCanvasser`).
 * `not_started` has canvassers, but nobody is out on it and it has no knocks today.
 */
export type LiveTurfStatus = 'finished' | 'waiting' | 'walking' | 'paused' | 'not_started';

/** One canvasser with an open shift. Coordinates are omitted under turf precision. */
export interface LiveCanvasser {
  shift_id: string;
  person_id: string;
  name: string;
  turf_id: string;
  turf_name: string;
  started_at: string;
  /** Server receive time of the newest ping; null before the first one. */
  last_ping_at: string | null;
  location_state: 'sharing' | 'off' | 'unknown';
  /** Campaign privacy setting for this shift's campaign. */
  precision: LocationPrecision;
  position: { lat: number; lng: number } | null;
  /** Today's decimated trail (open shifts, street precision only). */
  path: { lat: number; lng: number }[] | null;
  doors: number;
  conversations: number;
  distance_m: number;
  /** 5-minute knock buckets over the shared tape window — drawn as runs and gaps. */
  tape: boolean[];
}

/** A shift that closed today — the "Wrapped up today" group. Never carries a position. */
export interface LiveWrappedShift {
  shift_id: string;
  person_id: string;
  name: string;
  turf_id: string;
  turf_name: string;
  started_at: string;
  ended_at: string;
  doors: number;
  conversations: number;
  distance_m: number;
  tape: boolean[];
}

export interface LiveTurf {
  id: string;
  name: string;
  centroid_lat: number | null;
  centroid_lng: number | null;
  door_count: number;
  attempted: number;
  status: LiveTurfStatus;
  /** For turfs with no open shift, when somebody is out: who is closest and how far. */
  nearest_crew: { name: string; distance_m: number } | null;
}

export interface CanvassLive {
  as_of: string;
  /** Start of the shared knock-tape window (shared so every row's track lines up). */
  tape_start: string;
  out_now: number;
  /** When the most recent shift ended, for the nobody-out empty state. */
  last_shift_ended_at: string | null;
  canvassers: LiveCanvasser[];
  wrapped: LiveWrappedShift[];
  turfs: LiveTurf[];
}

/** The person page's canvassing block. */
export interface PersonCanvassLive {
  open: {
    shift_id: string;
    turf_id: string;
    turf_name: string;
    started_at: string;
    last_ping_at: string | null;
    location_state: 'sharing' | 'off' | 'unknown';
    precision: LocationPrecision;
    position: { lat: number; lng: number } | null;
    path: { lat: number; lng: number }[] | null;
  } | null;
  today: { doors: number; conversations: number; support_ids: number; distance_m: number };
}

/** The turf page's "On this turf now" block. */
export interface TurfLive {
  now: LiveCanvasser[];
  earlier: LiveWrappedShift[];
}

export interface InFieldToday {
  doorsKnocked: number;
  conversations: number;
  responseMix: ResponseMix;
}

/** How a door reads on the §13.3 Coverage map, derived from its window knocks. */
export type CoverageStatus = 'conversation' | 'attempted' | 'not_yet';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface CoverageDoor extends LatLng {
  status: CoverageStatus;
}

/**
 * A turf boundary drawn as the convex hull of its doors (dashed on the map), with how far it has
 * been walked in the window asked for.
 *
 * The counts ride with the outline because the outline is what the map draws when there are too
 * many doors to draw individually. They are exact totals over every door in the turf, not a
 * summary of whichever doors were sent, so a turf shaded "half walked" really is half walked.
 */
export interface CoverageTurf {
  id: string;
  name: string;
  /** The area this turf covers, or null when it has none (no map, or outside every area of it). */
  boundary_name: string | null;
  path: LatLng[];
  doors: number;
  conversation: number;
  attempted: number;
  not_yet: number;
}

/** One row of the coverage roll-up: how far one area has been walked. */
export interface CoverageArea {
  /** The area's name, or `UNBOUNDED_AREA_LABEL` for doors in turfs with no area of their own. */
  boundary_name: string;
  doors: number;
  conversation: number;
  attempted: number;
  not_yet: number;
}

/** The doors on screen, in both answers below. */
interface CoverageDoors {
  /**
   * Individual doors, coloured by what happened at them — but only when few enough are inside the
   * rectangle asked for. Empty otherwise, and the shaded turf outlines are then what the map shows.
   * See {@link COVERAGE_MAX_DOORS}.
   */
  doors: CoverageDoor[];
  /** Located doors inside the rectangle asked for; the same as `doors_total` when none was given. */
  doors_in_view: number;
}

/** The whole picture: the doors on screen plus everything that describes the workspace. */
export interface CoverageFull extends CoverageDoors {
  doors_only: false;
  turfs: CoverageTurf[];
  byBoundary: CoverageArea[];
  /** Every located door in a cut turf, workspace-wide, whether or not any of them were sent. */
  doors_total: number;
  /**
   * The campaign's own word for one of these areas — 'Polling division', 'Precinct', 'Ward',
   * 'Riding'. Sent with the data because the right word depends on the campaign's declared
   * jurisdiction and region, which only the server knows. Never hard-code a word from it.
   */
  boundary_label: string;
  /** Plural of the same word, for the tab heading: "By polling division". */
  boundary_label_plural: string;
}

/**
 * The answer to a pan or a zoom: the doors inside the new rectangle, and nothing else.
 *
 * The turf outlines, the area roll-up, the workspace door total and the area word all describe the
 * whole workspace, so none of them can change because the map moved. Leaving them out means a pan
 * no longer rebuilds every turf's convex hull, re-aggregates every door by area, or runs the
 * boundary-word query, and no longer sends the caller back what it already holds. The caller keeps
 * the ones it was given by the request that carried no rectangle.
 */
export interface CoverageDoorsOnly extends CoverageDoors {
  doors_only: true;
}

export type Coverage = CoverageFull | CoverageDoorsOnly;

/** One door on the turf detail page: where it is, who lives there, what happened. */
export interface TurfDoor {
  household_id: string;
  walk_order: number;
  address: string;
  /** The address parts behind `address`: the walking order groups by street and sorts by number. */
  street: string | null;
  street_num: string | null;
  apt: string | null;
  lat: number | null;
  lng: number | null;
  status: CoverageStatus;
  attempts: number;
  last_outcome: string | null;
  last_response: string | null;
  last_canvasser: string | null;
  last_knocked_at: string | null;
  residents: { id: string; name: string; dnc: boolean }[];
  /** What volunteers wrote in their surveys here, newest first. Staff only: phones never get notes. */
  survey_notes: DoorSurveyNote[];
}

/** One survey's note and issues. `person_name` is null when the answers were the whole household's. */
export interface DoorSurveyNote {
  person_name: string | null;
  canvasser_name: string | null;
  recorded_at: string;
  note: string | null;
  issues: string[];
}

/**
 * A canvasser as the turf detail page shows them: their roster membership (when
 * they're still on it) plus the work credited to their name.
 *
 * Knocks store `canvasser_name`, not a volunteer id, so work is matched to the
 * roster by name — and someone taken off the roster keeps their credit here with
 * `active: false` rather than having their doors vanish from the turf.
 */
export interface TurfRosterEntry {
  assignment_id: string | null;
  person_id: string | null;
  name: string;
  team_id: string | null;
  team_name: string | null;
  assigned_at: string | null;
  expires_at: string | null;
  active: boolean;
  doors: number;
  conversations: number;
  last_knock_at: string | null;
}

export interface TurfDetail {
  id: string;
  name: string;
  status: TurfDisplayStatus;
  /** What the outing is for — controls chips, door screen and report words. */
  mode: TurfMode;
  /** How the volunteer moves — street view (walk) or ordered route view (drive). */
  travel: TurfTravel;
  list_id: string | null;
  list_name: string | null;
  /** As on the list page: set with no list = cut from Everyone; null = built by hand. */
  target_doors: number | null;
  campaign_name: string;
  /** The campaign the turf belongs to, so the page can link to it. */
  campaign_id: string | null;
  /** The area this turf covers, or null when it has no area of its own. */
  boundary_name: string | null;
  /**
   * The map the turf was cut against. Together with `boundary_name` this tells the page which
   * no-area story is true: name set = a real area (set may be null when the map is gone);
   * set without name = cut against a map but outside every area of it; both null = cut with
   * no map at all.
   */
  boundary_set_id: string | null;
  /** This campaign's word for that kind of area — 'Polling division', 'Ward'. */
  boundary_label: string;
  door_count: number;
  attempted: number;
  conversations: number;
  last_activity_at: string | null;
  centroid_lat: number | null;
  centroid_lng: number | null;
  /** Dashed outline of the turf — the convex hull of its geocoded doors. */
  boundary: LatLng[];
  canvassers: TurfRosterEntry[];
  doors: TurfDoor[];
}

/**
 * The engine's preview arithmetic plus whether a boundary map keeps doors apart in THIS cut.
 *
 * `bounded` is false when none of the doors has an area on a map that applies to the cut — the
 * workspace holds no map, none of the ones it holds matches the campaign's office, or the map has not
 * been matched yet — so the turfs will be grouped on geography alone.
 * The dialog words its boundary promise from this, never from "does any map exist", which proves
 * nothing about a particular cut.
 */
export interface CutPreviewResult extends CutPreview {
  bounded: boolean;
  /**
   * Doors in the chosen universe that the cut will leave out, because a turf of the same campaign
   * and mode already covers them. `doors` does not include them.
   */
  already_in_turf: number;
}

/** What a refresh did to a turf's doors. */
export interface TurfRefreshResult {
  added: number;
  removed: number;
  boundary_map_missing: boolean;
  /**
   * Doors that match the turf's list (or request pool) and area and are in no turf, but were not
   * added because the turf would have become too large or too spread out. Cutting the list again
   * puts them into turfs of their own.
   */
  left_out: number;
  /** Delivery outings only: waiting requests the outing took for doors it was already going to. */
  requests_joined?: number;
}
