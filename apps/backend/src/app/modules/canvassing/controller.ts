import type {
  AddTurfType,
  AssignTurfType,
  CompanionClaimSegmentType,
  CompanionDoorOutcome,
  CompanionHousehold,
  CompanionLocationPingType,
  LocationPrecision,
  CompanionOpAck,
  CompanionOpResultType,
  CompanionOpType,
  CompanionPerson,
  CompanionPersonResult,
  CompanionSegmentClaim,
  CompanionSurveyPrefill,
  CompanionSurveyType,
  CompanionTurfChoice,
  CompanionTurfChoices,
  CompanionTurfPayload,
  CompanionYardSign,
  CoverageRequestType,
  CutTurfsType,
  EnsureUniverseListType,
  FieldReportRangeType,
  IAuthKeyPayload,
  MapViewportType,
  KnockResponse,
  SupportLevel,
  TurfDeliveryPurpose,
  TurfMode,
  TurfTravel,
  UpdateCompanionSettingsType,
  UpdateTurfType,
  VotingStatus,
} from '../../../../../../libs/common/src';
import {
  COVERAGE_MAX_DOORS,
  CompanionOpResultObj,
  DEFAULT_NOT_RECENT_DAYS,
  KNOCK_TAPE_SLOT_MS,
  RECENT_KNOCK_WINDOW_DAYS,
  SUPPORT_LEVELS,
  TASK_OPEN_STATUSES,
  TURF_MODE_LABELS,
  VOTING_STATUSES,
  decimatePath,
  isKnockResponse,
  isLocationPrecision,
  knockTape,
  nearestPoint,
  universeListDescription,
  universeListName,
  universeListRules,
} from '../../../../../../libs/common/src';

import { TRPCError } from '@trpc/server';

import { env } from '../../../env';
import { assertVolunteerLinkResendAllowed } from '../../lib/volunteer-link-resend-limit';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import { volunteerMayRoam } from '../../lib/canvass-roam-policy';
import { chunk } from '../../lib/chunk';
import { escapeCsvCell } from '../../lib/csv';
import { notifyVolunteerOfLink, type VolunteerLinkSendResult } from '../../lib/mail/volunteer-link-notify';
import { publicMessageOf } from '../../lib/public-route-errors';
import { publicOrgName } from '../../lib/public-tenant';
import { orderStops, type OrderableStop } from '../../lib/routing/plan-routes';
import { turfAssignmentExpiry } from '../../lib/volunteer-link-policy';
import { CampaignPersonFactsRepo } from '../campaigns/repositories/campaign-person-facts.repo';
import { CampaignSubscriptionsRepo } from '../campaigns/repositories/campaign-subscriptions.repo';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
import { CompanionAccessController } from '../companion-access/controller';
import { DeliveriesController } from '../deliveries/controller';
import { ListsController } from '../lists/controller';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import {
  cutTurfs as clusterTurfs,
  previewCut as previewCutPlan,
  type CutPreview,
  type DoorPoint,
} from './lib/cutting-engine';
import { loadTenantTimeZone, localHourTodayUtc, localMidnightUtc } from '../../lib/local-time';
import { bindRequestTenant, pinnedCampaignId } from '../../lib/tenant-context';
import { fieldReportWindow, todayWindow } from './lib/report-window';
import { ListsRepo } from '../lists/repositories/lists.repo';
import { selectDoorsForRefresh, type RefreshSelection } from './lib/refresh-bounds';
import { resolveTurfBoundary, type TurfBoundaryContext } from './lib/turf-boundary';
import { CanvassShiftsRepo, type ShiftRow } from './repositories/canvass-shifts.repo';
import { TurfHouseholdsRepo, type CoverageDoorRow } from './repositories/turf-households.repo';
import { type TurfCanvasser, TurfAssignmentsRepo, generateTurfToken } from './repositories/turf-assignments.repo';
import {
  TurfKnocksRepo,
  type CanvasserWork,
  type FieldReport,
  type LastDoorKnock,
  type LiveKnockEvent,
  type ResponseMix,
} from './repositories/turf-knocks.repo';
import { TurfSegmentClaimsRepo } from './repositories/turf-segment-claims.repo';
import { TurfsRepo, type TurfRow } from './repositories/turfs.repo';

/** What a voter said at the door → the campaign support scale (§15). */
const KNOCK_RESPONSE_TO_SUPPORT: Partial<Record<KnockResponse, SupportLevel>> = {
  supporter: 'strong',
  undecided: 'undecided',
  non_supporter: 'against',
};

/**
 * "Not voting" / "Already voted" are turnout facts, not stances — they feed
 * voting_status. Door canvassing overwhelmingly happens during the advance-poll
 * window, so "already voted" is recorded as voted_advance.
 */
const KNOCK_RESPONSE_TO_VOTING: Partial<Record<KnockResponse, VotingStatus>> = {
  not_voting: 'not_voting',
  already_voted: 'voted_advance',
};

/**
 * `support_level` / `voting_status` are plain text columns, so a row written before a
 * vocabulary changed (or by an import) can hold a value the union no longer names. Narrow
 * rather than cast: an unrecognized value reads as "unknown" at the door, which is true.
 */
function isSupportLevel(v: unknown): v is SupportLevel {
  return typeof v === 'string' && (SUPPORT_LEVELS as readonly string[]).includes(v);
}

function isVotingStatus(v: unknown): v is VotingStatus {
  return typeof v === 'string' && (VOTING_STATUSES as readonly string[]).includes(v);
}

/**
 * Task-name prefix for "Error in data" reports. Also the dedupe key — one open review task
 * per person, matched by this prefix rather than by a flag column.
 */
const DATA_ERROR_TASK_PREFIX = 'Check door data:';

/** Door-level outcomes the Companion can render and re-record. */
const COMPANION_DOOR_OUTCOMES: readonly CompanionDoorOutcome[] = ['no_answer', 'inaccessible', 'refused', 'moved'];

/** Person-level no-conversation codes, in the same order the survey screen offers them. */
const COMPANION_PERSON_RESULTS: readonly CompanionPersonResult[] = [
  'not_home',
  'moved',
  'refused',
  'deceased',
  'data_error',
];

function isCompanionDoorOutcome(v: string): v is CompanionDoorOutcome {
  return (COMPANION_DOOR_OUTCOMES as readonly string[]).includes(v);
}

/**
 * The stored knock outcome as a person card reads it, or null.
 *
 * Null covers `cleared` and anything a future vocabulary adds: an outcome this build does
 * not understand shows as no result rather than as a wrong one.
 */
function personResultOf(outcome: string): CompanionPersonResult | null {
  return COMPANION_PERSON_RESULTS.find((r) => r === outcome) ?? null;
}

/** One resident as the companion payload needs them — see `peopleByHousehold`. */
interface ResidentRow {
  id: string;
  name: string;
  last_name: string | null;
  dnc: boolean;
  deceased: boolean;
  senior: boolean | null;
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
interface CompanionContext {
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
  waitingCount: number;
  /** Canvassers with an open shift right now — the Live tab's count pill. */
  outNowCount: number;
}

// ---- Live tab payloads --------------------------------------------------------------

/** A turf as the live board reads it, distinct from the stored lifecycle. */
export type LiveTurfStatus = 'finished' | 'walking' | 'paused' | 'waiting';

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

interface LatLng {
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
 * The engine's preview arithmetic plus whether THIS cut resolved a boundary map.
 *
 * `bounded` is false when no map applies to the cut — the workspace holds none, or none of the
 * ones it holds matches the campaign's office — so the turfs will be grouped on geography alone.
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
}

/**
 * What the coverage roll-up calls the bucket for doors in turfs that have no boundary area of
 * their own — cut with no map, or cut against a map whose areas all missed their doors.
 *
 * 'Unbounded' is the word the turf pages already use for this state. The old label 'Unassigned'
 * collided with this page's other meaning of the word (a turf with no canvasser assigned).
 */
const UNBOUNDED_AREA_LABEL = 'Unbounded';
const MIN_HULL_POINTS = 3;

type TurfCore = NonNullable<Awaited<ReturnType<TurfsRepo['getTurfCore']>>>;

// A turf is "in the field" if a knock landed within this window. Exported because the
// dashboard's field-operations card counts "knocking now" turfs with the same window —
// two definitions of "now" would eventually disagree.
export const IN_FIELD_WINDOW_MS = 6 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** The live board's knock tape begins at 3 PM on the workspace's clock unless someone started earlier. */
const TAPE_START_HOUR = 15;

/**
 * How long a street claim stands before it stops being believed.
 *
 * Long enough to cover a canvass shift without a volunteer having to re-claim the street
 * they are visibly standing on; short enough that a phone locked at the end of the
 * afternoon is not still telling Sunday's group that Scott Blvd is taken. Nobody is ever
 * blocked by a stale claim — the cost of getting this wrong is only a misleading label.
 */
const SEGMENT_CLAIM_TTL_MS = 6 * 60 * 60 * 1000;
const COMPANION_SOURCE = 'companion';

export class CanvassingController extends BaseController<'turfs', TurfsRepo> {
  private readonly turfHouseholds = new TurfHouseholdsRepo();
  private readonly assignments = new TurfAssignmentsRepo();
  private readonly knocks = new TurfKnocksRepo();
  private readonly segmentClaims = new TurfSegmentClaimsRepo();
  private readonly lists = new ListsController();
  private readonly campaignsRepo = new CampaignsRepo();
  private readonly factsRepo = new CampaignPersonFactsRepo();
  private readonly subscriptionsRepo = new CampaignSubscriptionsRepo();
  private readonly companionAccess = new CompanionAccessController();
  private readonly deliveries = new DeliveriesController();
  private readonly shifts = new CanvassShiftsRepo();

  constructor() {
    super(new TurfsRepo());
  }

  private turfsRepo(): TurfsRepo {
    return this.getRepo();
  }

  /**
   * A CRM-shaped caller for the Deliveries module, standing in for a companion device.
   *
   * The Companion has no signed-in user, so every write it makes is attributed to the staff
   * account that deployed the turf link (§22.7) — the same actor the knock rows carry. The
   * volunteer's own name travels separately in the activity metadata, so nothing here
   * invents a user who does not exist.
   */
  private companionAuth(tenant_id: string, actor: string): IAuthKeyPayload {
    return { session_id: '', tenant_id, user_id: actor };
  }

  // ------------------------------------------------------------- reads ------

  public async getTurfs(auth: IAuthKeyPayload): Promise<TurfListItem[]> {
    const [rows, progress, canvassers] = await Promise.all([
      this.turfsRepo().getTurfs(auth.tenant_id),
      this.knocks.getProgressByTenant(auth.tenant_id),
      this.assignments.canvassersByTurf({ tenant_id: auth.tenant_id }),
    ]);
    return rows.map((r) => {
      const p = progress.get(r.id);
      const attempted = p?.attempted ?? 0;
      const lastAt = p?.last_knock_at ?? null;
      const roster = canvassers.get(r.id) ?? [];
      return {
        id: r.id,
        campaign_id: r.campaign_id,
        name: r.name,
        status: this.displayStatus(r, attempted, lastAt, roster.length > 0),
        mode: r.mode,
        travel: r.travel,
        list_id: r.list_id,
        list_name: r.list_name,
        target_doors: r.target_doors,
        boundary_name: r.boundary_name,
        boundary_set_id: r.boundary_set_id,
        centroid_lat: r.centroid_lat,
        centroid_lng: r.centroid_lng,
        door_count: r.door_count,
        attempted,
        conversations: p?.conversations ?? 0,
        canvassers: roster,
        has_link: roster.length > 0,
        last_activity_at: lastAt ? lastAt.toISOString() : null,
      };
    });
  }

  /**
   * One turf, opened: its doors with what happened at each, and the people
   * walking it with the work credited to them. Everything here is derived at read
   * time from `turf_knocks` exactly like the list page (§22.6) — the detail view
   * adds no stored state of its own.
   */
  public async getTurfDetail(auth: IAuthKeyPayload, turfId: string): Promise<TurfDetail> {
    const tenant_id = auth.tenant_id;
    const row = await this.turfsRepo().getTurfRow({ tenant_id, id: turfId });
    if (!row) throw new NotFoundError('Turf not found');

    const [doorRows, activity, roster, work, campaign, boundaryContext] = await Promise.all([
      this.turfHouseholds.getDoors({ tenant_id, turf_id: turfId }),
      this.knocks.getDoorActivity({ tenant_id, turf_id: turfId }),
      this.assignments.canvassersByTurf({ tenant_id, turf_id: turfId }),
      this.knocks.getCanvasserWork({ tenant_id, turf_id: turfId }),
      this.companionCampaign(tenant_id, String(row.campaign_id ?? '')),
      resolveTurfBoundary(this.turfsRepo().db, { tenant_id, campaign_id: row.campaign_id }),
    ]);
    const residents = await this.peopleByHousehold(
      tenant_id,
      doorRows.map((d) => d.household_id),
    );

    const doors: TurfDoor[] = doorRows.map((d, i) => {
      const a = activity.get(d.household_id);
      return {
        household_id: d.household_id,
        walk_order: d.walk_order ?? i + 1,
        address: this.formatAddress(d),
        street: d.street1,
        street_num: d.street_num,
        apt: d.apt,
        lat: d.lat,
        lng: d.lng,
        status: a == null ? 'not_yet' : a.conversations > 0 ? 'conversation' : 'attempted',
        attempts: a?.attempts ?? 0,
        last_outcome: a?.last_outcome ?? null,
        last_response: a?.last_response ?? null,
        last_canvasser: a?.last_canvasser ?? null,
        last_knocked_at: a ? a.last_knocked_at.toISOString() : null,
        residents: residents.get(d.household_id) ?? [],
      };
    });

    let attempted = 0;
    let conversations = 0;
    let lastAt: Date | null = null;
    for (const a of activity.values()) {
      attempted += 1;
      conversations += a.conversations;
      if (!lastAt || a.last_knocked_at > lastAt) lastAt = a.last_knocked_at;
    }

    const canvassers = this.rosterWithWork(roster.get(turfId) ?? [], work);
    const boundary = convexHull(
      doors.filter((d) => d.lat != null && d.lng != null).map((d) => ({ lat: Number(d.lat), lng: Number(d.lng) })),
    );

    return {
      id: row.id,
      name: row.name,
      status: this.displayStatus(row, attempted, lastAt, (roster.get(turfId) ?? []).length > 0),
      mode: row.mode,
      travel: row.travel,
      list_id: row.list_id,
      list_name: row.list_name,
      campaign_name: campaign.name,
      campaign_id: row.campaign_id,
      boundary_name: row.boundary_name,
      boundary_set_id: row.boundary_set_id,
      boundary_label: boundaryContext.label,
      door_count: row.door_count,
      attempted,
      conversations,
      last_activity_at: lastAt ? lastAt.toISOString() : null,
      centroid_lat: row.centroid_lat,
      centroid_lng: row.centroid_lng,
      boundary: boundary.length >= MIN_HULL_POINTS ? boundary : [],
      canvassers,
      doors,
    };
  }

  /**
   * Pair the active roster with the work credited to each name, then append the
   * names that knocked here but are no longer on the roster. Losing your link
   * doesn't unmake the doors you walked, so those rows stay — marked inactive.
   */
  private rosterWithWork(roster: TurfCanvasser[], work: CanvasserWork[]): TurfRosterEntry[] {
    const key = (name: string): string => name.trim().toLowerCase();
    const byName = new Map(work.map((w) => [key(w.name), w]));

    const entries: TurfRosterEntry[] = roster.map((c) => {
      const w = byName.get(key(c.name));
      byName.delete(key(c.name));
      return {
        assignment_id: c.assignment_id,
        person_id: c.person_id,
        name: c.name,
        team_id: c.team_id,
        team_name: c.team_name,
        assigned_at: c.assigned_at,
        expires_at: c.expires_at,
        active: true,
        doors: w?.doors ?? 0,
        conversations: w?.conversations ?? 0,
        last_knock_at: w?.last_knock_at ? w.last_knock_at.toISOString() : null,
      };
    });

    for (const w of byName.values()) {
      entries.push({
        assignment_id: null,
        person_id: null,
        name: w.name,
        team_id: null,
        team_name: null,
        assigned_at: null,
        expires_at: null,
        active: false,
        doors: w.doors,
        conversations: w.conversations,
        last_knock_at: w.last_knock_at ? w.last_knock_at.toISOString() : null,
      });
    }
    return entries;
  }

  public async getFieldSummary(auth: IAuthKeyPayload): Promise<FieldSummary> {
    await this.shifts.closeStale(auth.tenant_id);
    const [turfs, openShifts] = await Promise.all([this.getTurfs(auth), this.shifts.openShifts(auth.tenant_id)]);
    let inFieldCount = 0;
    let waitingCount = 0;
    let doorsAttempted = 0;
    let doorsTotal = 0;
    for (const t of turfs) {
      doorsAttempted += t.attempted;
      doorsTotal += t.door_count;
      if (t.status === 'in_field') inFieldCount++;
      // "Waiting for a canvasser": cut but not being worked and never touched.
      if ((t.status === 'draft' || t.status === 'assigned') && t.attempted === 0) waitingCount++;
    }
    return {
      turfCount: turfs.length,
      inFieldCount,
      doorsAttempted,
      doorsTotal,
      waitingCount,
      outNowCount: openShifts.length,
    };
  }

  public async getInFieldToday(auth: IAuthKeyPayload): Promise<InFieldToday> {
    const timeZone = await loadTenantTimeZone(this.knocks.db, auth.tenant_id);
    const { from, to } = todayWindow(new Date(), timeZone);
    const summary = await this.knocks.getWindowSummary({ tenant_id: auth.tenant_id, from, to });
    return { doorsKnocked: summary.doors, conversations: summary.conversations, responseMix: summary.responseMix };
  }

  // ------------------------------------------------------------- live ------

  /**
   * Everything the Live tab renders, in one read. All geometry happens server-side —
   * paths are decimated, the knock tape is bucketed, nearest-crew distances are
   * computed — so the client draws exactly what it is sent and derives nothing.
   *
   * Deliberately read-only and inference-free (§ privacy rules): it reports last-seen
   * times and lets the organizer judge. No flags, no alerts, no off-turf detection.
   */
  public async getLive(auth: IAuthKeyPayload): Promise<CanvassLive> {
    const tenant_id = auth.tenant_id;
    await this.shifts.closeStale(tenant_id);
    const now = new Date();
    const timeZone = await loadTenantTimeZone(this.knocks.db, tenant_id);
    const midnight = localMidnightUtc(now, timeZone);

    const [open, wrapped, turfRows, progress, events, precisions, lastEnded] = await Promise.all([
      this.shifts.openShifts(tenant_id),
      this.shifts.wrappedSince({ tenant_id, since: midnight }),
      this.turfsRepo().getTurfs(tenant_id),
      this.knocks.getProgressByTenant(tenant_id),
      this.knocks.getEventsSince({ tenant_id, since: midnight }),
      this.locationPrecisionByCampaign(tenant_id),
      this.shifts.lastEndedAt(tenant_id),
    ]);

    const turfNames = new Map(turfRows.map((t) => [t.id, t.name]));
    const tapeStart = this.tapeWindowStart(now, timeZone, [...open, ...wrapped]);
    const grouped = groupKnockEvents(events);

    const canvassers: LiveCanvasser[] = [];
    for (const shift of open) {
      canvassers.push(await this.toLiveCanvasser(tenant_id, shift, grouped, precisions, turfNames, tapeStart, now));
    }
    const wrappedRows: LiveWrappedShift[] = wrapped.map((shift) =>
      this.toLiveWrapped(shift, grouped, turfNames, tapeStart, now),
    );

    // One dot per open shift for nearest-crew distances. The shift's own last-ping mirror
    // is used (never exposed raw), so this works under turf precision too — only a rounded
    // distance ever leaves the server.
    const crewPositions = open
      .filter((s) => s.last_lat != null && s.last_lng != null)
      .map((s) => ({ lat: Number(s.last_lat), lng: Number(s.last_lng), name: s.canvasser_name }));
    const walkingTurfs = new Set(open.map((s) => s.turf_id));
    const knockedToday = new Set(events.map((e) => e.turf_id));

    const turfs: LiveTurf[] = turfRows
      .filter((t) => t.status !== 'retired')
      .map((t) => {
        const attempted = progress.get(t.id)?.attempted ?? 0;
        const status: LiveTurfStatus =
          t.door_count > 0 && attempted >= t.door_count
            ? 'finished'
            : walkingTurfs.has(t.id)
              ? 'walking'
              : knockedToday.has(t.id)
                ? 'paused'
                : 'waiting';
        let nearest_crew: LiveTurf['nearest_crew'] = null;
        if (!walkingTurfs.has(t.id) && t.centroid_lat != null && t.centroid_lng != null && crewPositions.length > 0) {
          const found = nearestPoint({ lat: Number(t.centroid_lat), lng: Number(t.centroid_lng) }, crewPositions);
          const crew = found ? crewPositions[found.index] : undefined;
          if (found && crew) nearest_crew = { name: crew.name, distance_m: Math.round(found.meters) };
        }
        return {
          id: t.id,
          name: t.name,
          centroid_lat: t.centroid_lat,
          centroid_lng: t.centroid_lng,
          door_count: t.door_count,
          attempted,
          status,
          nearest_crew,
        };
      });

    return {
      as_of: now.toISOString(),
      tape_start: tapeStart.toISOString(),
      out_now: open.length,
      last_shift_ended_at: lastEnded ? lastEnded.toISOString() : null,
      canvassers,
      wrapped: wrappedRows,
      turfs,
    };
  }

  /** The person page's canvassing block: the open shift (if any) plus today's figures. */
  public async getPersonLive(auth: IAuthKeyPayload, personId: string): Promise<PersonCanvassLive> {
    const tenant_id = auth.tenant_id;
    await this.shifts.closeStale(tenant_id);
    const now = new Date();
    const timeZone = await loadTenantTimeZone(this.knocks.db, tenant_id);
    const midnight = localMidnightUtc(now, timeZone);

    const [open, wrapped, events, precisions] = await Promise.all([
      this.shifts.openShifts(tenant_id),
      this.shifts.wrappedSince({ tenant_id, since: midnight }),
      this.knocks.getEventsSince({ tenant_id, since: midnight }),
      this.locationPrecisionByCampaign(tenant_id),
    ]);

    const grouped = groupKnockEvents(events);
    const mine = [...open, ...wrapped].filter((s) => s.volunteer_person_id === personId);
    const households = new Set<string>();
    let conversations = 0;
    let supportIds = 0;
    let distance = 0;
    for (const shift of mine) {
      const work = shiftWorkOf(shift, grouped, now);
      for (const id of work.households) households.add(id);
      conversations += work.conversations;
      supportIds += work.support_ids;
      distance += shift.distance_walked_m;
    }

    const openShift = open.find((s) => s.volunteer_person_id === personId) ?? null;
    let openBlock: PersonCanvassLive['open'] = null;
    if (openShift) {
      const precision = precisionOf(precisions, openShift.campaign_id);
      const { position, path } = await this.shiftGeometry(tenant_id, openShift, precision);
      const turf = await this.turfsRepo().getTurfCore({ tenant_id, id: openShift.turf_id });
      openBlock = {
        shift_id: openShift.id,
        turf_id: openShift.turf_id,
        turf_name: turf?.name ?? 'Turf',
        started_at: openShift.started_at.toISOString(),
        last_ping_at: openShift.last_ping_at?.toISOString() ?? null,
        location_state: openShift.location_state,
        precision,
        position,
        path,
      };
    }

    return {
      open: openBlock,
      today: {
        doors: households.size,
        conversations,
        support_ids: supportIds,
        distance_m: Math.round(distance),
      },
    };
  }

  /** The turf page's "On this turf now" block. */
  public async getTurfLive(auth: IAuthKeyPayload, turfId: string): Promise<TurfLive> {
    const tenant_id = auth.tenant_id;
    await this.shifts.closeStale(tenant_id);
    const now = new Date();
    const timeZone = await loadTenantTimeZone(this.knocks.db, tenant_id);
    const midnight = localMidnightUtc(now, timeZone);

    const [open, wrapped, events, precisions, turf] = await Promise.all([
      this.shifts.openShifts(tenant_id),
      this.shifts.wrappedSince({ tenant_id, since: midnight }),
      this.knocks.getEventsSince({ tenant_id, since: midnight }),
      this.locationPrecisionByCampaign(tenant_id),
      this.turfsRepo().getTurfCore({ tenant_id, id: turfId }),
    ]);

    const turfNames = new Map<string, string>([[turfId, turf?.name ?? 'Turf']]);
    const grouped = groupKnockEvents(events);
    const openHere = open.filter((s) => s.turf_id === turfId);
    const wrappedHere = wrapped.filter((s) => s.turf_id === turfId);
    const tapeStart = this.tapeWindowStart(now, timeZone, [...openHere, ...wrappedHere]);

    const nowRows: LiveCanvasser[] = [];
    for (const shift of openHere) {
      nowRows.push(await this.toLiveCanvasser(tenant_id, shift, grouped, precisions, turfNames, tapeStart, now));
    }
    return {
      now: nowRows,
      earlier: wrappedHere.map((s) => this.toLiveWrapped(s, grouped, turfNames, tapeStart, now)),
    };
  }

  /** One open shift → its live row, geometry included (and omitted under turf precision). */
  private async toLiveCanvasser(
    tenant_id: string,
    shift: ShiftRow,
    grouped: Map<string, LiveKnockEvent[]>,
    precisions: Map<string, LocationPrecision>,
    turfNames: Map<string, string>,
    tapeStart: Date,
    now: Date,
  ): Promise<LiveCanvasser> {
    const work = shiftWorkOf(shift, grouped, now);
    const precision = precisionOf(precisions, shift.campaign_id);
    const { position, path } = await this.shiftGeometry(tenant_id, shift, precision);
    return {
      shift_id: shift.id,
      person_id: shift.volunteer_person_id,
      name: shift.canvasser_name,
      turf_id: shift.turf_id,
      turf_name: turfNames.get(shift.turf_id) ?? 'Turf',
      started_at: shift.started_at.toISOString(),
      last_ping_at: shift.last_ping_at?.toISOString() ?? null,
      location_state: shift.location_state,
      precision,
      position,
      path,
      doors: work.households.size,
      conversations: work.conversations,
      distance_m: Math.round(shift.distance_walked_m),
      tape: knockTape(work.times, tapeStart, now),
    };
  }

  private toLiveWrapped(
    shift: ShiftRow,
    grouped: Map<string, LiveKnockEvent[]>,
    turfNames: Map<string, string>,
    tapeStart: Date,
    now: Date,
  ): LiveWrappedShift {
    const work = shiftWorkOf(shift, grouped, now);
    return {
      shift_id: shift.id,
      person_id: shift.volunteer_person_id,
      name: shift.canvasser_name,
      turf_id: shift.turf_id,
      turf_name: turfNames.get(shift.turf_id) ?? 'Turf',
      started_at: shift.started_at.toISOString(),
      ended_at: (shift.ended_at ?? now).toISOString(),
      doors: work.households.size,
      conversations: work.conversations,
      distance_m: Math.round(shift.distance_walked_m),
      tape: knockTape(work.times, tapeStart, now),
    };
  }

  /**
   * Position + decimated path for an open shift — or nothing at all under turf precision.
   * The omission is the privacy mechanism: a client cannot draw a dot it was never sent.
   */
  private async shiftGeometry(
    tenant_id: string,
    shift: ShiftRow,
    precision: LocationPrecision,
  ): Promise<{ position: { lat: number; lng: number } | null; path: { lat: number; lng: number }[] | null }> {
    if (precision === 'turf' || shift.ended_at != null) return { position: null, path: null };
    const pings = await this.shifts.pingsForShift({ tenant_id, shift_id: shift.id });
    const last = pings[pings.length - 1];
    if (last == null) return { position: null, path: null };
    return {
      position: { lat: last.lat, lng: last.lng },
      path: decimatePath(pings.map((p) => ({ lat: p.lat, lng: p.lng }))),
    };
  }

  /**
   * Where the shared knock tape begins: 3 PM local by default (the canonical door-knocking
   * window), pulled earlier to the first shift of the day so a morning canvass still has a
   * track. Aligned to a slot boundary so every row's buckets line up.
   */
  private tapeWindowStart(now: Date, timeZone: string, shifts: ShiftRow[]): Date {
    const midnight = localMidnightUtc(now, timeZone);
    let start = localHourTodayUtc(now, timeZone, TAPE_START_HOUR);
    for (const s of shifts) {
      if (s.started_at < start) start = s.started_at;
    }
    if (start > now) start = now;
    if (start < midnight) start = midnight;
    const offset = Math.floor((start.getTime() - midnight.getTime()) / KNOCK_TAPE_SLOT_MS) * KNOCK_TAPE_SLOT_MS;
    return new Date(midnight.getTime() + offset);
  }

  /** Each campaign's live-location precision; anything unset or unrecognized reads 'street'. */
  private async locationPrecisionByCampaign(tenant_id: string): Promise<Map<string, LocationPrecision>> {
    const rows = await this.knocks.db
      .selectFrom('campaigns')
      .select(['id', 'canvass_location_precision'])
      .where('tenant_id', '=', tenant_id)
      .execute();
    const map = new Map<string, LocationPrecision>();
    for (const r of rows) {
      map.set(
        String(r.id),
        isLocationPrecision(r.canvass_location_precision) ? r.canvass_location_precision : 'street',
      );
    }
    return map;
  }

  public async getFieldReport(auth: IAuthKeyPayload, input: FieldReportRangeType): Promise<FieldReport> {
    const time_zone = await loadTenantTimeZone(this.knocks.db, auth.tenant_id);
    const { from, to } = fieldReportWindow(input, new Date(), time_zone);
    return this.knocks.getFieldReport({ tenant_id: auth.tenant_id, from, to, time_zone });
  }

  /**
   * §13.3 Coverage — how far each turf has been walked in the window, and where the doors are.
   *
   * Two drawings, and which one comes back depends only on how many located doors sit inside the
   * rectangle the caller is looking at:
   *
   * - At most {@link COVERAGE_MAX_DOORS} in that rectangle → every one of them, as its own point
   *   coloured by whether it was talked to, knocked with no answer, or not yet reached.
   * - More than that → no doors at all. The turf outlines, which are always returned, carry exact
   *   per-turf counts and are what the map shades instead.
   *
   * The reason for the second case is size, and it is ordinary rather than exceptional. A campaign
   * that has cut its whole riding into turfs has as many doors as it has households: 35,000 or more
   * for an Ontario provincial seat. Sending a capped sample of those would be worse than sending
   * none, because a sample that happened to favour one turf would read as "we walked the north"
   * when nobody had. The per-turf counts are exact totals over every door, so the shaded map is
   * true at any zoom, and zooming in shrinks the rectangle until real doors return.
   *
   * Both counts are returned so a caption can never report one as the other. Turf outlines and the
   * area roll-up are unaffected by the rectangle — they always describe the whole workspace, which
   * is why a request that carries a rectangle leaves them out entirely rather than recomputing
   * them: see {@link CoverageDoorsOnly}. A request with no rectangle is the one that carries them,
   * and it is the one the page makes when it opens the report or changes the date range.
   *
   * Doors are returned even when nothing has been knocked (a freshly-cut universe reads as an
   * all-grey map), so the caller shows this independently of whether any knocks exist.
   *
   * The word for one area travels with the response because it depends on the campaign's declared
   * jurisdiction and region: the same table is headed "By polling division" for a Canadian federal
   * campaign, "By precinct" in most of the United States, "By election district" in New York, and
   * "By ward" for a Toronto council race.
   */
  public async getCoverage(auth: IAuthKeyPayload, input: CoverageRequestType): Promise<Coverage> {
    const timeZone = await loadTenantTimeZone(this.knocks.db, auth.tenant_id);
    const { from, to } = fieldReportWindow(input, new Date(), timeZone);
    // A rectangle whose east edge is west of its west edge straddles the 180th meridian. Nothing
    // this product covers does, so it is treated as no rectangle rather than as an empty map.
    const view =
      input.viewport && input.viewport.east >= input.viewport.west && input.viewport.north >= input.viewport.south
        ? input.viewport
        : null;

    if (view !== null) return this.coverageDoorsInView(auth, from, to, view);

    // The counts come back already aggregated — one row per turf — instead of one row per door.
    // The old shape read EVERY located door with its knock counts and summed them here, which
    // shipped a whole riding's doors (35k+ rows) to produce a dozen turf totals on every open of
    // the report. Per-door rows are now read only when the workspace is small enough that the
    // doors themselves will be drawn (the cap check below).
    const [stats, boundary] = await Promise.all([
      this.turfHouseholds.getCoverageTurfStats({ tenant_id: auth.tenant_id, from, to }),
      // For an admin this report spans every campaign in the workspace, so there is no one campaign
      // to read the word from. The caller's pinned campaign is used when they have one, and the workspace's
      // permanent office context otherwise — the same default every campaign-scoped write takes.
      resolveTurfBoundary(this.turfsRepo().db, {
        tenant_id: auth.tenant_id,
        campaign_id: auth.campaign_id ?? null,
      }),
    ]);

    const doorsTotal = stats.reduce((n, s) => n + s.doors, 0);

    // By-area roll-up, folded from the per-turf rows: a door's area IS its turf's area (a turf
    // never spans two areas — see getCoverageRows' doc), so summing turf counts by area name
    // yields the same numbers the per-door pass produced. Keyed on the raw name with null as its
    // own key, not on the display label, so a real area that happens to be named exactly like the
    // bucket label can never be merged into the bucket.
    const areas = new Map<string | null, CoverageArea>();
    for (const s of stats) {
      let area = areas.get(s.boundary_name);
      if (!area) {
        area = {
          boundary_name: s.boundary_name ?? UNBOUNDED_AREA_LABEL,
          doors: 0,
          conversation: 0,
          attempted: 0,
          not_yet: 0,
        };
        areas.set(s.boundary_name, area);
      }
      area.doors += s.doors;
      area.conversation += s.conversation;
      area.attempted += s.attempted;
      area.not_yet += s.not_yet;
    }
    const byBoundary = [...areas.values()].sort((a, b) => b.doors - a.doors);

    // The per-door work, sized to what will actually be drawn. At or under the cap, one per-door
    // read serves both the coloured dots and the hull points. Past it the doors are dropped
    // rather than truncated (a sample of a riding's doors would misreport which parts have been
    // walked), so only the bare coordinates are read — no knock join, no per-door counting.
    const doors: CoverageDoor[] = [];
    const turfPoints = new Map<string, LatLng[]>();
    const pushPoint = (turfId: string, point: LatLng): void => {
      const pts = turfPoints.get(turfId);
      if (pts) pts.push(point);
      else turfPoints.set(turfId, [point]);
    };
    if (doorsTotal <= COVERAGE_MAX_DOORS) {
      const rows = await this.turfHouseholds.getCoverageRows({ tenant_id: auth.tenant_id, from, to });
      for (const r of rows) {
        const point: LatLng = { lat: r.lat, lng: r.lng };
        doors.push({ ...point, status: this.coverageStatus(r) });
        pushPoint(r.turf_id, point);
      }
    } else {
      const pts = await this.turfHouseholds.getCoverageHullPoints({ tenant_id: auth.tenant_id });
      for (const p of pts) pushPoint(p.turf_id, { lat: p.lat, lng: p.lng });
    }

    const turfs: CoverageTurf[] = [];
    for (const s of stats) {
      const path = convexHull(turfPoints.get(s.turf_id) ?? []);
      if (path.length < MIN_HULL_POINTS) continue;
      turfs.push({
        id: s.turf_id,
        name: s.turf_name,
        boundary_name: s.boundary_name,
        path,
        doors: s.doors,
        conversation: s.conversation,
        attempted: s.attempted,
        not_yet: s.not_yet,
      });
    }

    return {
      doors_only: false,
      doors,
      doors_in_view: doorsTotal,
      doors_total: doorsTotal,
      turfs,
      byBoundary,
      boundary_label: boundary.label,
      boundary_label_plural: boundary.label_plural,
    };
  }

  /**
   * The doors inside one rectangle, for a map that has just been panned or zoomed.
   *
   * Everything else the coverage screen shows describes the whole workspace and cannot have changed
   * because the map moved, so none of it is recomputed or re-sent here — see
   * {@link CoverageDoorsOnly}. That skips one convex hull per turf, the whole by-area roll-up and
   * the boundary-word query on every pan.
   *
   * The rectangle goes into the query rather than being applied to its results, so panning reads
   * the doors on screen instead of every door the workspace holds.
   */
  private async coverageDoorsInView(
    auth: IAuthKeyPayload,
    from: Date,
    to: Date,
    view: MapViewportType,
  ): Promise<CoverageDoorsOnly> {
    // Count before fetching: a zoomed-out rectangle over a fully-cut riding holds every door in
    // the workspace, and past the cap they are dropped anyway — so the answer used to be computed
    // by reading tens of thousands of per-door knock rows and discarding them. One COUNT (no
    // knock join) settles "too many to draw" first; the per-door read runs only when its rows
    // will actually be sent.
    const located = await this.turfHouseholds.countLocatedDoors({ tenant_id: auth.tenant_id, view });
    if (located > COVERAGE_MAX_DOORS) return { doors_only: true, doors: [], doors_in_view: located };
    const rows = await this.turfHouseholds.getCoverageRows({ tenant_id: auth.tenant_id, from, to, view });
    const inView: CoverageDoor[] = rows.map((r) => ({ lat: r.lat, lng: r.lng, status: this.coverageStatus(r) }));
    return {
      doors_only: true,
      doors: inView,
      doors_in_view: inView.length,
    };
  }

  private coverageStatus(r: CoverageDoorRow): CoverageStatus {
    if (r.conversations > 0) return 'conversation';
    if (r.attempts > 0) return 'attempted';
    return 'not_yet';
  }

  /** "Report exported — doors, conversations and responses by team and by day (CSV)." */
  public async exportFieldReportCsv(
    auth: IAuthKeyPayload,
    input: FieldReportRangeType,
  ): Promise<{ filename: string; content: string }> {
    const report = await this.getFieldReport(auth, input);
    const lines: string[] = [];
    lines.push('Section,Key,Doors,Conversations,Support IDs');
    lines.push(['Totals', 'all', report.doors, report.conversations, report.supportIds].map(escapeCsvCell).join(','));
    for (const t of report.byTeam) {
      lines.push(['By team', t.team_name, t.doors, t.conversations, t.supportIds].map(escapeCsvCell).join(','));
    }
    // Only worth a section when more than one kind of outing happened — a single-mode
    // export would just repeat the Totals row under another name.
    if (report.byMode.length > 1) {
      for (const m of report.byMode) {
        lines.push(
          ['By mode', TURF_MODE_LABELS[m.mode], m.doors, m.conversations, m.supporter].map(escapeCsvCell).join(','),
        );
        if (m.mode === 'gotv') {
          lines.push(['By mode', 'GOTV — already voted', m.already_voted, '', ''].map(escapeCsvCell).join(','));
        }
      }
    }
    for (const d of report.perDay) {
      lines.push(['By day', d.day, d.conversations + d.no_answer, d.conversations, ''].map(escapeCsvCell).join(','));
    }
    return { filename: `canvass-field-report-${input.range}.csv`, content: lines.join('\n') };
  }

  // ---------------------------------------------------------- cut turfs -----

  /**
   * The smart list behind a named universe preset ("All supporters", "Never
   * canvassed", "Not canvassed in X days") — created on first use, reused by
   * exact name after that, so cutting from a preset twice never mints
   * "All supporters (2)". The created list is an ordinary dynamic people list:
   * it shows on the Lists page, opens in the rule builder, and stays editable.
   *
   * Reuse is by name alone, deliberately: if the workspace already has a list
   * called "All supporters" — even a hand-made one with different rules — that
   * list IS what those words mean here, and silently shadowing it with a
   * second list of the same name would be worse. The response says which
   * happened so the wizard can tell the user.
   */
  public async ensureUniverseList(
    auth: IAuthKeyPayload,
    input: EnsureUniverseListType,
  ): Promise<{ list_id: string; name: string; reused: boolean }> {
    const days = input.days ?? DEFAULT_NOT_RECENT_DAYS;
    const name = universeListName(input.preset, days);

    // Someone limited to one campaign reuses that campaign's list only (§15): a list of the same
    // name in another campaign is not theirs to cut from.
    const pin = pinnedCampaignId();
    const findByName = async (): Promise<string | null> => {
      const row = await this.getRepo()
        .db.selectFrom('lists')
        .select('id')
        .where('tenant_id', '=', auth.tenant_id)
        .where('name', '=', name)
        .$if(pin !== null, (qb) => qb.where('campaign_id', '=', pin))
        .executeTakeFirst();
      return row ? String(row.id) : null;
    };

    const existing = await findByName();
    if (existing) return { list_id: existing, name, reused: true };

    try {
      const created = await this.lists.addList(
        {
          name,
          description: universeListDescription(input.preset, days),
          object: 'people',
          is_dynamic: true,
          definition: { advancedFilterModel: universeListRules(input.preset, days), tags: [] },
        },
        auth,
      );
      return { list_id: String(created.id), name, reused: false };
    } catch (err) {
      // Two staff opening the wizard at once: the loser of the unique-name race
      // reuses the winner's list, same as the friendly path above.
      if (err instanceof TRPCError && err.code === 'CONFLICT') {
        const raced = await findByName();
        if (raced) return { list_id: raced, name, reused: true };
      }
      throw err;
    }
  }

  public async previewCut(auth: IAuthKeyPayload, input: CutTurfsType): Promise<CutPreviewResult> {
    // The preview must be cut against the same map the real cut will use, or it can promise a
    // turf count the cut then contradicts.
    const boundary = await this.turfBoundaryForCut(auth);
    const doors =
      (input.mode ?? 'canvass') === 'delivery'
        ? await this.resolveDeliveryPoolDoors(auth, input.delivery_purpose ?? 'both', boundary.set_id)
        : await this.resolveUniverseDoors(auth, input.list_id ?? null, boundary.set_id);
    const covered = await this.coveredDoors(auth, input.mode ?? 'canvass', doors);
    const free = doors.filter((d) => !covered.has(d.household_id));
    return {
      ...previewCutPlan(free, input.doors_per_turf),
      bounded: boundary.set_id != null,
      already_in_turf: covered.size,
    };
  }

  /** For the preview: the doors a turf already covers, or none when there is no campaign to cut for. */
  private async coveredDoors(auth: IAuthKeyPayload, mode: TurfMode, doors: readonly DoorPoint[]): Promise<Set<string>> {
    let campaign_id: string;
    try {
      campaign_id = await this.campaignsRepo.resolveForWrite({ tenant_id: auth.tenant_id });
    } catch (err) {
      if (err instanceof NotFoundError) return new Set();
      throw err;
    }
    return this.turfHouseholds.getCoveredHouseholdIds({
      tenant_id: auth.tenant_id,
      campaign_id,
      mode,
      household_ids: doors.map((d) => d.household_id),
    });
  }

  /**
   * The delivery universe: households with an approved, matching-purpose request nothing
   * is carrying (turf pointer NULL, no pending route stop), in the campaign this cut is
   * for. A list never applies — the request pool IS the universe of mode 'delivery'.
   */
  private async resolveDeliveryPoolDoors(
    auth: IAuthKeyPayload,
    purpose: TurfDeliveryPurpose,
    boundarySetId: string | null,
  ): Promise<DoorPoint[]> {
    const campaignId = await this.campaignsRepo.resolveForWrite({ tenant_id: auth.tenant_id });
    const householdIds = await this.deliveries.getPoolHouseholdIds({
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
      purpose,
    });
    return this.turfsRepo().getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: householdIds,
      boundary_set_id: boundarySetId,
    });
  }

  /**
   * Cut the chosen universe into turfs, leaving out every door that a turf of the same campaign and
   * mode already covers. So cutting the same list twice makes turfs only for the doors that were not
   * covered the first time, and two people cutting at once share the doors instead of doubling them.
   */
  public async cutTurfs(
    auth: IAuthKeyPayload,
    input: CutTurfsType,
  ): Promise<{ created: number; unplaced: number; already_in_turf: number }> {
    // Turfs are cut FOR a campaign (§15): the caller's own when they are limited to one, else the
    // office context.
    const campaignId = await this.campaignsRepo.resolveForWrite({ tenant_id: auth.tenant_id });
    const boundary = await resolveTurfBoundary(this.turfsRepo().db, {
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
    });

    const mode = input.mode ?? 'canvass';
    const deliveryPurpose = input.delivery_purpose ?? 'both';
    const doors =
      mode === 'delivery'
        ? await this.resolveDeliveryPoolDoors(auth, deliveryPurpose, boundary.set_id)
        : await this.resolveUniverseDoors(auth, input.list_id ?? null, boundary.set_id);
    if (!doors.some((d) => d.lat != null && d.lng != null)) {
      throw new BadRequestError(this.nothingToCutMessage(mode, input.list_id != null));
    }

    const repo = this.turfsRepo();
    const travel = input.travel ?? 'walk';
    // Drive turfs store a driving sequence, so the ordering below needs each door's
    // position. Walk turfs keep the engine's street sweep untouched.
    const geoById = new Map(doors.map((d) => [d.household_id, { lat: d.lat, lng: d.lng }]));

    return repo.transaction().execute(async (trx) => {
      await this.turfHouseholds.lockDoorAssignment(trx, auth.tenant_id);
      // Read under the lock, so doors (and requests) another cut has just taken are seen as taken.
      const waiting =
        mode === 'delivery'
          ? new Set(
              await this.deliveries.getPoolHouseholdIds(
                { tenant_id: auth.tenant_id, campaign_id: campaignId, purpose: deliveryPurpose },
                trx,
              ),
            )
          : null;
      const universe = waiting ? doors.filter((d) => waiting.has(d.household_id)) : doors;
      const covered = await this.turfHouseholds.getCoveredHouseholdIds(
        {
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          mode,
          household_ids: universe.map((d) => d.household_id),
        },
        trx,
      );
      const plan = clusterTurfs(
        universe.filter((d) => !covered.has(d.household_id)),
        input.doors_per_turf,
      );
      if (plan.turfs.length === 0) {
        throw new BadRequestError(
          covered.size > 0
            ? this.allCoveredMessage(mode, covered.size, input.list_id != null)
            : this.nothingToCutMessage(mode, input.list_id != null),
        );
      }

      // Continue turf numbering from the workspace-wide count, so two campaigns' new turfs do not
      // share a name even when the caller can see only one campaign's. Counted under the lock, so
      // two cuts at once do not hand out the same numbers either.
      let n = await repo.count(auth.tenant_id, trx);
      for (const cluster of plan.turfs) {
        n += 1;
        const row = {
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          name: `Turf ${n}`,
          status: 'draft',
          mode,
          travel,
          delivery_purpose: mode === 'delivery' ? deliveryPurpose : null,
          // The pool is the universe of a delivery cut; a list never applies there.
          list_id: mode === 'delivery' ? null : (input.list_id ?? null),
          target_doors: input.doors_per_turf,
          centroid_lat: cluster.centroid_lat,
          centroid_lng: cluster.centroid_lng,
          // The map is recorded even when the doors matched no area of it. Three stored states:
          //   set + name   the turf sits inside that named area of that map.
          //   set, no name the turf was cut against that map but its doors fell outside every
          //                area of it. Distinct from having no map, and the refresh matcher
          //                depends on the distinction: doors are re-resolved against THIS map,
          //                so only doors still outside every area of it may join.
          //   neither      no map applied at all; refresh takes unassigned doors near the turf's
          //                own doors (see selectDoorsForRefresh).
          // (A name with no set also exists in old data: the map was deleted, or the turf
          // predates maps. refreshFromList handles that state explicitly.)
          boundary_set_id: boundary.set_id,
          boundary_name: cluster.boundaryName,
          notes: null,
          createdby_id: auth.user_id,
          updatedby_id: auth.user_id,
        } as OperationDataType<'turfs', 'insert'>;
        const created = await repo.add({ row }, trx);
        const turfId = created?.id != null ? String(created.id) : '';
        if (!turfId) throw new NotFoundError('Failed to create turf');
        // addDoors stores walk_order from the order it is handed: the walker's street
        // sweep as the engine produced it, or a driving sequence for a drive turf.
        let householdIds = travel === 'drive' ? this.orderClusterForDrive(cluster, geoById) : cluster.households;
        if (mode === 'delivery') {
          // Claim the pool requests behind these doors. The `WHERE turf_id IS NULL`
          // guard inside the claim is the double-booking protection — a door whose
          // requests a concurrent cut already took comes back unclaimed and is
          // dropped here rather than sent out twice.
          const claimed = await this.deliveries.claimRequestsForTurf(trx, {
            tenant_id: auth.tenant_id,
            campaign_id: campaignId,
            turf_id: turfId,
            household_ids: cluster.households,
            purpose: deliveryPurpose,
            user_id: auth.user_id,
          });
          householdIds = householdIds.filter((h) => claimed.has(h));
        }
        await this.turfHouseholds.addDoors(
          { tenant_id: auth.tenant_id, turf_id: turfId, household_ids: householdIds, user_id: auth.user_id },
          trx,
        );
      }
      return { created: plan.turfs.length, unplaced: plan.unplaced.length, already_in_turf: covered.size };
    });
  }

  private nothingToCutMessage(mode: TurfMode, fromList: boolean): string {
    if (mode === 'delivery') {
      return 'No approved requests with a located address are waiting. Approve some on the requests list first.';
    }
    return fromList
      ? 'No geocoded doors in that list yet. Turfs are cut from located households.'
      : 'No geocoded households in the workspace yet. Turfs are cut from located households.';
  }

  private allCoveredMessage(mode: TurfMode, count: number, fromList: boolean): string {
    const doors = count === 1 ? 'The only located door' : `All ${count.toLocaleString('en-CA')} located doors`;
    const where = mode === 'delivery' ? 'with a waiting request' : fromList ? 'in that list' : 'in the workspace';
    const verb = count === 1 ? 'is' : 'are';
    return `${doors} ${where} ${verb} already in a turf for this campaign and outing type, so there is nothing new to cut. Retire a turf to cut its doors again.`;
  }

  /**
   * A drive turf's visit order: nearest-neighbour chain from the cluster's centroid,
   * 2-opt-refined (`orderStops`). The walker's boustrophedon sweep orders doors up one
   * side of a street and back down the other — exactly wrong for a car. Doors with no
   * position keep their engine order at the end; a cluster with no centroid (nothing
   * located) is left as the engine ordered it.
   */
  private orderClusterForDrive(
    cluster: { centroid_lat: number | null; centroid_lng: number | null; households: string[] },
    geoById: Map<string, { lat: number | null; lng: number | null }>,
  ): string[] {
    if (cluster.centroid_lat == null || cluster.centroid_lng == null) return cluster.households;
    const start = { lat: cluster.centroid_lat, lng: cluster.centroid_lng };
    const located: OrderableStop[] = [];
    const unlocated: string[] = [];
    for (const id of cluster.households) {
      const geo = geoById.get(id);
      if (geo?.lat != null && geo.lng != null) located.push({ id, lat: geo.lat, lng: geo.lng });
      else unlocated.push(id);
    }
    return [...orderStops(start, located), ...unlocated];
  }

  /**
   * Re-sync a turf's doors with its smart list WITHOUT losing knock history.
   *
   * `boundary_map_missing` is true for a turf that names an area but no longer names the map it
   * came from — the map was deleted (the FK is ON DELETE SET NULL) or the turf predates boundary
   * maps. The area name can then be resolved against nothing, so adding doors would either invent
   * a placement or quietly re-scope the turf. Refresh stays useful one way: doors that left the
   * list still come off, no doors are added, and the flag lets the client say exactly that
   * instead of claiming the turf already matches the list.
   *
   * A refresh keeps an outing current; it does not cut the universe again. How many doors it may add,
   * and how far away for a turf with no area of its own, is limited by `selectDoorsForRefresh`, and
   * `left_out` says how many matching doors the limits kept out.
   */
  public async refreshFromList(auth: IAuthKeyPayload, turfId: string): Promise<TurfRefreshResult> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('Turf not found');
    // A delivery turf's universe is the request pool, never a list. Without this branch a
    // null list_id would read as the "Everyone" universe below and pour every located
    // household in the workspace onto a delivery outing.
    if (turf.mode === 'delivery') return this.refreshFromPool(auth, turf);
    // A null list is the "Everyone" universe — refresh re-resolves it the same
    // way the cut did (every located household), so newly geocoded doors join.
    const members = new Set(await this.resolveUniverseHouseholdIds(auth, turf.list_id));
    const current = await this.turfHouseholds.getHouseholdIds({ tenant_id: auth.tenant_id, turf_id: turfId });
    const currentSet = new Set(current);

    // Drop doors no longer in the list; their knock rows persist (history kept).
    const removed = current.filter((h) => !members.has(h));
    // Add new list members that fall in this turf's own area and aren't in ANY turf yet.
    const boundaryMapMissing = turf.boundary_name != null && turf.boundary_set_id == null;
    const inArea = boundaryMapMissing
      ? []
      : (await this.locatedDoorsInTurfArea(auth, turf, members)).filter((d) => !currentSet.has(d.household_id));

    const { added, left_out } = await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        await this.turfHouseholds.lockDoorAssignment(trx, auth.tenant_id);
        await this.turfHouseholds.removeDoors(
          { tenant_id: auth.tenant_id, turf_id: turfId, household_ids: removed },
          trx,
        );
        const selection = await this.doorsToAdd(trx, auth, turf, inArea);
        await this.turfHouseholds.addDoors(
          {
            tenant_id: auth.tenant_id,
            turf_id: turfId,
            household_ids: selection.household_ids,
            user_id: auth.user_id,
          },
          trx,
        );
        return { added: selection.household_ids.length, left_out: selection.leftOut };
      });

    return { added, removed: removed.length, boundary_map_missing: boundaryMapMissing, left_out };
  }

  /**
   * Which of the matching doors a refresh adds: the ones no turf holds, within the turf's limits.
   * Runs inside the refresh's transaction, after the lock and after the departing doors are gone.
   */
  private async doorsToAdd(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    turf: TurfCore,
    candidates: readonly DoorPoint[],
  ): Promise<RefreshSelection> {
    if (candidates.length === 0) return { household_ids: [], leftOut: 0 };
    const assigned = await this.turfHouseholds.getAssignedHouseholdIds(
      { tenant_id: auth.tenant_id, household_ids: candidates.map((d) => d.household_id) },
      trx,
    );
    const staying = await this.turfHouseholds.getDoors({ tenant_id: auth.tenant_id, turf_id: turf.id }, trx);
    return selectDoorsForRefresh({
      candidates: candidates.filter((d) => !assigned.has(d.household_id)),
      turfDoors: staying.flatMap((d) => (d.lat != null && d.lng != null ? [{ lat: d.lat, lng: d.lng }] : [])),
      remainingCount: staying.length,
      storedCentre:
        turf.centroid_lat != null && turf.centroid_lng != null
          ? { lat: turf.centroid_lat, lng: turf.centroid_lng }
          : null,
      targetDoors: turf.target_doors,
      travel: turf.travel,
      hasArea: turf.boundary_name != null,
    });
  }

  /**
   * Re-sync a delivery turf with the request pool — the delivery sibling of `refreshFromList`,
   * reached through the same endpoint (the mode dispatch above).
   *
   * Adds: pool requests (approved, matching purpose, carried by nothing) whose located door
   * falls in this turf's own area and sits in no turf yet — claimed inside the transaction with
   * the same `WHERE turf_id IS NULL` guard the cut uses, so a concurrent cut and a refresh
   * cannot both take one house. Removes: doors this turf no longer carries any request for
   * (the office declined the request mid-outing and the pointer was cleared). Doors whose
   * request was DELIVERED stay — the pointer is kept on terminal rows, and the companion
   * shows the door as served rather than resurrecting it as work.
   */
  private async refreshFromPool(auth: IAuthKeyPayload, turf: TurfCore): Promise<TurfRefreshResult> {
    if (turf.campaign_id == null) {
      throw new BadRequestError('This delivery turf has no campaign, so there is no request pool to read.');
    }
    const campaignId = turf.campaign_id;
    const purpose = turf.delivery_purpose ?? 'both';

    const pool = new Set(
      await this.deliveries.getPoolHouseholdIds({ tenant_id: auth.tenant_id, campaign_id: campaignId, purpose }),
    );
    const current = await this.turfHouseholds.getHouseholdIds({ tenant_id: auth.tenant_id, turf_id: turf.id });
    const currentSet = new Set(current);
    // Households this turf still carries a request for, in any status (delivered included).
    const carried = await this.deliveries.turfDeliveryStates(auth.tenant_id, turf.id);
    const removed = current.filter((h) => !carried.has(h));
    const removedSet = new Set(removed);

    // Same map rule as the list refresh: a turf whose named area's map is gone can lose
    // doors but cannot take new ones — there is no way to tell which addresses belong here.
    const boundaryMapMissing = turf.boundary_name != null && turf.boundary_set_id == null;
    const candidates = boundaryMapMissing
      ? []
      : (await this.locatedDoorsInTurfArea(auth, turf, pool)).filter((d) => !currentSet.has(d.household_id));

    // Positions for the drive ordering below, fetched before the transaction (coordinates
    // don't move): the appended doors' own geo, and the chain start — the last surviving
    // located door in the stored driving sequence, so the new stops continue the route
    // instead of restarting it from the centroid.
    const geoById = new Map(candidates.map((d) => [d.household_id, { lat: d.lat, lng: d.lng }]));
    let chainStart: { lat: number; lng: number } | null = null;
    if (turf.travel === 'drive' && candidates.length > 0) {
      const doors = await this.turfHouseholds.getDoors({ tenant_id: auth.tenant_id, turf_id: turf.id });
      for (const d of [...doors].reverse()) {
        if (!removedSet.has(d.household_id) && d.lat != null && d.lng != null) {
          chainStart = { lat: d.lat, lng: d.lng };
          break;
        }
      }
    }

    let added: string[] = [];
    let leftOut = 0;
    await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        await this.turfHouseholds.lockDoorAssignment(trx, auth.tenant_id);
        await this.turfHouseholds.removeDoors(
          { tenant_id: auth.tenant_id, turf_id: turf.id, household_ids: removed },
          trx,
        );
        const selection = await this.doorsToAdd(trx, auth, turf, candidates);
        leftOut = selection.leftOut;
        const joinable = selection.household_ids;
        if (joinable.length === 0) return;
        const claimed = await this.deliveries.claimRequestsForTurf(trx, {
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          turf_id: turf.id,
          household_ids: joinable,
          purpose,
          user_id: auth.user_id,
        });
        added = joinable.filter((h) => claimed.has(h));
        const ordered = turf.travel === 'drive' ? this.orderAppendedForDrive(added, geoById, chainStart) : added;
        await this.turfHouseholds.addDoors(
          { tenant_id: auth.tenant_id, turf_id: turf.id, household_ids: ordered, user_id: auth.user_id },
          trx,
        );
      });

    return {
      added: added.length,
      removed: removed.length,
      boundary_map_missing: boundaryMapMissing,
      left_out: leftOut,
    };
  }

  /**
   * Order doors appended to a drive turf: a nearest-neighbour chain (2-opt-refined) from the
   * route's current last located stop, so `addDoors`' appended walk_order numbers continue the
   * drive. No start (first doors on the turf, or nothing located): from the appended doors'
   * own mean position. Unlocated doors keep their incoming order at the end.
   */
  private orderAppendedForDrive(
    added: string[],
    geoById: Map<string, { lat: number | null; lng: number | null }>,
    chainStart: { lat: number; lng: number } | null,
  ): string[] {
    if (added.length < 2) return added;
    const located: OrderableStop[] = [];
    const unlocated: string[] = [];
    for (const id of added) {
      const geo = geoById.get(id);
      if (geo?.lat != null && geo.lng != null) located.push({ id, lat: geo.lat, lng: geo.lng });
      else unlocated.push(id);
    }
    if (located.length < 2) return added;
    const start = chainStart ?? {
      lat: located.reduce((s, d) => s + d.lat, 0) / located.length,
      lng: located.reduce((s, d) => s + d.lng, 0) / located.length,
    };
    return [...orderStops(start, located), ...unlocated];
  }

  // -------------------------------------------------------- assignment ------

  public async assignTurf(
    auth: IAuthKeyPayload,
    input: AssignTurfType,
  ): Promise<{ token: string; sent: VolunteerLinkSendResult }> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: input.turf_id });
    if (!turf) throw new NotFoundError('Turf not found');
    const teamId = input.team_id != null ? String(input.team_id) : null;
    const volunteerPersonId = String(input.volunteer_person_id);

    // The link is personal: the companion access layer verifies the holder
    // against this person's contacts, so they must exist (and ideally have an
    // email or mobile on file — the gate explains it if they don't).
    const person = await this.knocks.db
      .selectFrom('persons')
      .select(['first_name', 'email', 'mobile'])
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', volunteerPersonId)
      .executeTakeFirst();
    if (!person) throw new BadRequestError('Pick the volunteer this link belongs to.');

    const token = generateTurfToken();
    const expiresAt = await this.assignmentExpiry(auth.tenant_id, String(turf.campaign_id ?? ''));
    const orgName = await publicOrgName(auth.tenant_id);
    let sent: VolunteerLinkSendResult = { email: false, sms: false };

    // Capped like the deliveries re-send (H3): repeated assign/unassign of the same turf
    // would otherwise be an unlimited SMS bomber aimed at the person's number. Counted before the
    // transaction because the limiter uses its own connection (N-1).
    await assertVolunteerLinkResendAllowed(auth.tenant_id, input.turf_id, person.mobile);

    await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        // Retire only THIS volunteer's previous link on this turf, not everyone's:
        // several volunteers can walk one turf together, so assigning a second
        // person must add them to the roster rather than evict the first.
        // Re-assigning the same person still rotates their token, because the raw
        // value is hashed and cannot be re-displayed.
        await this.assignments.revokeForVolunteer(
          {
            tenant_id: auth.tenant_id,
            turf_id: input.turf_id,
            volunteer_person_id: volunteerPersonId,
            user_id: auth.user_id,
          },
          trx,
        );
        await this.assignments.create(
          {
            tenant_id: auth.tenant_id,
            turf_id: input.turf_id,
            team_id: teamId,
            token,
            user_id: auth.user_id,
            volunteer_person_id: volunteerPersonId,
            expires_at: expiresAt,
          },
          trx,
        );
        await this.turfsRepo().update(
          {
            tenant_id: auth.tenant_id,
            id: input.turf_id,
            row: { status: 'active', updatedby_id: auth.user_id, updated_at: new Date() },
          },
          trx,
        );
        // Assignment sends the personal link — same transaction, so a rollback sends nothing.
        sent = await notifyVolunteerOfLink(
          {
            tenant_id: auth.tenant_id,
            person,
            orgName,
            kindLabel: 'canvassing turf',
            itemName: turf.name,
            url: `${env.companionUrl}/t/${encodeURIComponent(token)}`,
          },
          trx,
        );
      });

    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'assign',
      entity: 'turf',
      entity_id: input.turf_id,
      metadata: {
        volunteer_person_id: volunteerPersonId,
        link_sent: sent,
        ...(teamId ? { team_id: teamId } : { link: 'tokenised' }),
      },
    });

    return { token, sent };
  }

  /** The active roster for one turf — who is walking it right now. */
  public async getTurfCanvassers(auth: IAuthKeyPayload, turfId: string): Promise<TurfCanvasser[]> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('Turf not found');
    const byTurf = await this.assignments.canvassersByTurf({ tenant_id: auth.tenant_id, turf_id: turfId });
    return byTurf.get(turfId) ?? [];
  }

  /**
   * Take one volunteer off a turf, leaving the rest of the roster walking it.
   *
   * Their link stops resolving immediately. Knocks they already synced stay — the
   * work happened, and `turf_knocks.canvasser_name` keeps crediting them.
   */
  public async removeVolunteerFromTurf(
    auth: IAuthKeyPayload,
    input: { turf_id: string; volunteer_person_id: string },
  ): Promise<void> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: input.turf_id });
    if (!turf) throw new NotFoundError('Turf not found');

    const roster = await this.assignments.canvassersByTurf({
      tenant_id: auth.tenant_id,
      turf_id: input.turf_id,
    });
    const onTurf = (roster.get(input.turf_id) ?? []).some((c) => c.person_id === input.volunteer_person_id);
    if (!onTurf) throw new NotFoundError('That volunteer is not on this turf.');

    await this.assignments.revokeForVolunteer({
      tenant_id: auth.tenant_id,
      turf_id: input.turf_id,
      volunteer_person_id: input.volunteer_person_id,
      user_id: auth.user_id,
    });

    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'turf',
      entity_id: input.turf_id,
      metadata: {
        action: 'canvasser_removed',
        volunteer_person_id: input.volunteer_person_id,
        message: 'Removed a canvasser from the turf',
      },
    });
  }

  /** Shared with the companion-access layer's QR-join path — see volunteer-link-policy. */
  private assignmentExpiry(tenant_id: string, campaign_id: string): Promise<Date> {
    return turfAssignmentExpiry(this.knocks.db, tenant_id, campaign_id);
  }

  public async retireTurf(auth: IAuthKeyPayload, turfId: string): Promise<void> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('Turf not found');
    await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        await this.assignments.revokeForTurf(
          { tenant_id: auth.tenant_id, turf_id: turfId, user_id: auth.user_id },
          trx,
        );
        // A retiring delivery outing hands its undelivered requests back to the pool —
        // one of the turf pointer's two clear sites (the other is request decline).
        if (turf.mode === 'delivery') {
          await this.deliveries.releaseTurfPointers(
            { tenant_id: auth.tenant_id, turf_id: turfId, user_id: auth.user_id },
            trx,
          );
        }
        await this.turfsRepo().update(
          {
            tenant_id: auth.tenant_id,
            id: turfId,
            row: { status: 'retired', updatedby_id: auth.user_id, updated_at: new Date() },
          },
          trx,
        );
      });
    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'turf',
      entity_id: turfId,
      metadata: { retired: true },
    });
  }

  public async addTurf(auth: IAuthKeyPayload, input: AddTurfType): Promise<{ id: string }> {
    if (input.list_id != null) {
      await new ListsRepo().assertWithinPin({ tenant_id: auth.tenant_id, ids: [String(input.list_id)] });
    }
    const row = {
      tenant_id: auth.tenant_id,
      // The context this turf is knocked for (§15).
      campaign_id: await this.campaignsRepo.resolveForWrite({
        tenant_id: auth.tenant_id,
        campaign_id: input.campaign_id,
      }),
      name: input.name,
      status: 'draft',
      mode: input.mode ?? 'canvass',
      travel: input.travel ?? 'walk',
      list_id: input.list_id != null ? String(input.list_id) : null,
      notes: input.notes ?? null,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    } as OperationDataType<'turfs', 'insert'>;
    const created = await this.turfsRepo().add({ row });
    return { id: created?.id != null ? String(created.id) : '' };
  }

  public async updateTurf(auth: IAuthKeyPayload, id: string, input: UpdateTurfType): Promise<void> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id });
    if (!turf) throw new NotFoundError('Turf not found');

    // Its doors may have been cut into other turfs since, and its volunteers' links were withdrawn.
    if (turf.status === 'retired' && input.status != null && input.status !== 'retired') {
      throw new BadRequestError('A retired turf cannot be put back into use. Cut new turfs for its doors instead.');
    }

    const row = {
      ...(input.name != null ? { name: input.name } : {}),
      ...(input.status != null ? { status: input.status } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      updatedby_id: auth.user_id,
      updated_at: new Date(),
    } as OperationDataType<'turfs', 'update'>;
    await this.turfsRepo().update({ tenant_id: auth.tenant_id, id, row });

    // A rename is the one thing about a turf staff change by hand, and the name is
    // load-bearing: canvassers already walking it see it in the Companion and the field
    // report files the turf under it. The turf's own activity log is where someone looks
    // to find out who changed it, so it is recorded in the `changes` shape the log renders.
    if (input.name != null && input.name !== turf.name) {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'turf',
        entity_id: id,
        metadata: { changes: { name: { from: turf.name, to: input.name } } },
      });
    }
  }

  // -------------------------------------------------- Companion (public) ----

  /**
   * Resolve a Companion token + verified device session to the full spec-§3
   * turf payload. Payload minimization is deliberate: names, walk data, and
   * prior door RESULTS only — never emails, phones, donation history, or notes.
   */
  public async getCompanionTurf(token: string, sessionToken: string | null): Promise<CompanionTurfPayload> {
    const assignment = await this.resolveActiveAssignment(token);
    await this.companionAccess.requireSession(sessionToken, {
      tenant_id: assignment.tenant_id,
      volunteer_person_id: assignment.volunteer_person_id,
    });
    return this.companionTurfPayload(assignment);
  }

  /**
   * The same payload, reached by device session + turf id instead of a capability link.
   *
   * This is what lets a volunteer switch turfs. Turf tokens are hashed, so the ones they
   * already hold can never be listed back to them — handing out links is a one-way door.
   * Session-first sidesteps that: the session proves who they are, and an active
   * assignment on the turf proves they belong on it.
   */
  public async getCompanionTurfBySession(sessionToken: string | null, turfId: string): Promise<CompanionTurfPayload> {
    return this.companionTurfPayload(await this.assignmentForSession(sessionToken, turfId));
  }

  private async companionTurfPayload(assignment: CompanionContext): Promise<CompanionTurfPayload> {
    const tenant_id = assignment.tenant_id;
    const turf_id = assignment.turf_id;

    const turf = await this.turfsRepo().getTurfCore({ tenant_id, id: turf_id });
    if (!turf) throw new NotFoundError('Turf not found');

    const [doorRows, state, campaign, canvasserName, claims] = await Promise.all([
      this.turfHouseholds.getDoors({ tenant_id, turf_id }),
      this.knocks.getCompanionState({ tenant_id, turf_id }),
      this.companionCampaign(tenant_id, String(turf.campaign_id ?? '')),
      this.personFirstLast(tenant_id, String(assignment.volunteer_person_id)),
      this.segmentClaims.activeForTurf({ tenant_id, turf_id }),
    ]);

    const campaignId = String(turf.campaign_id ?? '');
    const householdIds = doorRows.map((d) => d.household_id);
    const people = await this.peopleByHousehold(tenant_id, householdIds);
    const personIds = [...people.values()].flat().map((p) => p.id);
    // Prior ID and open sign requests are what turn a list of addresses into a walk list:
    // they say which door is worth the next ten minutes. Both are read AFTER the residents
    // because both are keyed off them.
    const [priorFacts, yardSigns, lastKnocks, deliveryStates] = await Promise.all([
      this.priorFactsByPerson(tenant_id, campaignId, personIds),
      this.yardSignsByHousehold(tenant_id, campaignId, householdIds),
      // "Somebody was already here" is the one thing a walk list cannot tell a volunteer
      // from its own turf alone, and it is what stops a door being knocked twice in a week.
      campaignId === ''
        ? Promise.resolve(new Map<string, LastDoorKnock>())
        : this.knocks.getLastKnockByHousehold({
            tenant_id,
            campaign_id: campaignId,
            household_ids: householdIds,
            since: new Date(Date.now() - RECENT_KNOCK_WINDOW_DAYS * MS_PER_DAY),
          }),
      // What THIS outing carries at each door — the delivery list's row state.
      turf.mode === 'delivery'
        ? this.deliveries.turfDeliveryStates(tenant_id, turf_id)
        : Promise.resolve(new Map<string, 'pending' | 'delivered' | 'undeliverable'>()),
    ]);

    // Index the latest knock per (household, person).
    const doorState = new Map<string, (typeof state)[number]>();
    const personState = new Map<string, (typeof state)[number]>();
    for (const s of state) {
      if (s.person_id == null) doorState.set(s.household_id, s);
      else personState.set(`${s.household_id}:${s.person_id}`, s);
    }

    const households: CompanionHousehold[] = doorRows.map((d, i) => {
      const residents = people.get(d.household_id) ?? [];
      const ds = doorState.get(d.household_id);
      const doorOutcome = ds != null && isCompanionDoorOutcome(ds.outcome) ? ds.outcome : null;
      const hhSurvey = ds && ds.outcome === 'conversation' ? this.toPrefill(ds) : null;
      const lastKnock = lastKnocks.get(d.household_id);
      return {
        id: d.household_id,
        walk_order: d.walk_order ?? i + 1,
        address: this.formatAddress(d),
        // Kept separate so the companion can group doors by street; `address` stays the
        // one thing the UI renders.
        street: d.street1,
        street_num: d.street_num,
        apt: d.apt,
        lat: d.lat,
        lng: d.lng,
        dnc: residents.length > 0 && residents.every((p) => p.dnc),
        yard_sign: yardSigns.get(d.household_id) ?? null,
        ...(turf.mode === 'delivery' ? { delivery_status: deliveryStates.get(d.household_id) ?? null } : {}),
        door_outcome: doorOutcome,
        hh_survey: hhSurvey,
        last_knock: lastKnock
          ? {
              canvasser_name: lastKnock.canvasser_name,
              conversation: lastKnock.conversation,
              at: lastKnock.knocked_at.toISOString(),
            }
          : null,
        people: residents.map((p): CompanionPerson => {
          const ps = personState.get(`${d.household_id}:${p.id}`);
          const prior = priorFacts.get(p.id);
          const result = ps == null ? null : ps.outcome === 'conversation' ? 'canvassed' : personResultOf(ps.outcome);
          return {
            id: p.id,
            name: p.name,
            last_name: p.last_name,
            dnc: p.dnc,
            support: prior?.support ?? null,
            voting_status: prior?.voting_status ?? null,
            deceased: p.deceased,
            senior: p.senior,
            result,
            survey: ps && ps.outcome === 'conversation' ? this.toPrefill(ps) : null,
          };
        }),
      };
    });

    return {
      campaign_name: campaign.name,
      turf_id,
      turf_name: String(turf.name),
      mode: turf.mode,
      travel: turf.travel,
      canvasser_name: canvasserName,
      // The door script follows the turf's mode (GOTV/delivery fall back to the canvass one).
      script: this.scriptForMode(turf.mode, campaign),
      issues: campaign.issues,
      expires_at: assignment.expires_at ? assignment.expires_at.toISOString() : null,
      households,
      segment_claims: claims.map((c): CompanionSegmentClaim => ({
        street_key: c.street_key,
        street: c.street_label,
        canvasser_name: c.canvasser_name,
        claimed_at: c.claimed_at.toISOString(),
        mine: c.assignment_id === assignment.id,
      })),
    };
  }

  /**
   * "I'm taking Scott Blvd" — or, with a null key, "I'm back on the whole turf".
   *
   * Advisory throughout: this writes a note for the rest of the group and changes nothing
   * about what anyone may knock. It cannot fail in a way worth interrupting a volunteer
   * over, which is why the client fires it and forgets it — the worst outcome is that the
   * group's picture of who is where is briefly stale, exactly as it was before any of this
   * existed.
   *
   * A claim outlives neither the shift nor the assignment: `SEGMENT_CLAIM_TTL_MS` is what
   * stops a phone going into a pocket at 4pm from telling tomorrow's group that a street
   * is taken.
   */
  public async claimSegment(
    sessionToken: string | null,
    turfId: string,
    input: CompanionClaimSegmentType,
  ): Promise<{ ok: true }> {
    const assignment = await this.assignmentForSession(sessionToken, turfId);
    const tenant_id = assignment.tenant_id;
    const key = input.street_key?.trim() ?? null;

    if (!key) {
      await this.segmentClaims.release({ tenant_id, turf_id: turfId, assignment_id: assignment.id });
      return { ok: true };
    }

    await this.segmentClaims.claim({
      tenant_id,
      turf_id: turfId,
      assignment_id: assignment.id,
      volunteer_person_id: String(assignment.volunteer_person_id),
      street_key: key,
      // Falling back to the key keeps the row readable even if a client ever sends only
      // the key; the label is only ever display text.
      street_label: input.street?.trim() || key,
      canvasser_name: await this.personFirstLast(tenant_id, String(assignment.volunteer_person_id)),
      expires_at: new Date(Date.now() + SEGMENT_CLAIM_TTL_MS),
    });
    return { ok: true };
  }

  /**
   * What this volunteer can walk: the turfs they are on, plus — only when they may
   * roam — the unclaimed rest of their campaign.
   *
   * Occupied turfs are NOT filtered out of `available`. Joining a turf someone is
   * already on is the group-canvassing case, so each carries its canvasser count and
   * the volunteer decides.
   */
  public async getMyTurfs(sessionToken: string | null): Promise<CompanionTurfChoices> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    const tenant_id = session.tenant_id;

    const [mineIds, rows, progress, canvassers, mayRoam, campaigns, boundary] = await Promise.all([
      this.assignments.activeTurfIdsForVolunteer({ tenant_id, volunteer_person_id: session.person_id }),
      this.turfsRepo().getTurfs(tenant_id),
      this.knocks.getProgressByTenant(tenant_id),
      this.assignments.canvassersByTurf({ tenant_id }),
      volunteerMayRoam(this.knocks.db, { tenant_id, can_roam: session.can_roam }),
      this.campaignsRepo.getSwitcherList({ tenant_id }),
      // The picker can span campaigns, so there is no single campaign to read the word from. The
      // workspace's office context supplies it, which is the same default every other unscoped
      // campaign read takes.
      resolveTurfBoundary(this.knocks.db, { tenant_id, campaign_id: null }),
    ]);

    const mineSet = new Set(mineIds);
    const myCampaigns = this.roamableCampaigns({ campaigns, mineIds, session, turfs: rows });
    const campaignNames = new Map(campaigns.map((c) => [String(c.id), c.name]));

    const toChoice = (r: (typeof rows)[number]): CompanionTurfChoice => {
      const p = progress.get(r.id);
      return {
        turf_id: r.id,
        name: r.name,
        boundary_name: r.boundary_name,
        doors: r.door_count,
        attempted: p?.attempted ?? 0,
        canvassers: (canvassers.get(r.id) ?? []).length,
        centroid_lat: r.centroid_lat,
        centroid_lng: r.centroid_lng,
        campaign_name: campaignNames.get(String(r.campaign_id ?? '')) ?? null,
      };
    };

    return {
      may_roam: mayRoam,
      mine: rows.filter((r) => mineSet.has(r.id)).map(toChoice),
      available: mayRoam
        ? rows
            .filter((r) => !mineSet.has(r.id) && r.status !== 'retired')
            .filter((r) => myCampaigns.has(String(r.campaign_id ?? '')))
            .map(toChoice)
        : [],
      boundary_label: boundary.label,
      boundary_label_plural: boundary.label_plural,
    };
  }

  /**
   * Which campaigns a roaming volunteer may reach.
   *
   * Placed volunteers stay inside the campaigns they already work in — roaming widens
   * reach, it does not cross campaigns. A volunteer with no assignment yet is the case
   * roaming exists FOR: approval is the trust decision, so they bootstrap from the
   * campaign their join code named, or from every active campaign in the workspace when
   * they came in some other way. Archived campaigns are read-only history and are never
   * a bootstrap, but an existing assignment in one still counts — that turf is already
   * theirs and the picker must keep showing it.
   *
   * Both the picker and self-claim read this, so a listed turf is always claimable.
   */
  private roamableCampaigns(input: {
    campaigns: readonly { id: unknown; status: string }[];
    mineIds: readonly string[];
    session: { join_campaign_id: string | null };
    turfs: readonly TurfRow[];
  }): Set<string> {
    const mineSet = new Set(input.mineIds);
    const placed = input.turfs.filter((r) => mineSet.has(r.id)).map((r) => String(r.campaign_id ?? ''));
    if (placed.length > 0) return new Set(placed);

    const active = new Set(input.campaigns.filter((c) => c.status !== 'archived').map((c) => String(c.id)));
    const fromJoinCode = input.session.join_campaign_id;
    if (fromJoinCode && active.has(fromJoinCode)) return new Set([fromJoinCode]);
    return active;
  }

  /**
   * Self-claim a turf. Mints this volunteer's own assignment exactly as an organizer
   * would, so everything downstream is identical to being placed by hand.
   *
   * Refused when the volunteer may not roam — enforced here, not merely hidden in the
   * picker, because the endpoint is reachable directly.
   */
  public async claimTurf(sessionToken: string | null, turfId: string): Promise<{ turf_id: string }> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    const tenant_id = session.tenant_id;

    const existing = await this.assignments.findActiveForVolunteer({
      tenant_id,
      turf_id: turfId,
      volunteer_person_id: session.person_id,
    });
    // Already on it — return success rather than an error. Two taps on a slow
    // connection should not read as a failure.
    if (existing) return { turf_id: turfId };

    if (!(await volunteerMayRoam(this.knocks.db, { tenant_id, can_roam: session.can_roam }))) {
      throw new ForbiddenError('Your organizer assigns turfs for this campaign.');
    }

    const turf = await this.turfsRepo().getTurfCore({ tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('Turf not found');
    if (turf.status === 'retired') throw new BadRequestError('That turf has been retired.');

    // Same campaign guard as the picker, so a guessed turf id cannot reach further
    // than the list would have offered.
    const [mineIds, all, campaigns] = await Promise.all([
      this.assignments.activeTurfIdsForVolunteer({ tenant_id, volunteer_person_id: session.person_id }),
      this.turfsRepo().getTurfs(tenant_id),
      this.campaignsRepo.getSwitcherList({ tenant_id }),
    ]);
    const myCampaigns = this.roamableCampaigns({ campaigns, mineIds, session, turfs: all });
    if (!myCampaigns.has(String(turf.campaign_id ?? ''))) {
      throw new ForbiddenError('That turf belongs to another campaign.');
    }

    // A volunteer has no CRM account, so the responsible actor is the staff member who
    // cut the turf — the same honest-attribution rule synced knocks follow (§22.7).
    // Metadata records who actually did it and through what.
    const actor = turf.createdby_id;
    const token = generateTurfToken();
    const expiresAt = await this.assignmentExpiry(tenant_id, String(turf.campaign_id ?? ''));
    await this.assignments.transaction().execute(async (trx) => {
      await this.assignments.create(
        {
          tenant_id,
          turf_id: turfId,
          team_id: null,
          token,
          user_id: actor,
          volunteer_person_id: session.person_id,
          expires_at: expiresAt,
        },
        trx,
      );
      await this.turfsRepo().update(
        { tenant_id, id: turfId, row: { status: 'active', updatedby_id: actor, updated_at: new Date() } },
        trx,
      );
    });

    const volunteerName = await this.personFirstLast(tenant_id, session.person_id);
    await this.userActivity.log({
      tenant_id,
      user_id: actor,
      activity: 'assign',
      entity: 'turf',
      entity_id: turfId,
      metadata: {
        action: 'turf_self_claimed',
        volunteer_person_id: session.person_id,
        message: `${volunteerName} started on this turf`,
        via: 'Canvass Companion',
      },
    });

    return { turf_id: turfId };
  }

  /**
   * Apply a batch of Companion ops (spec §5). Each op is idempotent via the
   * companion_ops ledger — a retried op acks `duplicate` and re-applies
   * nothing — and each op commits in its own transaction so one bad op never
   * blocks the rest of an offline queue from draining.
   */
  public async postCompanionResults(
    token: string,
    sessionToken: string | null,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    const assignment = await this.resolveActiveAssignment(token);
    await this.companionAccess.requireSession(sessionToken, {
      tenant_id: assignment.tenant_id,
      volunteer_person_id: assignment.volunteer_person_id,
    });
    return this.applyCompanionOps(assignment, ops);
  }

  /** Sync results for a turf reached by session + turf id (see `getCompanionTurfBySession`). */
  public async postCompanionResultsBySession(
    sessionToken: string | null,
    turfId: string,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    return this.applyCompanionOps(await this.assignmentForSession(sessionToken, turfId), ops);
  }

  /**
   * One location broadcast from a walking Companion — POST /turf/:turfId/location.
   *
   * Also the shift's front door: the first ping of the day opens it. `{denied:true}`
   * opens the shift too (a volunteer with location off is still out walking) and only
   * flips its location_state, so the roster can say "Location off" instead of nothing.
   * No idempotency ledger — a duplicated ping is one more dot on a trail that is purged
   * at midnight.
   */
  public async postLocationPing(
    sessionToken: string | null,
    turfId: string,
    input: CompanionLocationPingType,
  ): Promise<{ ok: true }> {
    const assignment = await this.assignmentForSession(sessionToken, turfId);
    const tenant_id = assignment.tenant_id;
    const volunteerId = String(assignment.volunteer_person_id);
    const [canvasserName, campaignId] = await Promise.all([
      this.personFirstLast(tenant_id, volunteerId),
      this.resolveKnockCampaignId(tenant_id, turfId),
    ]);
    const shift = await this.shifts.ensureOpenShift({
      tenant_id,
      turf_id: turfId,
      campaign_id: campaignId,
      volunteer_person_id: volunteerId,
      canvasser_name: canvasserName,
    });
    if ('denied' in input) {
      await this.shifts.markLocationOff({ tenant_id, shift_id: shift.id });
      return { ok: true };
    }
    await this.shifts.recordPing({
      tenant_id,
      shift,
      lat: input.lat,
      lng: input.lng,
      accuracy_m: input.accuracy_m ?? null,
      recorded_at: input.recorded_at ? this.clampRecordedAt(input.recorded_at) : null,
    });
    return { ok: true };
  }

  /**
   * The volunteer tapped Finish — POST /shift/end. Closes their open shift with an honest
   * end time before the device session is revoked. Session-only: there is nothing to name,
   * so there is nothing to guess.
   */
  public async finishCompanionShift(sessionToken: string | null): Promise<{ ok: true }> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    await this.shifts.finishForVolunteer({
      tenant_id: session.tenant_id,
      volunteer_person_id: session.person_id,
    });
    return { ok: true };
  }

  private async applyCompanionOps(
    assignment: CompanionContext,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    // The public route validates each op on its own and passes on only the ones that passed, so
    // a batch can arrive here empty. Both callers have already checked the link/session and the
    // turf assignment; with nothing to apply there is nothing to load and no shift to open.
    if (ops.length === 0) return { acks: [] };

    const tenant_id = assignment.tenant_id;
    const turf_id = assignment.turf_id;

    const doorIds = new Set(await this.turfHouseholds.getHouseholdIds({ tenant_id, turf_id }));
    const canvasserName = await this.personFirstLast(tenant_id, String(assignment.volunteer_person_id));
    // The turf's mode decides how the door taps apply (a delivery outing's 'yard_sign'
    // op resolves by the turf pointer and writes a knock). Resolved once per batch.
    const turfMode = (await this.turfsRepo().getTurfCore({ tenant_id, id: turf_id }))?.mode ?? 'canvass';

    // A knock batch is shift activity: it opens the shift when there is none (a volunteer
    // with location off still gets a live-board row). Ensured BEFORE the ops are applied
    // so the batch's knock timestamps land inside the shift's window — created after,
    // the first knock of the day would predate started_at by milliseconds and be credited
    // to no shift. Best-effort: a shift stamp must never fail the results.
    let shiftId: string | null = null;
    if (assignment.volunteer_person_id != null) {
      try {
        const shift = await this.shifts.ensureOpenShift({
          tenant_id,
          turf_id,
          campaign_id: await this.resolveKnockCampaignId(tenant_id, turf_id),
          volunteer_person_id: String(assignment.volunteer_person_id),
          canvasser_name: canvasserName,
        });
        shiftId = shift.id;
      } catch {
        // The op acks are the contract; the live board self-heals on the next ping.
      }
    }

    const acks: CompanionOpAck[] = [];
    for (const op of ops) {
      try {
        const ack = await this.knocks.transaction().execute(async (trx) => {
          // Idempotency ledger: a conflict means this op already applied.
          const claimed = await trx
            .insertInto('companion_ops')
            .values({ tenant_id, op_id: op.op_id, scope: 'canvass' })
            .onConflict((oc) => oc.columns(['tenant_id', 'op_id']).doNothing())
            .returning('op_id')
            .executeTakeFirst();
          if (!claimed) return this.duplicateAck(trx, tenant_id, op.op_id);

          if (!doorIds.has(String(op.payload.household_id))) {
            throw new BadRequestError('That household is not part of this turf.');
          }
          const ack = await this.applyCompanionOp(trx, {
            op,
            tenant_id,
            turf_id,
            turf_mode: turfMode,
            actor: assignment.created_by,
            canvasser_name: canvasserName,
          });
          await this.rememberOpResult(trx, tenant_id, op.op_id, ack);
          return ack;
        });
        acks.push(ack);
      } catch (err: unknown) {
        // Acks go back to an unauthenticated companion device — only the app's own
        // error family carries client-safe messages (same rule as the public routes).
        acks.push({
          op_id: op.op_id,
          status: 'rejected',
          error: publicMessageOf(err, 'Could not record this result.'),
        });
      }
    }

    // Refresh the 30-minute activity clock once real work landed.
    if (shiftId != null && acks.some((a) => a.status === 'applied')) {
      try {
        await this.shifts.touchActivity({ tenant_id, shift_id: shiftId });
      } catch {
        // Same best-effort rule as above.
      }
    }
    return { acks };
  }

  /**
   * Answer a retry of an op that already succeeded — with whatever it returned the
   * first time.
   *
   * The claim above is `ON CONFLICT DO NOTHING ... RETURNING op_id`, which returns
   * nothing at all on a conflict, so the stored result cannot come back from that same
   * statement and needs this second, tenant-scoped read. Answering a `duplicate` with no
   * payload is what used to wedge a device: the phone's `person_create` HAD been applied,
   * but the reply was lost, and the re-send told it nothing about the person it created.
   */
  private async duplicateAck(trx: Transaction<Models>, tenant_id: string, op_id: string): Promise<CompanionOpAck> {
    const prior = await trx
      .selectFrom('companion_ops')
      .select('result')
      .where('tenant_id', '=', tenant_id)
      .where('op_id', '=', op_id)
      .executeTakeFirst();
    // A row written before this column existed, or by a build that stored a different
    // shape, parses to "returned nothing" rather than throwing — the device has its own
    // recovery for that case and a 500 here would help nobody.
    const parsed = CompanionOpResultObj.safeParse(prior?.result);
    return { op_id, status: 'duplicate', ...(parsed.success ? parsed.data : {}) };
  }

  /** Persist what this op returned, in the op's own transaction, for a future retry. */
  private async rememberOpResult(
    trx: Transaction<Models>,
    tenant_id: string,
    op_id: string,
    ack: CompanionOpAck,
  ): Promise<void> {
    const result: CompanionOpResultType = {};
    if (ack.person_id != null) result.person_id = ack.person_id;
    // Kept so a lost-response retry repeats the warning instead of upgrading to clean success.
    if (ack.warning != null) result.warning = ack.warning;
    if (Object.keys(result).length === 0) return;
    await trx
      .updateTable('companion_ops')
      .set({ result: JSON.stringify(result) })
      .where('tenant_id', '=', tenant_id)
      .where('op_id', '=', op_id)
      .execute();
  }

  /** Apply one Companion op inside its transaction; returns the ack. */
  private async applyCompanionOp(
    trx: Transaction<Models>,
    input: {
      op: CompanionOpType;
      tenant_id: string;
      turf_id: string;
      turf_mode: TurfMode;
      actor: string;
      canvasser_name: string;
    },
  ): Promise<CompanionOpAck> {
    const { op, tenant_id, turf_id, turf_mode, actor, canvasser_name } = input;
    const householdId = String(op.payload.household_id);
    const knockedAt = this.clampRecordedAt(op.recorded_at);
    const via = `via Canvass Companion (${canvasser_name})`;

    const insertKnock = async (fields: {
      person_id: string | null;
      outcome: string;
      response?: string | null;
      notes?: string | null;
      issues?: string[];
      wants_volunteer?: boolean;
      wants_yard_sign?: boolean;
      set_dnc?: boolean;
      contact_phone?: string | null;
      contact_email?: string | null;
      subscribe?: boolean;
    }): Promise<void> => {
      const row = {
        tenant_id,
        turf_id,
        household_id: householdId,
        person_id: fields.person_id,
        outcome: fields.outcome,
        response: fields.response ?? null,
        notes: fields.notes ?? null,
        source: COMPANION_SOURCE,
        canvasser_name,
        client_knock_id: op.op_id,
        knocked_at: knockedAt,
        issues: fields.issues ?? [],
        wants_volunteer: fields.wants_volunteer ?? false,
        wants_yard_sign: fields.wants_yard_sign ?? false,
        set_dnc: fields.set_dnc ?? false,
        contact_phone: fields.contact_phone ?? null,
        contact_email: fields.contact_email ?? null,
        subscribe: fields.subscribe ?? false,
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'turf_knocks', 'insert'>;
      await this.knocks.insertIdempotent(row, trx);
    };

    const logActivity = async (entity: 'household' | 'person', entity_id: string, extra: Record<string, unknown>) => {
      await this.userActivity.log(
        {
          tenant_id,
          user_id: actor,
          activity: 'update',
          entity,
          entity_id,
          metadata: { source: COMPANION_SOURCE, via, turf_id, ...extra },
          performed_by: actor,
        },
        trx,
      );
    };

    switch (op.type) {
      case 'survey': {
        const p = op.payload;
        const personId = p.person_id != null ? String(p.person_id) : null;
        if (personId) await this.assertPersonInHousehold(trx, tenant_id, personId, householdId);
        await insertKnock({
          person_id: personId,
          outcome: 'conversation',
          response: p.support ?? null,
          notes: p.notes ?? null,
          issues: p.issues,
          wants_volunteer: p.wants_volunteer,
          wants_yard_sign: p.wants_yard_sign,
          set_dnc: p.set_dnc,
          contact_phone: p.contact_phone ?? null,
          contact_email: p.contact_email ?? null,
          subscribe: p.subscribe,
        });
        const warning = await this.applySurveySideEffects(trx, {
          tenant_id,
          turf_id,
          household_id: householdId,
          actor,
          via,
          survey: p,
        });
        await logActivity('household', householdId, { outcome: 'conversation', response: p.support ?? null });
        if (personId) await logActivity('person', personId, { outcome: 'conversation', response: p.support ?? null });
        return { op_id: op.op_id, status: 'applied', ...(warning ? { warning } : {}) };
      }
      case 'person_result': {
        const personId = String(op.payload.person_id);
        await this.assertPersonInHousehold(trx, tenant_id, personId, householdId);
        await insertKnock({ person_id: personId, outcome: op.payload.result, notes: op.payload.note ?? null });
        await this.applyPersonResultSideEffects(trx, {
          tenant_id,
          turf_id,
          person_id: personId,
          actor,
          result: op.payload.result,
          note: op.payload.note ?? null,
        });
        await logActivity('person', personId, { outcome: op.payload.result });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'door_outcome': {
        await insertKnock({ person_id: null, outcome: op.payload.outcome });
        await logActivity('household', householdId, { outcome: op.payload.outcome });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'clear_outcome': {
        await insertKnock({ person_id: null, outcome: 'cleared' });
        await logActivity('household', householdId, { outcome: 'cleared' });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'yard_sign': {
        // On a DELIVERY outing the tap is the visit itself: resolve what this turf
        // carries at the door by the pointer (purpose-blind — a 'both' outing hands
        // over the sign and the flyer in one stop) and write a knock row, because the
        // turf's progress derives from knocks and would read 0% forever without one.
        if (turf_mode === 'delivery') {
          const auth = this.companionAuth(tenant_id, actor);
          if (op.payload.delivered) {
            const result = await this.deliveries.deliverTurfCarriedRequests(trx, auth, {
              turf_id,
              household_id: householdId,
              via,
            });
            if (result === 'none') {
              throw new BadRequestError(
                'This door is no longer on your outing — the office may have cancelled its request. Nothing was recorded; check with your organizer.',
              );
            }
            if (result === 'delivered') {
              await insertKnock({ person_id: null, outcome: 'delivered' });
              await logActivity('household', householdId, { outcome: 'delivered' });
            }
          } else {
            const changed = await this.deliveries.undoTurfCarriedDelivery(trx, auth, {
              turf_id,
              household_id: householdId,
              via,
            });
            if (changed) {
              // The append-only un-count: the delivered knock stays, the cleared marker
              // says the outcome was undone — same convention as clear_outcome.
              await insertKnock({ person_id: null, outcome: 'cleared' });
              await logActivity('household', householdId, { outcome: 'cleared', yard_sign_delivered: false });
            }
          }
          return { op_id: op.op_id, status: 'applied' };
        }
        // CANVASS/GOTV: no knock row — handing over a sign is not a report of a visit,
        // and counting it as one would inflate the turf's door numbers.
        const campaignId = await this.resolveKnockCampaignId(tenant_id, turf_id, trx);
        if (!campaignId) throw new BadRequestError('This turf has no campaign to record a sign against.');
        const auth = this.companionAuth(tenant_id, actor);
        let changed: boolean;
        if (op.payload.delivered) {
          const result = await this.deliveries.deliverHouseholdSign(trx, auth, {
            household_id: householdId,
            campaign_id: campaignId,
            person_id: null,
            via,
          });
          // Another campaign holds this household's open request, so the handover was recorded
          // NOWHERE. An 'applied' ack here painted "delivered" on the volunteer's phone all
          // shift while a driver stayed routed to the house (REVIEW6 T2-15) — reject instead,
          // which the device routes to its held-results list with this message.
          if (result === 'other_campaign') {
            throw new BadRequestError(
              "Another campaign is handling this household's sign request, so this handover was not recorded. Tell your organizer.",
            );
          }
          changed = result === 'delivered';
        } else {
          changed = await this.deliveries.undoHouseholdSignDelivery(trx, auth, {
            household_id: householdId,
            campaign_id: campaignId,
            via,
          });
        }
        // Nothing changed means it was already in that state — a retried op, or a second
        // canvasser at the same door. Still 'applied': the world matches what was asked.
        if (changed) await logActivity('household', householdId, { yard_sign_delivered: op.payload.delivered });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'delivery_result': {
        // "Couldn't deliver" — only a delivery outing's door has this button, and only
        // there does the tap mean anything: elsewhere there is no carried request to
        // annotate, and accepting it would record a visit vocabulary the mode never shows.
        if (turf_mode !== 'delivery') {
          throw new BadRequestError('This result belongs to a delivery outing.');
        }
        const auth = this.companionAuth(tenant_id, actor);
        await this.deliveries.markTurfCarriedUndeliverable(trx, auth, {
          turf_id,
          household_id: householdId,
          reason: op.payload.reason,
        });
        // The knock is written even when the request vanished mid-shift (declined at the
        // office): the volunteer DID try this door, and the attempt is true either way.
        await insertKnock({ person_id: null, outcome: 'undeliverable', notes: op.payload.reason });
        await logActivity('household', householdId, { outcome: 'undeliverable', reason: op.payload.reason });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'person_create': {
        const name = op.payload.name.trim();
        const lastSpace = name.lastIndexOf(' ');
        const first = lastSpace > 0 ? name.slice(0, lastSpace) : name;
        const last = lastSpace > 0 ? name.slice(lastSpace + 1) : null;
        const created = await trx
          .insertInto('persons')
          .values({
            tenant_id,
            household_id: householdId,
            first_name: first,
            last_name: last,
            createdby_id: actor,
            updatedby_id: actor,
          } as OperationDataType<'persons', 'insert'>)
          .returning('id')
          .executeTakeFirst();
        const personId = String(created?.id ?? '');
        if (!personId) throw new BadRequestError('Could not add this person.');
        await this.attachTagInTrx(trx, tenant_id, personId, 'Added at door', actor);
        await logActivity('person', personId, { created_at_door: true });
        return { op_id: op.op_id, status: 'applied', person_id: personId };
      }
      default: {
        const _exhaustive: never = op;
        return _exhaustive;
      }
    }
  }

  /**
   * The writes a one-tap person code triggers, in the op's transaction.
   *
   * `not_home` / `moved` / `refused` are reports of a visit and change nothing about the
   * person — the knock row IS the record. The two that do change something are corrections
   * to the file, and both were previously impossible to make from a doorstep:
   *
   * - **deceased** stamps `deceased_at` and sets `do_not_contact`. Sending one more letter
   *   to a dead person is the single most damaging thing a campaign's data can do, so the
   *   suppression is not optional and does not wait for staff review. The date is only ever
   *   set once — a second report must not overwrite when we first learned it.
   * - **data_error** writes nothing to the person. A volunteer saying "this record is
   *   wrong" is a report, not a diagnosis, and guessing which field they meant would be
   *   worse than leaving it alone. It opens a task for the campaign admin instead, so a
   *   human with the full record decides. One open task per person at a time — a family of
   *   four with a wrong address should not become four identical tasks.
   */
  private async applyPersonResultSideEffects(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      turf_id: string;
      person_id: string;
      actor: string;
      result: CompanionPersonResult;
      note: string | null;
    },
  ): Promise<void> {
    const { tenant_id, person_id, actor, result, note } = input;

    if (result === 'deceased') {
      await trx
        .updateTable('persons')
        .set({ deceased_at: new Date(), do_not_contact: true, updatedby_id: actor, updated_at: new Date() })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', person_id)
        .where('deceased_at', 'is', null)
        .execute();
      // The DNC has to land even on a person already marked deceased by an earlier knock —
      // the guarded update above skips them entirely.
      await trx
        .updateTable('persons')
        .set({ do_not_contact: true, updatedby_id: actor, updated_at: new Date() })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', person_id)
        .where('do_not_contact', '=', false)
        .execute();
      return;
    }

    if (result !== 'data_error') return;

    const open = await trx
      .selectFrom('tasks')
      .select(['id'])
      .where('tenant_id', '=', tenant_id)
      .where('person_id', '=', person_id)
      .where('status', 'in', [...TASK_OPEN_STATUSES])
      .where('name', 'like', `${DATA_ERROR_TASK_PREFIX}%`)
      .executeTakeFirst();
    if (open) return;

    const person = await trx
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .executeTakeFirst();
    const who = [person?.first_name, person?.last_name].filter(Boolean).join(' ') || 'a resident';
    const campaignId = await this.resolveKnockCampaignId(tenant_id, input.turf_id, trx);
    const admin = campaignId
      ? await trx
          .selectFrom('campaigns')
          .select(['admin_id'])
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', campaignId)
          .executeTakeFirst()
      : null;

    await trx
      .insertInto('tasks')
      .values({
        tenant_id,
        name: `${DATA_ERROR_TASK_PREFIX} ${who}`.slice(0, 200),
        details: note?.trim()
          ? `A canvasser flagged this record at the door:\n\n${note.trim()}`
          : 'A canvasser flagged this record at the door without saying what was wrong.',
        status: 'todo',
        priority: 'low',
        person_id,
        // Falls back to the staff account whose link is being walked. Somebody real owns it
        // either way — an unassigned task is one nobody notices.
        assigned_to: admin?.admin_id != null ? String(admin.admin_id) : actor,
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'tasks', 'insert'>)
      .execute();
  }

  /** The follow-up writes a survey triggers (spec §3.5) — all in the op's transaction. */
  private async applySurveySideEffects(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      turf_id: string;
      household_id: string;
      actor: string;
      /** "via Canvass Companion (name)" — carried so a delivery logged here says who made it. */
      via: string;
      survey: CompanionSurveyType;
    },
  ): Promise<string | undefined> {
    const { tenant_id, turf_id, household_id, actor, survey } = input;
    // A best-effort side effect that could not land — returned so the ack can tell the
    // volunteer instead of painting unqualified success (REVIEW7 B6).
    let warning: string | undefined;
    const personId = survey.person_id != null ? String(survey.person_id) : null;
    const campaignId = await this.resolveKnockCampaignId(tenant_id, turf_id, trx);

    // Support / turnout facts (person-level only, and only with a stance).
    if (personId && survey.support && campaignId) {
      const support = KNOCK_RESPONSE_TO_SUPPORT[survey.support];
      const voting = KNOCK_RESPONSE_TO_VOTING[survey.support];
      await this.factsRepo.upsertFact(
        {
          tenant_id,
          campaign_id: campaignId,
          person_id: personId,
          user_id: actor,
          ...(support ? { support_level: support } : {}),
          ...(voting ? { voting_status: voting } : {}),
          source: 'canvass',
        },
        trx,
      );
    }

    // "Wants a yard sign" → a Deliveries intake request (spec §3.6/§4), unless
    // the household already has an open one (same guard as staff addRequest).
    if (survey.wants_yard_sign && campaignId) {
      const open = await trx
        .selectFrom('delivery_requests')
        .select(['id'])
        .where('tenant_id', '=', tenant_id)
        .where('household_id', '=', household_id)
        // Yard signs only — the per-purpose open index means a flyer request neither blocks
        // nor satisfies "wants a yard sign".
        .where('purpose', '=', 'yard_sign')
        .where('status', 'in', ['new', 'approved'])
        .executeTakeFirst();
      if (!open) {
        await trx
          .insertInto('delivery_requests')
          .values({
            tenant_id,
            campaign_id: campaignId,
            household_id,
            person_id: personId,
            web_form_id: null,
            source: 'canvass',
            status: 'new',
            purpose: 'yard_sign',
            notes: null,
            createdby_id: actor,
            updatedby_id: actor,
          })
          // The pre-check above and a concurrent staff/web request can both see "no open request"
          // and race to insert. The partial unique index uq_delivery_requests_open_per_household is
          // the real guard; DO NOTHING makes the loser a no-op instead of a 23505 that would abort
          // this whole companion-op transaction. (No cast needed — 'canvass' is in the source union.)
          .onConflict((oc) => oc.doNothing())
          .execute();
      }

      // "…and I gave them one just now". Asking and handing the sign over happen in the same
      // half-minute at a door, so they are one save — the alternative is a canvasser waiting
      // on a sync before a second tap they will forget to make. Best-effort by design: an
      // 'other_campaign' outcome must not reject the whole survey — the conversation, contact
      // capture and DNC in this op still land — but it is surfaced as an ack warning rather
      // than swallowed, because the delivery was recorded nowhere and a driver stays routed to
      // this house (REVIEW7 B6).
      if (survey.yard_sign_delivered) {
        const signResult = await this.deliveries.deliverHouseholdSign(trx, this.companionAuth(tenant_id, actor), {
          household_id,
          campaign_id: campaignId,
          person_id: personId,
          via: input.via,
        });
        if (signResult === 'other_campaign') {
          warning =
            "Saved — but the sign handover was not recorded: another campaign is handling this household's sign request. Tell your organizer.";
        }
      }
    }

    if (personId) {
      // "Do not contact" — the global compliance flag (§15).
      if (survey.set_dnc) {
        await trx
          .updateTable('persons')
          .set({ do_not_contact: true, updatedby_id: actor, updated_at: new Date() })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .execute();
      }

      // Contact capture: fill blanks only — a doorstep answer never overwrites
      // what the CRM already knows (the knock row keeps the captured value).
      if (survey.contact_phone || survey.contact_email) {
        const person = await trx
          .selectFrom('persons')
          .select(['mobile', 'email'])
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .executeTakeFirst();
        const updates: Record<string, unknown> = {};
        if (survey.contact_phone && !person?.mobile) updates['mobile'] = survey.contact_phone;
        if (survey.contact_email && !person?.email) updates['email'] = survey.contact_email;
        if (Object.keys(updates).length > 0) {
          await trx
            .updateTable('persons')
            .set({ ...updates, updatedby_id: actor, updated_at: new Date() })
            .where('tenant_id', '=', tenant_id)
            .where('id', '=', personId)
            .execute();
        }
      }

      // "Subscribe to updates" — consent captured at the door.
      if (survey.subscribe && campaignId) {
        const person = await trx
          .selectFrom('persons')
          .select(['email'])
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .executeTakeFirst();
        const email = survey.contact_email ?? person?.email ?? null;
        if (email) {
          await this.subscriptionsRepo.setStatus(
            {
              tenant_id,
              campaign_id: campaignId,
              person_id: personId,
              email,
              status: 'subscribed',
              consent_source: 'canvass',
              user_id: actor,
            },
            trx,
          );
        }
      }

      // "Wants to volunteer" → first-class volunteer standing (§15), a machine
      // update, not a tag. Only fills a NULL status so an existing active/former
      // classification is never clobbered.
      if (survey.wants_volunteer) {
        await trx
          .updateTable('persons')
          .set({ volunteer_status: 'prospective', updated_at: new Date(), updatedby_id: actor })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .where('volunteer_status', 'is', null)
          .execute();
      }

      // "65 or older" — exactly two transitions, never a blanket write.
      //
      // The toggle ships `false` on every survey, including the overwhelming majority where
      // nobody thought about age, so writing it straight through would assert "under 65"
      // about the entire turf. Instead: an ON toggle sets true where it is not already
      // true, and an OFF toggle only clears a value that was actually true — which is a
      // canvasser correcting a mis-tap or an earlier mistake, since the client pre-fills the
      // toggle from what the CRM already holds. A never-recorded person stays NULL.
      if (survey.senior) {
        await trx
          .updateTable('persons')
          .set({ senior: true, updated_at: new Date(), updatedby_id: actor })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .where((eb) => eb.or([eb('senior', 'is', null), eb('senior', '=', false)]))
          .execute();
      } else {
        await trx
          .updateTable('persons')
          .set({ senior: false, updated_at: new Date(), updatedby_id: actor })
          .where('tenant_id', '=', tenant_id)
          .where('id', '=', personId)
          .where('senior', '=', true)
          .execute();
      }
    }

    return warning;
  }

  /** Resolve + expiry-check an assignment token (uniform dead-link semantics). */
  private async resolveActiveAssignment(token: string) {
    const assignment = await this.assignments.resolveByToken(token);
    if (!assignment) throw new NotFoundError('This canvassing link is invalid or has been retired.');
    if (assignment.expires_at && assignment.expires_at < new Date()) {
      throw new NotFoundError('This canvassing link is invalid or has been retired.');
    }
    bindRequestTenant(assignment.tenant_id);
    return assignment;
  }

  /**
   * Authorize a session-first request against one turf.
   *
   * Two independent checks, and both matter: the session says who they are (and that an
   * admin approved them), the active assignment says they belong on this turf. Roaming
   * changes who may CREATE an assignment — never who may read one they do not have.
   */
  private async assignmentForSession(sessionToken: string | null, turfId: string): Promise<CompanionContext> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    const mine = await this.assignments.findActiveForVolunteer({
      tenant_id: session.tenant_id,
      turf_id: turfId,
      volunteer_person_id: session.person_id,
    });
    if (!mine) throw new NotFoundError('You are not on this turf.');
    if (mine.expires_at && mine.expires_at < new Date()) {
      throw new NotFoundError('This canvassing link is invalid or has been retired.');
    }
    return mine;
  }

  /** A person op must target a resident of that door — a token can't reach further. */
  private async assertPersonInHousehold(
    trx: Transaction<Models>,
    tenant_id: string,
    person_id: string,
    household_id: string,
  ): Promise<void> {
    const person = await trx
      .selectFrom('persons')
      .select(['id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .where('household_id', '=', household_id)
      .executeTakeFirst();
    if (!person) throw new BadRequestError('That person is not at this door.');
  }

  /**
   * Attach a tag by name inside the op's transaction (find-or-create + map).
   * PersonsService.attachTag exists but manages its own connections/workflow
   * triggers outside a transaction — this is the minimal transactional core.
   */
  private async attachTagInTrx(
    trx: Transaction<Models>,
    tenant_id: string,
    person_id: string,
    name: string,
    actor: string,
  ): Promise<void> {
    await trx
      .insertInto('tags')
      .values({
        tenant_id,
        name,
        color: '#818789',
        type: 'tag',
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'tags', 'insert'>)
      .onConflict((oc) => oc.doNothing())
      .execute();
    const tag = await trx
      .selectFrom('tags')
      .select(['id'])
      .where('tenant_id', '=', tenant_id)
      .where('name', '=', name)
      .executeTakeFirst();
    if (!tag) return;
    await trx
      .insertInto('map_peoples_tags')
      .values({
        tenant_id,
        person_id,
        tag_id: String(tag.id),
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'map_peoples_tags', 'insert'>)
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  /** On-device timestamps keep their true door time, but never land in the future. */
  private clampRecordedAt(recordedAt: string | null | undefined): Date {
    const now = new Date();
    if (!recordedAt) return now;
    const parsed = new Date(recordedAt);
    if (Number.isNaN(parsed.getTime()) || parsed > now) return now;
    return parsed;
  }

  /** Campaign display name + companion survey vocabulary + per-mode scripts for a turf's campaign. */
  private async companionCampaign(
    tenant_id: string,
    campaign_id: string,
  ): Promise<{ name: string; issues: string[]; script: string; gotv_script: string; delivery_script: string }> {
    if (campaign_id) {
      const row = await this.knocks.db
        .selectFrom('campaigns')
        .select(['name', 'canvass_issues', 'canvass_script', 'gotv_script', 'delivery_script'])
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', campaign_id)
        .executeTakeFirst();
      if (row) {
        return {
          name: String(row.name),
          issues: Array.isArray(row.canvass_issues) ? row.canvass_issues.map(String) : [],
          script: row.canvass_script ?? '',
          gotv_script: row.gotv_script ?? '',
          delivery_script: row.delivery_script ?? '',
        };
      }
    }
    return { name: '', issues: [], script: '', gotv_script: '', delivery_script: '' };
  }

  /** The door script for one turf mode; an unset per-mode script falls back to the canvass one. */
  private scriptForMode(
    mode: TurfMode,
    campaign: { script: string; gotv_script: string; delivery_script: string },
  ): string {
    if (mode === 'gotv') return campaign.gotv_script || campaign.script;
    if (mode === 'delivery') return campaign.delivery_script || campaign.script;
    return campaign.script;
  }

  private async personFirstLast(tenant_id: string, person_id: string): Promise<string> {
    const row = await this.knocks.db
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .executeTakeFirst();
    return [row?.first_name, row?.last_name].filter(Boolean).join(' ') || 'Volunteer';
  }

  /**
   * Residents per household — names, DNC, and the two door-recorded person flags.
   *
   * Still payload-minimized (spec §2): no emails, phones, donations or notes. `last_name`
   * travels separately from the joined `name` so the walk list can fold a shared surname
   * into one line instead of printing it once per resident on a phone-width row.
   */
  private async peopleByHousehold(tenant_id: string, household_ids: string[]): Promise<Map<string, ResidentRow[]>> {
    const map = new Map<string, ResidentRow[]>();
    // Chunked: a turf is normally a few hundred doors, but a list refresh on an unmapped turf can
    // grow one to universe size, and this must degrade to more queries — not a failed statement.
    for (const ids of chunk(household_ids)) {
      const rows = await this.knocks.db
        .selectFrom('persons')
        .select(['id', 'household_id', 'first_name', 'last_name', 'do_not_contact', 'deceased_at', 'senior'])
        .where('tenant_id', '=', tenant_id)
        .where('household_id', 'in', ids)
        .orderBy('id')
        .execute();
      this.collectResidents(map, rows);
    }
    return map;
  }

  private collectResidents(
    map: Map<string, ResidentRow[]>,
    rows: {
      id: unknown;
      household_id: unknown;
      first_name: string | null;
      last_name: string | null;
      do_not_contact: boolean | null;
      deceased_at: Date | null;
      senior: boolean | null;
    }[],
  ): void {
    for (const r of rows) {
      const hid = String(r.household_id);
      const list = map.get(hid) ?? [];
      list.push({
        id: String(r.id),
        name: [r.first_name, r.last_name].filter(Boolean).join(' ') || 'Unnamed resident',
        last_name: r.last_name ?? null,
        dnc: Boolean(r.do_not_contact),
        deceased: r.deceased_at != null,
        senior: r.senior ?? null,
      });
      map.set(hid, list);
    }
  }

  /**
   * Support + turnout as the CRM already knows them, for the people at these doors.
   *
   * Read from `campaign_person_facts` in the TURF's campaign, so a writ-period walk shows
   * the election's read on a voter rather than the office's. Empty map when the turf has
   * no campaign — an unknown context must show "unknown", never another campaign's answer.
   */
  private async priorFactsByPerson(
    tenant_id: string,
    campaign_id: string,
    person_ids: string[],
  ): Promise<Map<string, { support: SupportLevel | null; voting_status: VotingStatus | null }>> {
    const map = new Map<string, { support: SupportLevel | null; voting_status: VotingStatus | null }>();
    if (!campaign_id) return map;
    // Chunked for the same oversized-turf reason as peopleByHousehold.
    for (const ids of chunk(person_ids)) {
      const rows = await this.knocks.db
        .selectFrom('campaign_person_facts')
        .select(['person_id', 'support_level', 'voting_status'])
        .where('tenant_id', '=', tenant_id)
        .where('campaign_id', '=', campaign_id)
        .where('person_id', 'in', ids)
        .execute();
      for (const r of rows) {
        map.set(String(r.person_id), {
          support: isSupportLevel(r.support_level) ? r.support_level : null,
          voting_status: isVotingStatus(r.voting_status) ? r.voting_status : null,
        });
      }
    }
    return map;
  }

  /**
   * Which of these doors already has a yard sign coming.
   *
   * "Open" is the same pair of statuses the Deliveries intake guard uses (`new` |
   * `approved`) — a delivered sign is a sign already in the ground, and the walk list marks
   * that differently from one still owed. Campaign-scoped for the same reason as the facts
   * above: a request raised for the office is not a promise the election campaign made.
   */
  private async yardSignsByHousehold(
    tenant_id: string,
    campaign_id: string,
    household_ids: string[],
  ): Promise<Map<string, CompanionYardSign>> {
    const signs = new Map<string, CompanionYardSign>();
    if (!campaign_id) return signs;
    // Chunked for the same oversized-turf reason as peopleByHousehold. Later rows still win the
    // map slot within each chunk (updated_at ascending), and chunks never share a household, so
    // the per-door answer is unchanged.
    for (const ids of chunk(household_ids)) {
      const rows = await this.knocks.db
        .selectFrom('delivery_requests')
        .select(['household_id', 'status', 'created_at'])
        .where('tenant_id', '=', tenant_id)
        .where('campaign_id', '=', campaign_id)
        // Yard signs only: a flyer request must not render as a sign owed at the door.
        .where('purpose', '=', 'yard_sign')
        .where('household_id', 'in', ids)
        // 'delivered' travels too: a door that already has its sign has to say so, or a
        // canvasser reads an open request off the screen and hands out a second one.
        .where('status', 'in', ['new', 'approved', 'delivered'])
        .orderBy('updated_at', 'asc')
        .execute();
      for (const r of rows) {
        signs.set(String(r.household_id), {
          status: String(r.status) === 'delivered' ? 'delivered' : 'requested',
          requested_at: r.created_at ? new Date(String(r.created_at)).toISOString() : null,
        });
      }
    }
    return signs;
  }

  private toPrefill(s: {
    response: string | null;
    issues: string[];
    wants_volunteer: boolean;
    wants_yard_sign: boolean;
    set_dnc: boolean;
    subscribe: boolean;
  }): CompanionSurveyPrefill {
    return {
      support: isKnockResponse(s.response) ? s.response : null,
      issues: s.issues,
      wants_volunteer: s.wants_volunteer,
      wants_yard_sign: s.wants_yard_sign,
      set_dnc: s.set_dnc,
      subscribe: s.subscribe,
    };
  }

  // ------------------------------------------- Companion settings (staff) ----

  /** The survey vocabulary the Companion shows, from the write campaign. */
  public async getCompanionSettings(
    auth: IAuthKeyPayload,
    campaign_id?: string,
  ): Promise<{
    campaign_id: string;
    campaign_name: string;
    issues: string[];
    script: string;
    gotv_script: string;
    delivery_script: string;
    location_precision: LocationPrecision;
  }> {
    // This is a read, so a caller limited to one campaign gets its settings even when it is
    // archived; resolveForWrite would refuse that.
    const pin = pinnedCampaignId();
    const resolved =
      !campaign_id && pin !== null
        ? pin
        : await this.campaignsRepo.resolveForWrite({ tenant_id: auth.tenant_id, campaign_id });
    const [campaign, precisions] = await Promise.all([
      this.companionCampaign(auth.tenant_id, String(resolved)),
      this.locationPrecisionByCampaign(auth.tenant_id),
    ]);
    return {
      campaign_id: String(resolved),
      campaign_name: campaign.name,
      issues: campaign.issues,
      script: campaign.script,
      gotv_script: campaign.gotv_script,
      delivery_script: campaign.delivery_script,
      location_precision: precisionOf(precisions, String(resolved)),
    };
  }

  public async updateCompanionSettings(auth: IAuthKeyPayload, input: UpdateCompanionSettingsType): Promise<void> {
    const resolved = await this.campaignsRepo.resolveForWrite({
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
    });
    await this.knocks.db
      .updateTable('campaigns')
      .set({
        canvass_issues: input.issues,
        canvass_script: input.script ?? null,
        // Omitted = leave alone (older clients); null = clear, falling back to the canvass script.
        ...(input.gotv_script !== undefined ? { gotv_script: input.gotv_script } : {}),
        ...(input.delivery_script !== undefined ? { delivery_script: input.delivery_script } : {}),
        // Omitted = leave alone, so an older client saving the survey vocabulary can never
        // silently reset a campaign's location privacy choice.
        ...(input.location_precision != null ? { canvass_location_precision: input.location_precision } : {}),
        updatedby_id: auth.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', '=', String(resolved))
      .execute();
    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'update',
      entity: 'campaign',
      entity_id: String(resolved),
      metadata: { action: 'companion_settings', issues: input.issues.length },
    });
  }

  /**
   * The campaign a knock's support reading belongs to: the turf's own context.
   *
   * Inside a transaction, pass it. A query sent without it waits for a second pooled connection
   * while the caller holds the first, and enough of those at once leave none to finish (N-1).
   */
  private async resolveKnockCampaignId(
    tenant_id: string,
    turf_id: string,
    trx?: Transaction<Models>,
  ): Promise<string | null> {
    const turf = await (trx ?? this.knocks.db)
      .selectFrom('turfs')
      .select(['campaign_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', turf_id)
      .executeTakeFirst();
    if (turf?.campaign_id) return String(turf.campaign_id);
    const campaigns = await this.campaignsRepo.getSwitcherList({ tenant_id }, trx);
    const office = campaigns.find((c) => c.kind === 'office');
    return office ? String(office.id) : null;
  }

  // ----------------------------------------------------------- helpers ------

  private displayStatus(
    row: TurfRow,
    attempted: number,
    lastAt: Date | null,
    hasCanvassers: boolean,
  ): TurfDisplayStatus {
    switch (row.status) {
      case 'retired':
        return 'retired';
      case 'draft':
        return 'draft';
      case 'active': {
        if (row.door_count > 0 && attempted >= row.door_count) return 'complete';
        if (lastAt && Date.now() - lastAt.getTime() <= IN_FIELD_WINDOW_MS) return 'in_field';
        // Volunteers can be removed from the roster one at a time, so an 'active'
        // turf can end up with nobody on it. Reading that back as "assigned" would
        // claim someone is walking it. Derive the truth from the roster instead of
        // writing turfs.status on every removal.
        return hasCanvassers ? 'assigned' : 'draft';
      }
      default: {
        // Any unexpected stored status is treated as assigned rather than thrown,
        // so a future lifecycle value never breaks the whole list.
        return 'assigned';
      }
    }
  }

  /**
   * The boundary map a cut started right now would use.
   *
   * `previewCut` has no campaign in its input, so it resolves the same campaign the cut will:
   * the caller's own when they are limited to one, else the workspace's office context (null here).
   * A workspace with no office campaign has nothing to cut for either, so the resolver's own
   * fallback (no map, purely geographic clustering) is the honest preview.
   */
  private async turfBoundaryForCut(auth: IAuthKeyPayload): Promise<TurfBoundaryContext> {
    return resolveTurfBoundary(this.turfsRepo().db, {
      tenant_id: auth.tenant_id,
      campaign_id: pinnedCampaignId(),
    });
  }

  private async resolveUniverseDoors(
    auth: IAuthKeyPayload,
    listId: string | null,
    boundarySetId: string | null,
  ): Promise<DoorPoint[]> {
    const householdIds = await this.resolveUniverseHouseholdIds(auth, listId);
    return this.turfsRepo().getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: householdIds,
      boundary_set_id: boundarySetId,
    });
  }

  /**
   * Reuse Lists' getCurrentMembers (Wave 1C) — never re-derive membership.
   * A null list is the "Everyone" universe: every located household in the
   * workspace, no list row at all.
   */
  private async resolveUniverseHouseholdIds(auth: IAuthKeyPayload, listId: string | null): Promise<string[]> {
    if (listId == null) return this.turfsRepo().getLocatedHouseholdIds(auth.tenant_id);
    const members = await this.lists.getCurrentMembers(auth, listId);
    if (members.object === 'households') return members.ids;
    // A people list → map to their distinct households.
    return this.turfsRepo().getHouseholdIdsForPersons({ tenant_id: auth.tenant_id, person_ids: members.ids });
  }

  /**
   * List members that have a position and fall in the same area as this turf. Whether another turf
   * already holds them, and how many of them this turf may take, is decided by `doorsToAdd`.
   *
   * The comparison is made against the turf's OWN boundary map, not the campaign's current one.
   * A turf cut last month against the outgoing riding map must keep growing along that map's
   * lines; re-deriving the map here would silently start adding doors from a different set of
   * areas to a turf a volunteer is already walking.
   *
   * One name comparison serves every stored state, because the doors are resolved against the
   * turf's own map first:
   *
   * - set + name: a door matches when it resolves to the same named area of that map.
   * - set, no name: doors are resolved against that map, so a null area name means the door is
   *   genuinely outside every area of it — exactly the doors this turf was cut from. Without the
   *   stored set, these doors would be resolved against nothing, every candidate would read as
   *   null, and this turf would swallow doors that belong inside named areas.
   * - neither: no map applies, every door resolves to null, and any household matches. The
   *   distance limit in `selectDoorsForRefresh` is what keeps such a turf to its own streets.
   *
   * (The fourth state, a name with no set, never reaches here: `refreshFromList` skips the
   * add phase for it, because the name can no longer be resolved against anything.)
   */
  private async locatedDoorsInTurfArea(
    auth: IAuthKeyPayload,
    turf: { boundary_set_id: string | null; boundary_name: string | null },
    members: Set<string>,
  ): Promise<DoorPoint[]> {
    if (members.size === 0) return [];
    const geo = await this.turfsRepo().getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: [...members],
      boundary_set_id: turf.boundary_set_id,
    });
    // Only located doors join a turf — the same rule the cutter applies. Without this, a door
    // with no coordinates reads as boundaryName null and would slip into a no-map or
    // outside-every-area turf, putting a pinless door on a canvasser's walk map. It joins on a
    // later refresh once geocoding places it.
    return geo.filter((d) => d.lat != null && d.lng != null && d.boundaryName === turf.boundary_name);
  }

  private formatAddress(d: {
    street_num: string | null;
    street1: string | null;
    apt?: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
  }): string {
    const line = [d.street_num, d.street1].filter(Boolean).join(' ');
    // The unit goes second, where a courier and a canvasser both look for it. Bare digits
    // get "Unit" in front so "302" can't read as part of the street number.
    const apt = d.apt?.trim();
    const unit = apt ? (/^[\d\s-]+$/.test(apt) ? `Unit ${apt}` : apt) : null;
    const tail = [d.city, d.state, d.zip].filter(Boolean).join(', ');
    return [line, unit, tail].filter(Boolean).join(', ') || 'Address unavailable';
  }
}

/** Key knock events the way shifts attribute them: turf + normalized canvasser name. */
function knockEventKey(turf_id: string, name: string | null): string {
  return `${turf_id}|${(name ?? '').trim().toLowerCase()}`;
}

function groupKnockEvents(events: LiveKnockEvent[]): Map<string, LiveKnockEvent[]> {
  const map = new Map<string, LiveKnockEvent[]>();
  for (const e of events) {
    const key = knockEventKey(e.turf_id, e.canvasser_name);
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  }
  return map;
}

interface ShiftWork {
  households: Set<string>;
  conversations: number;
  support_ids: number;
  times: Date[];
}

/**
 * The knocks that belong to one shift: same turf, same canvasser name, inside the shift's
 * window. Name-keyed because `turf_knocks` carries a name, not a volunteer id — the same
 * attribution the turf detail page and field report use.
 */
function shiftWorkOf(shift: ShiftRow, grouped: Map<string, LiveKnockEvent[]>, now: Date): ShiftWork {
  const end = shift.ended_at ?? now;
  const work: ShiftWork = { households: new Set(), conversations: 0, support_ids: 0, times: [] };
  for (const e of grouped.get(knockEventKey(shift.turf_id, shift.canvasser_name)) ?? []) {
    if (e.knocked_at < shift.started_at || e.knocked_at > end) continue;
    work.households.add(e.household_id);
    if (e.conversation) work.conversations++;
    if (e.support_id) work.support_ids++;
    work.times.push(e.knocked_at);
  }
  return work;
}

function precisionOf(map: Map<string, LocationPrecision>, campaign_id: string | null): LocationPrecision {
  return (campaign_id != null ? map.get(campaign_id) : undefined) ?? 'street';
}

/**
 * Convex hull (Andrew's monotone chain) of a set of lat/lng points — the honest
 * outer boundary of a turf's doors, used for the dashed coverage outline. Runs in
 * O(n log n); returns the input unchanged when there are fewer than three points.
 */
function convexHull(points: LatLng[]): LatLng[] {
  if (points.length < MIN_HULL_POINTS) return points;
  const pts = [...points].sort((a, b) => a.lng - b.lng || a.lat - b.lat);
  const cross = (o: LatLng, a: LatLng, b: LatLng): number =>
    (a.lng - o.lng) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lng - o.lng);

  // One monotone-chain half; the caller feeds the points forwards then reversed.
  const half = (seq: LatLng[]): LatLng[] => {
    const acc: LatLng[] = [];
    for (const p of seq) {
      let a = acc[acc.length - 2];
      let b = acc[acc.length - 1];
      while (a && b && cross(a, b, p) <= 0) {
        acc.pop();
        a = acc[acc.length - 2];
        b = acc[acc.length - 1];
      }
      acc.push(p);
    }
    acc.pop(); // drop the shared endpoint
    return acc;
  };

  return half(pts).concat(half([...pts].reverse()));
}
