import { DestroyRef, Injectable, computed, effect, inject, signal } from '@angular/core';

import type {
  CompanionDoorOutcome,
  CompanionHousehold,
  CompanionOpAck,
  CompanionOpType,
  CompanionPersonResult,
  CompanionSegmentClaim,
  CompanionTurfChoices,
  CompanionTurfPayload,
  KnockResponse,
  TurfMode,
} from '@common';
import { COMPANION_OPS_MAX_PER_BATCH, CompanionOpObj, LOCATION_PING_INTERVAL_MS } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { CompanionSessionService } from '../gate/companion-api';
import {
  RESULTS_TIMEOUT_MS,
  SIGN_OFF_TIMEOUT_MS,
  isRetryableStatus,
  request,
  retryDelayMs,
  type Reply,
} from '../offline/request';
import {
  deleteTurfCopy,
  fingerprint,
  isTurfPayload,
  isTurfTooOld,
  purgeTurfCopy,
  readTurfCopy,
  saveTurfCopy,
  type TurfCopyOwner,
} from '../offline/turf-copy';
import { GeoPosition } from './geo-position';
import {
  applyLocalOps,
  deriveSegments,
  deriveSideBreakdown,
  deriveWalkEntries,
  entryRemaining,
  isAttempted,
  isTempPersonId,
  matchesSide,
  meStats,
  nextDoor,
  opPersonId,
  orderEntriesForWalk,
  segmentKeyOf,
  unitsOf,
  type CanvassSegment,
  type LocalOp,
  type SideBreakdown,
  type SideFilter,
  type StreetSide,
  type WalkEntry,
} from './canvass-derive';

/**
 * The canvass companion's signals store (COMPANION-APPS-PLAN.md §6). Provided
 * by the page component (NOT root) so its state lives and dies with /t/:token.
 *
 * The invariant: the server payload is never mutated. Every action becomes an
 * op in `localOps`, and the visible households are a computed replay of those
 * ops over the payload (`applyLocalOps`) — "derived, never stored". The queue
 * (ops not yet acked) persists to localStorage so an offline shift survives a
 * reload, and drains through idempotent POSTs — one turf at a time, each turf's
 * results in the order they were recorded.
 *
 * Two separate things are kept on the phone. The turf itself (names, addresses) is one copy that
 * `turf-copy.ts` deletes with the shift, the session, or after 24 hours. Unsent results are the
 * queue and the held list here, and nothing but the server or the volunteer removes them.
 */

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error';

/** Client-side view state — nothing beyond the token is routable (spec §5). */
export type CanvassView =
  | { kind: 'landing' }
  | { kind: 'list' }
  | { kind: 'map' }
  | { kind: 'me' }
  /** Choose which turf to walk: the ones they are on, plus claimable ones if allowed. */
  | { kind: 'picker' }
  /** The units inside one apartment building, opened from its folded walk-list row. */
  | { kind: 'building'; building_key: string }
  | { kind: 'household'; household_id: string }
  | { kind: 'survey'; household_id: string; person_id: string | null };

/** A locally recorded op plus its human queue label ("Alice Door · 218 Alder St"). */
export interface QueuedOp extends LocalOp {
  label: string;
  /**
   * The turf this op was recorded on.
   *
   * A volunteer can switch turfs mid-shift while results are still queued offline.
   * Without stamping the turf here, a queue recorded on Maple would drain against
   * whatever turf happens to be open when the connection returns — and the server
   * would reject every op as "not part of this turf". Stamped, each batch goes back
   * to where it came from. Optional so a queue persisted by an older build still loads.
   */
  turf_id?: string;
  /**
   * Who recorded it: the name results save under, and the device session (a fingerprint).
   *
   * Unsent results outlive the shift, so the next person to sign in on a shared phone can find
   * somebody else's. Sending those would save them under the wrong name, and listing them would
   * show residents from a turf that person may not be on. Absent on entries from older builds.
   */
  by?: string;
  session?: string;
}

/**
 * A recorded result that came back off the queue without reaching the server, kept
 * where the volunteer can see it.
 *
 * Two things land here, and neither may be deleted behind the volunteer's back:
 * a result the server REFUSED (which is reachable from ordinary validation — the turf's
 * household list can change while a phone is offline), and a result whose person can
 * never be identified, because the `person_create` it depends on was acknowledged
 * without an id. Silently dropping either destroys work somebody did at a door.
 */
export interface BlockedOp {
  entry: QueuedOp;
  /** A plain sentence the volunteer reads. Server wording when the server had some. */
  reason: string;
  /**
   * Whether sending it again could work.
   *
   * A refusal often stops applying (the organizer refreshes the turf's doors and the
   * household is in it again), so those are offered a retry. A result whose person id
   * is unrecoverable is not — re-sending it would fail identically forever, and saying
   * "try again" about something that cannot succeed is worse than saying nothing.
   */
  retryable: boolean;
}

/** Everything the survey view collects; maps 1:1 onto the survey op payload. */
export interface SurveyDraft {
  support: KnockResponse | null;
  issues: string[];
  wants_volunteer: boolean;
  wants_yard_sign: boolean;
  /** "…and I gave them one just now" — only sent alongside wants_yard_sign. */
  yard_sign_delivered: boolean;
  set_dnc: boolean;
  senior: boolean;
  contact_phone: string | null;
  contact_email: string | null;
  subscribe: boolean;
  notes: string | null;
}

interface LastAction {
  op_id: string;
  type: CompanionOpType['type'];
  household_id: string;
}

/**
 * The offline queue, keyed per DEVICE rather than per link.
 *
 * It used to hang off the capability token, which was fine while a token was the only
 * way in. It no longer is: a volunteer can arrive on `/t/:token` in the morning and on
 * `/canvass` (session-first, after joining by QR) in the afternoon, and a per-token key
 * would strand the morning's unsynced results under a key nothing reads again. Every op
 * already carries the turf it belongs to, so one queue per device is both correct and
 * simpler.
 */
const QUEUE_KEY = 'pc-canvass-queue';
/** Pre-2026-07-28 per-token keys, adopted once so a deploy never eats an offline shift. */
const LEGACY_QUEUE_KEY_PREFIX = 'pc-canvass-queue:';
/**
 * Results that came off the queue without syncing. Persisted like the queue, because a
 * reload must not be the thing that finally destroys work the app already told the
 * volunteer it was holding for them.
 */
const BLOCKED_KEY = 'pc-canvass-blocked';
/**
 * Which browser tab may write to storage: the one that opened the app last.
 *
 * Every tab keeps the whole queue in memory and writes the whole queue, so two tabs writing in
 * turn would erase each other's results. Holding one writer is simpler than merging.
 */
const TAB_KEY = 'pc-canvass-tab';
/**
 * The server forgets which results it has already saved after 60 days
 * (COMPANION_OPS_RETENTION_DAYS). A result whose answer was lost could be saved twice if it were
 * sent after that, so older ones are held for the volunteer instead.
 */
const MAX_SEND_AGE_MS = 50 * 24 * 60 * 60 * 1000;
const TOO_OLD_REASON =
  'This result is more than 50 days old, so pplCRM cannot check whether it already has it. Tell your organizer what you recorded.';
const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;
const LOAD_FAILED = 'Could not load your turf. Check your connection and try again.';
const TURF_LOST = 'You are not on this turf any more. Choose another turf, or ask your organizer.';
const TURF_TOO_OLD = 'The copy of your turf on this phone is more than 24 hours old. Connect to load it again.';
/** What a result says when the person it was recorded against can never be identified. */
const UNRESOLVABLE_REASON =
  'The person was saved, but we couldn’t match this result to them. Refresh the turf and record the result again.';
/**
 * What a held result says when the server refused its whole turf and gave no usable reason of
 * its own (a 404 from something in front of the API, say).
 */
const TURF_REFUSED_REASON =
  'pplCRM did not accept results for this turf. Ask your organizer whether you are still on it, then try again.';
/** What a held result says when the server refused the request that carried only that result. */
const RESULT_REFUSED_REASON = 'pplCRM could not accept this result as it was recorded.';
/**
 * Queue entries written before ops carried their turf have no `turf_id`; they travel as one
 * group, to whichever turf is open. A real turf id is never the empty string.
 */
const NO_TURF_KEY = '';

function turfKeyOf(entry: QueuedOp): string {
  return entry.turf_id ?? NO_TURF_KEY;
}

/**
 * What the phone should do about the HTTP status of one results POST.
 *
 * - `accepted`: the body carries one ack per op.
 * - `session`: 401/403 — the device session is dead or not approved; back through the gate.
 * - `body`: 400/413/422 — the server refused THIS request body (unreadable, or too large).
 *   Something in the batch is the cause, so the batch is narrowed until the op is found.
 * - `turf`: every other 4xx (404 "not on this turf" above all, 410, 409…) — the answer is about
 *   the turf, and would be the same for any op sent to it. Its results are set aside.
 * - `busy`: 429 — the per-device rate limit. Other turfs would get the same answer right now.
 * - `retry`: 408, every 5xx, and anything else that is not a success (status 0, a redirect) —
 *   nothing says the results are wrong, so they stay queued for the next sync.
 */
export type ResultsVerdict = 'accepted' | 'session' | 'body' | 'turf' | 'busy' | 'retry';

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_REQUEST_TIMEOUT = 408;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_UNPROCESSABLE_CONTENT = 422;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_CLIENT_ERROR_MIN = 400;
const HTTP_CLIENT_ERROR_MAX = 499;
/** Bad request, payload too large, unprocessable content: all three are about the body sent. */
const BODY_REFUSED_STATUSES: ReadonlySet<number> = new Set([
  HTTP_BAD_REQUEST,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_UNPROCESSABLE_CONTENT,
]);

export function classifyResultsResponse(res: { ok: boolean; status: number }): ResultsVerdict {
  if (res.ok) return 'accepted';
  const status = res.status;
  if (status === HTTP_UNAUTHORIZED || status === HTTP_FORBIDDEN) return 'session';
  if (status === HTTP_REQUEST_TIMEOUT) return 'retry';
  if (status === HTTP_TOO_MANY_REQUESTS) return 'busy';
  if (BODY_REFUSED_STATUSES.has(status)) return 'body';
  if (status >= HTTP_CLIENT_ERROR_MIN && status <= HTTP_CLIENT_ERROR_MAX) return 'turf';
  return 'retry';
}

/** How one turf's share of a sync pass ended. */
type TurfDrain =
  /** Nothing sendable is left for the turf: acked, or set aside for the volunteer. */
  | 'drained'
  /** Its results stay queued; the rest of the pass carries on without it. */
  | 'deferred'
  /** Its results stay queued, and the pass stops — the answer applies to the whole device. */
  | 'stop'
  /** The session was refused; the store has already sent the volunteer back to the gate. */
  | 'session';

/**
 * Doors THIS device logged this shift.
 *
 * Kept separately from the queue because the queue empties as results sync, while
 * "what you personally did today" must survive syncing. It matters now that several
 * volunteers can walk one turf at once: the turf payload carries everyone's knocks,
 * so turf-wide totals would otherwise be shown back to one volunteer as their own.
 */
const MY_DOORS_KEY_PREFIX = 'pc-canvass-mydoors:';

/**
 * A stand-in real id, used only to validate a stored op that carries a temp one.
 *
 * `CompanionOpObj` requires every person id to be a database id, which is right for the
 * wire — the server must never be handed a `tmp-…` placeholder. But the phone's own
 * persisted queue is full of them for as long as it is offline, so validating stored
 * entries against the wire schema unchanged deleted, on every reload, exactly the results
 * recorded for somebody added at a door. Masking the placeholder for the length of the
 * check keeps the rest of the shared validation and loses nothing else.
 */
const TEMP_ID_MASK = '0';

function maskTempPersonId(op: unknown): unknown {
  if (op == null || typeof op !== 'object') return op;
  const payload = (op as { payload?: unknown }).payload;
  if (payload == null || typeof payload !== 'object') return op;
  const personId = (payload as { person_id?: unknown }).person_id;
  if (typeof personId !== 'string' || !isTempPersonId(personId)) return op;
  return { ...op, payload: { ...payload, person_id: TEMP_ID_MASK } };
}

/**
 * Validation failures that say a value is the right KIND of thing but outside what the server
 * accepts: a note past the length limit, an email the server's rule refuses, an id that is not
 * a number. Every other failure (a wrong type, an unknown op type, a missing field) means the
 * stored entry is not an op this app could have written, or can safely render.
 */
const CONTENT_ONLY_ISSUE_CODES: ReadonlySet<string> = new Set(['too_big', 'too_small', 'invalid_format', 'custom']);

/**
 * Whether a stored value is an op this phone can keep and show.
 *
 * Stricter than "is an object", looser than the wire schema — on purpose. An op whose content
 * the server will refuse is still something a volunteer recorded: it has to stay on the phone
 * until the server accepts it or refuses it BY NAME (a `rejected` ack, which lands it in the
 * held list with a reason). Checking stored entries against the wire schema unchanged meant a
 * reload was what removed such a result, with nothing shown to anyone.
 */
function isStorableOp(op: unknown): op is CompanionOpType {
  const parsed = CompanionOpObj.safeParse(maskTempPersonId(op));
  return parsed.success || parsed.error.issues.every((issue) => CONTENT_ONLY_ISSUE_CODES.has(issue.code));
}

function isQueuedOp(value: unknown): value is QueuedOp {
  if (value == null || typeof value !== 'object') return false;
  const candidate = value as { [K in keyof QueuedOp]?: unknown };
  if (typeof candidate.label !== 'string') return false;
  if (candidate.temp_person_id !== undefined && typeof candidate.temp_person_id !== 'string') return false;
  if (candidate.turf_id !== undefined && typeof candidate.turf_id !== 'string') return false;
  if (candidate.by !== undefined && typeof candidate.by !== 'string') return false;
  if (candidate.session !== undefined && typeof candidate.session !== 'string') return false;
  return isStorableOp(candidate.op);
}

function isBlockedOp(value: unknown): value is BlockedOp {
  if (value == null || typeof value !== 'object') return false;
  const candidate = value as { entry?: unknown; reason?: unknown; retryable?: unknown };
  if (typeof candidate.reason !== 'string') return false;
  if (typeof candidate.retryable !== 'boolean') return false;
  return isQueuedOp(candidate.entry);
}

/** The entries stored under a key that pass `guard`. Never throws. */
function readStoredList<T>(key: string, guard: (value: unknown) => value is T): T[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(guard) : [];
  } catch {
    // Corrupt or blocked storage — start empty rather than crash.
    return [];
  }
}

function tryStore(key: string, entries: readonly unknown[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

@Injectable()
export class CanvassStore {
  private readonly alerts = inject(AlertService);
  private readonly session = inject(CompanionSessionService);
  private readonly geo = inject(GeoPosition);

  /** The server turf payload — never mutated after load. */
  public readonly payload = signal<CompanionTurfPayload | null>(null);
  /** Ops not yet acked by the server; persisted to localStorage. */
  public readonly queue = signal<QueuedOp[]>([]);
  /**
   * Results that left the queue without syncing, held for the volunteer to retry or
   * discard. Never emptied by the app on its own — see `BlockedOp`.
   */
  public readonly blocked = signal<BlockedOp[]>([]);
  public readonly syncStatus = signal<SyncStatus>('idle');
  public readonly lastSyncedAt = signal<Date | null>(null);
  /** Volunteer chose to hold the queue; flush waits for toggle-off or "Sync now". */
  public readonly workOffline = signal(false);
  /**
   * Whether the last thing we know says there is a connection. Every request updates it; the
   * browser's online/offline events only give an early hint, because they miss a weak signal.
   */
  public readonly online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  /** Unsent results another volunteer recorded on this phone. Counted, never listed or sent. */
  public readonly othersWaiting = computed(() => this.othersQueue().length + this.othersBlocked().length);
  /** The browser refused to store the unsent results: they exist only while this page is open. */
  public readonly resultsNotSaved = signal(false);
  /** The browser refused to store the turf: the app cannot be reloaded with no signal. */
  public readonly turfNotSaved = signal(false);
  /** The app was opened in a newer tab, which now owns the stored results. */
  public readonly openElsewhere = signal(false);
  /** The volunteer ended the shift; nothing is loaded and the phone is signed out. */
  public readonly shiftEnded = signal(false);
  /** 401/403 from a data call — the page sends the user back through the gate. */
  public readonly sessionExpired = signal(false);
  public readonly loadError = signal<string | null>(null);
  public readonly view = signal<CanvassView>({ kind: 'landing' });
  /**
   * Which street the walk list and map are scoped to; null = the whole turf.
   *
   * Lives here rather than in the list component so the list and the map can never show
   * different scopes, and so switching tabs doesn't silently widen it back out.
   */
  public readonly segmentKey = signal<string | null>(null);
  /**
   * Which house-number side of the scoped street is in view; 'both' = no narrowing.
   *
   * Volunteers walk one side of a street at a time, so this is the working set within the
   * street the same way the street is the working set within the turf. Lives here for the
   * same reason `segmentKey` does — the list and the map must never show different doors.
   * Resets with the street and with the turf; only offered when `sideBreakdown` says the
   * street actually splits into two walkable sides.
   */
  public readonly sideFilter = signal<SideFilter>('both');
  /**
   * Which colouring the map tab shows: 'walk' (visit status, the default — the
   * walker's question is "where next", not "how are we polling") or 'results'
   * (the stance colours the walk-list rows use). Lives here so it survives tab
   * switches; resets with the turf, like the street scope.
   */
  public readonly mapMode = signal<'walk' | 'results'>('walk');
  /** When the server payload was last pulled. Drives "Updated just now". */
  public readonly lastRefreshedAt = signal<Date | null>(null);
  /** A refresh is in flight — distinct from the initial load, which blanks the screen. */
  public readonly refreshing = signal(false);
  /**
   * A turf is open and this device is actively broadcasting its position (spec: the
   * volunteer must see a persistent indicator for the whole open shift). Honest by
   * construction: `GeoPosition.stop()` resets its state, so this can never claim
   * sharing after `endShift()`.
   */
  public readonly locationSharing = computed(() => this.payload() != null && this.geo.state() === 'ready');

  /** All ops recorded this session (queued + acked) — the optimistic overlay source. */
  private readonly localOps = signal<QueuedOp[]>([]);
  private readonly lastAction = signal<LastAction | null>(null);
  /** Household ids this device recorded something for this shift; survives syncing. */
  private readonly myDoorIds = signal<ReadonlySet<string>>(new Set<string>());
  /**
   * Op ids of the POST batch currently in flight. They are still in `queue`
   * (only an ack removes them), but the server may already have applied them,
   * so treating them as revocable would silently diverge from the server.
   */
  private readonly inFlightOpIds = signal<ReadonlySet<string>>(new Set<string>());
  /**
   * Ops being live-edited on an open survey screen. The screen saves on every tap, but a
   * survey op that reaches the server becomes an append-only knock row — synced per tap,
   * one doorstep conversation would land as a dozen knocks. So the draft op sits on the
   * queue (persisted, like everything else) while every sync pass skips it, each further
   * tap rewrites it in place, and closing the screen releases it to travel once, final.
   */
  private readonly heldOpIds = signal<ReadonlySet<string>>(new Set<string>());

  /** Server payload with the local overlay replayed on top — the one source the views read. */
  public readonly households = computed<CompanionHousehold[]>(() => {
    const payload = this.payload();
    return payload ? applyLocalOps(payload.households, this.localOps()) : [];
  });
  /** Every street in this turf, in walk order, with its own progress. */
  public readonly segments = computed<CanvassSegment[]>(() => deriveSegments(this.households()));
  /**
   * The doors currently in scope — the whole turf, or one street.
   *
   * A scope naming a street that no longer exists (the turf was refreshed from its list
   * and that street dropped out) falls back to the whole turf rather than showing an
   * empty list: the volunteer did nothing wrong and an empty screen would not say so.
   */
  private readonly streetScopedHouseholds = computed<CompanionHousehold[]>(() => {
    const key = this.segmentKey();
    if (key == null) return this.households();
    const matching = this.households().filter((h) => segmentKeyOf(h) === key);
    return matching.length > 0 ? matching : this.households();
  });
  /**
   * Whether the street in view splits into two walkable sides, and how many doors each
   * side holds. Computed BEFORE the side filter applies — the control's counts describe
   * what picking each side would show, not what is already shown.
   */
  public readonly sideBreakdown = computed<SideBreakdown>(() => deriveSideBreakdown(this.streetScopedHouseholds()));
  public readonly scopedHouseholds = computed<CompanionHousehold[]>(() => {
    const base = this.streetScopedHouseholds();
    const side = this.sideFilter();
    // A side chosen on a street that no longer supports one (a refresh changed the doors)
    // goes inert rather than hiding doors behind a control that is no longer on screen.
    if (side === 'both' || !this.sideBreakdown().available) return base;
    return base.filter((h) => matchesSide(h, side));
  });
  /** The side actually narrowing the view — null when on 'both' or the control is hidden. */
  public readonly activeSide = computed<StreetSide | null>(() => {
    const side = this.sideFilter();
    return side !== 'both' && this.sideBreakdown().available ? side : null;
  });
  /**
   * The opposite side of the scoped street, when a side is in view and the other one still
   * has unattempted doors — the "you're done here, cross the street" affordance. Both the
   * list and the map offer it in place of "pick the next street", which would send a
   * volunteer to another street while work remains on the one they are standing on.
   */
  public readonly crossSide = computed<StreetSide | null>(() => {
    const side = this.activeSide();
    if (side == null) return null;
    const other: StreetSide = side === 'odd' ? 'even' : 'odd';
    const hasWork = this.streetScopedHouseholds().some((h) => matchesSide(h, other) && !isAttempted(h));
    return hasWork ? other : null;
  });
  /** The scoped street, or null when the whole turf is in view. */
  public readonly activeSegment = computed<CanvassSegment | null>(() => {
    const key = this.segmentKey();
    return key == null ? null : (this.segments().find((s) => s.key === key) ?? null);
  });
  /**
   * Who else is on which street, keyed by street.
   *
   * Purely informational: nothing in this store consults it before recording anything. It
   * exists so a group splitting one turf can see how it has been split instead of finding
   * out at a door somebody already knocked. Own claims are dropped — the picker already
   * shows which street you are on, and "Showing · You're here" says the same thing twice.
   */
  public readonly claimsByStreet = computed<Map<string, CompanionSegmentClaim[]>>(() => {
    const out = new Map<string, CompanionSegmentClaim[]>();
    for (const claim of this.payload()?.segment_claims ?? []) {
      if (claim.mine) continue;
      const existing = out.get(claim.street_key);
      if (existing) existing.push(claim);
      else out.set(claim.street_key, [claim]);
    }
    return out;
  });
  /**
   * The rows the walk list actually renders: single doors, and apartment buildings folded
   * back into the address their units share. Scoped like everything else on this screen,
   * and in the suggested walking order — up one side of the street, back down the other.
   */
  public readonly walkEntries = computed<WalkEntry[]>(() =>
    orderEntriesForWalk(deriveWalkEntries(this.scopedHouseholds())),
  );
  /**
   * Each row's position in the walking order, 1-based. The list's number circles and the
   * map's pin labels both read this, so a door is never "3" in one place and "7" in the
   * other. Stable for the shift: finishing a door does not renumber the rest.
   */
  public readonly walkSeqByKey = computed<Map<string, number>>(
    () => new Map(this.walkEntries().map((entry, i) => [entry.key, i + 1])),
  );
  /**
   * What this outing is for — decides the door screen, the quick actions, and the words.
   * A payload from before turfs had modes carries none and reads as a plain canvass.
   */
  public readonly mode = computed<TurfMode>(() => this.payload()?.mode ?? 'canvass');
  /** walk = the street-grouped list; drive = the flat ordered stop list with navigation. */
  public readonly travel = computed<'walk' | 'drive'>(() => this.payload()?.travel ?? 'walk');
  /** Turf-wide stats — these include every canvasser's work, not just this device's. */
  public readonly stats = computed(() => meStats(this.households()));
  /** Doors this volunteer logged on this device this shift. */
  public readonly myDoorCount = computed(() => this.myDoorIds().size);
  /** Everything recorded on this phone that is not in pplCRM yet — queued or held. */
  public readonly unsyncedCount = computed(() => this.queue().length + this.blocked().length);
  /**
   * The first row in the walking order that still has work behind it. Scoped, so
   * narrowing to a street moves the ring to the next door ON that street.
   */
  private readonly nextEntry = computed<WalkEntry | null>(() => this.walkEntries().find(entryRemaining) ?? null);
  /** The next open door: the first remaining stop in the walking order. */
  public readonly nextDoorId = computed<string | null>(() => {
    const entry = this.nextEntry();
    if (!entry) return null;
    if (entry.kind === 'door') return entry.household.id;
    return entry.units.find((u) => !isAttempted(u))?.id ?? null;
  });
  /**
   * The walk-list row holding the next open door — a building when that door is a unit
   * inside one, so the ring lands on the row the volunteer can actually see and tap.
   */
  public readonly nextEntryKey = computed<string | null>(() => this.nextEntry()?.key ?? null);
  /**
   * Undo is offered for door outcomes (inverse op) or while the op is still
   * queued AND not in the in-flight batch — mid-flight the server may already
   * have applied it, so it only becomes final again once the batch acks.
   */
  public readonly canUndo = computed<boolean>(() => {
    const action = this.lastAction();
    if (!action) return false;
    if (action.type === 'door_outcome') return true;
    if (this.inFlightOpIds().has(action.op_id)) return false;
    return this.queue().some((entry) => entry.op.op_id === action.op_id);
  });

  private readonly othersQueue = signal<QueuedOp[]>([]);
  private readonly othersBlocked = signal<BlockedOp[]>([]);
  private readonly tabId = crypto.randomUUID();
  private flushing = false;
  private token = '';
  /** Storage is read once; from then on this tab's memory is the truth. */
  private restored = false;
  /** Goes up whenever the open turf is let go, so an answer still on its way is ignored. */
  private epoch = 0;
  /** Set while the turf could not be opened for lack of a connection: how to try again. */
  private reopen: (() => Promise<void>) | null = null;
  /** Whose results these are, as the server names them. Null until a turf has been opened. */
  private volunteerName: string | null = null;
  private readonly notStoredKeys = new Set<string>();
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The turf whose permission-denied verdict was already reported — once per turf, not per minute. */
  private deniedReportedForTurf: string | null = null;
  /** The turf that already got its arrival ping, so opening a turf shows up within seconds. */
  private immediatePingTurf: string | null = null;

  constructor() {
    const onOnline = (): void => {
      this.online.set(true);
      this.failures = 0;
      void this.reconnect();
    };
    const onOffline = (): void => {
      this.online.set(false);
      if (this.queue().length > 0) this.syncStatus.set('offline');
    };
    // A phone in a pocket runs no timers, so catch up when the volunteer looks at it again.
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible' || !this.mayWork()) return;
      this.checkAge();
      if (this.online() && this.queue().length === 0) return;
      this.failures = 0;
      void this.reconnect();
    };
    // Fires in the other tabs when one of them takes over.
    const onStorage = (): void => void this.mayWork();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);

    // The location broadcast (Live tab): one POST a minute while a turf is open. Lives in
    // the store — not the walk-list component — so switching to the Map or Me tab doesn't
    // silently stop the trail the volunteer has been told is being shared.
    const pingTimer = setInterval(() => {
      this.checkAge();
      void this.sendLocationPing();
    }, LOCATION_PING_INTERVAL_MS);

    // Arrival ping: the first usable fix (or a denial verdict) after a turf opens is sent
    // straight away, so the organizer sees the volunteer within one board poll rather
    // than a minute later.
    effect(() => {
      const turfId = this.payload()?.turf_id ?? null;
      const state = this.geo.state();
      if (turfId == null) {
        this.immediatePingTurf = null;
        return;
      }
      if ((state !== 'ready' && state !== 'denied') || this.immediatePingTurf === turfId) return;
      this.immediatePingTurf = turfId;
      void this.sendLocationPing();
    });

    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(pingTimer);
      this.stopRetrying();
      this.epoch++;
    });
  }

  // ------------------------------------------------------------------ load --

  /**
   * Open the turf of a link. `quiet` is an automatic repeat: the error stays on screen until it
   * succeeds, instead of changing to a spinner every few seconds.
   */
  public async load(token: string, quiet = false): Promise<void> {
    this.token = token;
    this.start(quiet);
    this.reopen = null;
    if (!this.online() && this.openCopy()) {
      await this.refresh(true);
      return;
    }
    const epoch = this.epoch;
    const reply = await this.send(`/api/canvass/t/${encodeURIComponent(token)}`);
    if (epoch !== this.epoch) return;
    if (reply?.ok && isTurfPayload(reply.body)) {
      this.openTurf(reply.body, new Date());
      this.saveCopy();
      void this.flush();
      return;
    }
    if (this.refused(reply)) return;
    if (this.isLost(reply)) {
      this.closeTurf(TURF_LOST);
      return;
    }
    this.openFailed(reply, LOAD_FAILED, () => this.load(token, true));
  }

  /** Whether the stored turf can be opened now. Called by the gate when the server is unreachable. */
  public canOpenOffline(token: string | null, turfId: string | null): boolean {
    this.token = token ?? '';
    const owner = this.copyOwner();
    if (owner == null || readTurfCopy(owner, turfId) == null) return false;
    this.online.set(false);
    return true;
  }

  /** How many results are stored on this phone, whoever recorded them. For the screens before a turf opens. */
  public storedResultCount(): number {
    return readStoredList(QUEUE_KEY, isQueuedOp).length + readStoredList(BLOCKED_KEY, isBlockedOp).length;
  }

  /**
   * Re-pull the current turf without disturbing anything local.
   *
   * With several volunteers on one turf, a payload that never refreshes means two people
   * knock the same door — the app would be actively hiding the fact that someone else
   * already did it. Only the SERVER payload is replaced; `localOps` replay on top
   * unchanged, so nothing queued or optimistic is lost, and re-applying an op the server
   * already has is a no-op.
   *
   * Silent on failure by design: this runs on a timer, and a poll that missed on one
   * tick is not something to interrupt a volunteer at a doorstep about. The narrated
   * "Updated …" timestamp is what tells them how fresh the numbers are. The exception is an
   * answer that the volunteer is not on the turf any more: then the turf is closed.
   *
   * `force` tries even when the last attempt found no connection: a tap, or a planned retry.
   */
  public async refresh(force = false): Promise<void> {
    const turfId = this.payload()?.turf_id;
    if (!turfId || this.refreshing() || !this.mayWork()) return;
    if (!force && !this.online()) return;
    const epoch = this.epoch;
    this.refreshing.set(true);
    const reply = await this.send(`/api/canvass/turf/${encodeURIComponent(turfId)}`);
    this.refreshing.set(false);
    // The volunteer switched turfs, or the shift ended, while the answer was on its way.
    if (epoch !== this.epoch) return;
    if (reply?.ok && isTurfPayload(reply.body)) {
      this.payload.set(reply.body);
      this.lastRefreshedAt.set(new Date());
      this.saveCopy();
      if (this.workOffline()) this.stopRetrying();
      else void this.flush();
      return;
    }
    if (this.refused(reply)) return;
    if (this.isLost(reply)) this.closeTurf(TURF_LOST);
    else if (reply == null || isRetryableStatus(reply.status)) {
      if (reply == null && this.queue().length > 0) this.syncStatus.set('offline');
      this.scheduleRetry();
    }
  }

  /**
   * Open the app with a device session and no link.
   *
   * This is where a QR joiner lands: their turf assignment token is hashed and can never
   * be handed back to them, so there is no `/t/:token` URL to send them to. One turf
   * opens straight into the walk list — the common case after a turf-scoped QR — and
   * anything else goes to the picker, which explains itself either way.
   */
  public async bootstrapFromSession(preferredTurfId: string | null = null, quiet = false): Promise<void> {
    this.start(quiet);
    this.reopen = null;
    if (!this.online() && this.openCopy(preferredTurfId)) {
      this.view.set({ kind: 'list' });
      await this.refresh(true);
      return;
    }
    // A join link named this turf — open it directly. Any failure (assignment revoked
    // since, turf retired, bad id in the URL) falls through to the choices below,
    // where the picker explains itself instead of dead-ending at an error.
    if (preferredTurfId) {
      if (await this.switchTurf(preferredTurfId)) return;
      if (!quiet) this.loadError.set(null);
    }
    const choices = this.online() ? await this.fetchTurfChoices() : null;
    if (!choices) {
      if (!this.mayWork()) return;
      this.openFailed(
        null,
        'Could not load your turfs. Check your connection and try again.',
        () => this.bootstrapFromSession(preferredTurfId, true),
        preferredTurfId,
      );
      if (this.payload()) this.view.set({ kind: 'list' });
      return;
    }
    const only = choices.mine.length === 1 ? choices.mine[0] : null;
    if (only) {
      await this.switchTurf(only.turf_id);
      return;
    }
    this.loadError.set(null);
    this.view.set({ kind: 'picker' });
    void this.flush();
  }

  /**
   * Which turfs this volunteer can walk, and — when their organizer allows roaming —
   * which they can start on. Returns null when the list can't be reached, so the
   * picker can say so rather than claiming there are no turfs.
   */
  public async fetchTurfChoices(): Promise<CompanionTurfChoices | null> {
    const reply = await this.send('/api/canvass/my-turfs');
    if (this.refused(reply) || !reply?.ok) return null;
    return reply.body as CompanionTurfChoices;
  }

  /**
   * Open another turf this volunteer is already on.
   *
   * Queued results are NOT flushed first and do not need to be: every op carries the
   * turf it was recorded on, so an offline queue keeps draining to the right place
   * after the switch.
   */
  public async switchTurf(turfId: string): Promise<boolean> {
    // Released against the turf being LEFT: the turf id is read before this returns.
    if (this.segmentKey() != null) void this.postSegmentClaim(null, null);
    const epoch = ++this.epoch;
    const reply = await this.send(`/api/canvass/turf/${encodeURIComponent(turfId)}`);
    if (epoch !== this.epoch || this.refused(reply)) return false;
    if (!reply?.ok || !isTurfPayload(reply.body)) {
      const owner = this.copyOwner();
      if (this.isLost(reply) && owner && readTurfCopy({ ...owner, link: null }, turfId)) deleteTurfCopy();
      this.loadError.set(
        this.isLost(reply) ? TURF_LOST : 'Could not open that turf. Check your connection and try again.',
      );
      return false;
    }
    // A street scope belongs to the turf it was chosen on, never to the next one.
    this.segmentKey.set(null);
    this.sideFilter.set('both');
    this.mapMode.set('walk');
    this.openTurf(reply.body, new Date());
    this.saveCopy();
    this.view.set({ kind: 'list' });
    void this.flush();
    return true;
  }

  /** Start on a turf nobody assigned them. Returns the error message on refusal. */
  public async claimTurf(turfId: string): Promise<string | null> {
    const reply = await this.send('/api/canvass/claim', { method: 'POST', json: { turf_id: turfId } });
    if (reply == null) return 'Could not start on that turf. Check your connection.';
    // 403 here is "not allowed to roam", which the gate must not treat as a dead
    // session — only 401 sends them back through verification.
    if (reply.status === HTTP_UNAUTHORIZED) {
      this.expireSession();
      return null;
    }
    if (!reply.ok) {
      const fallback =
        reply.status === HTTP_FORBIDDEN
          ? 'Your organizer assigns turfs for this campaign.'
          : 'Could not start on that turf.';
      return this.serverMessage(reply.body) ?? fallback;
    }
    return (await this.switchTurf(turfId)) ? null : 'Could not open that turf.';
  }

  /**
   * Scope the walk to one street and tell the rest of the group.
   *
   * The scope changes immediately and locally; the claim is fire-and-forget. That ordering
   * is deliberate — a volunteer narrowing to the street they are standing on must not wait
   * on a network round-trip, and a claim that never lands costs the group a label, never a
   * knock. Nothing here or on the server treats a claim as permission.
   */
  public chooseSegment(key: string | null): void {
    // A side belongs to the street it was chosen on. Re-confirming the same street keeps it.
    if (key !== this.segmentKey()) this.sideFilter.set('both');
    this.segmentKey.set(key);
    const street = key == null ? null : (this.segments().find((s) => s.key === key)?.street ?? null);
    void this.postSegmentClaim(key, street);
  }

  public householdById(id: string): CompanionHousehold | null {
    return this.households().find((h) => h.id === id) ?? null;
  }

  /** The units of one building, in unit order. Empty once the building leaves the turf. */
  public unitsFor(buildingKey: string): CompanionHousehold[] {
    return unitsOf(this.households(), buildingKey);
  }

  /**
   * Open a turf on one street rather than on all of it.
   *
   * A turf is a neighbourhood; a shift is a street. Landing on "all 143 doors" makes the
   * volunteer's first job be narrowing the list, which is work the app can do — so the
   * scope starts on the street holding the next unattempted door, and the header says
   * which street that is. Nothing is hidden: every street, including doors with no street
   * on file, is one tap away in the picker.
   *
   * Deliberately does NOT claim the street. A claim tells the rest of the group "I am
   * standing here", and the app guessing on their behalf would put a name on a street
   * nobody has walked to yet. Only an explicit pick claims.
   */
  private applyDefaultScope(): void {
    if (this.segmentKey() != null) return;
    const segments = this.segments();
    if (segments.length <= 1) return;
    const next = nextDoor(this.households());
    const key = next ? segmentKeyOf(next) : segments[0]?.key;
    if (key != null) this.segmentKey.set(key);
  }

  // --------------------------------------------------------------- actions --

  /**
   * Auto-save the survey for a person (or the door itself when personId is null).
   *
   * Called on every edit the survey screen makes. The first edit queues a HELD op (see
   * `heldOpIds`) — persisted immediately, so a phone that dies at the doorstep still
   * holds the answers — and every further edit rewrites that op in place, so one visit
   * becomes one knock row on the server rather than one per tap. Returns the op id the
   * draft lives under; the caller passes it back on the next edit and hands it to
   * `commitSurveyDraft` when the screen closes.
   *
   * If `previousOpId` has already left the queue (a rejected op moved to the held list,
   * say), a fresh op is created — knock history is append-only on the server, so an op
   * that is out of our hands can never be edited, only followed.
   */
  public saveSurveyDraft(
    householdId: string,
    personId: string | null,
    draft: SurveyDraft,
    previousOpId: string | null = null,
  ): string {
    const label = `${this.personLabel(householdId, personId)} · ${this.addressOf(householdId)}`;
    const existing = previousOpId == null ? undefined : this.queue().find((e) => e.op.op_id === previousOpId);
    if (existing && existing.op.type === 'survey' && !this.inFlightOpIds().has(existing.op.op_id)) {
      const op: CompanionOpType = {
        ...this.surveyOp(householdId, personId, draft),
        // The op's identity and its doorstep time both belong to the first edit.
        op_id: existing.op.op_id,
        recorded_at: existing.op.recorded_at,
      };
      const replace = (entries: QueuedOp[]): QueuedOp[] =>
        entries.map((e) => (e.op.op_id === op.op_id ? { ...e, op, label } : e));
      this.queue.update(replace);
      this.localOps.update(replace);
      this.persistQueue();
      return op.op_id;
    }
    const op = this.surveyOp(householdId, personId, draft);
    this.holdOp(op.op_id);
    this.record(op, label);
    return op.op_id;
  }

  /** The survey screen closed — release its draft op and let it sync. */
  public commitSurveyDraft(opId: string): void {
    this.releaseOp(opId);
    void this.flush();
  }

  /**
   * Withdraw a draft op: the edits came back to exactly what the screen opened with, or
   * a one-tap code replaced the visit's survey. Only a still-queued, not-in-flight op
   * can be withdrawn; returns whether it was.
   */
  public discardSurveyDraft(opId: string): boolean {
    this.releaseOp(opId);
    if (this.inFlightOpIds().has(opId) || !this.queue().some((e) => e.op.op_id === opId)) return false;
    this.queue.update((q) => q.filter((e) => e.op.op_id !== opId));
    this.localOps.update((l) => l.filter((e) => e.op.op_id !== opId));
    if (this.lastAction()?.op_id === opId) this.lastAction.set(null);
    this.persistQueue();
    return true;
  }

  /**
   * One-tap stance from a list row or the GOTV door screen: one knock row carrying only
   * the stance, recorded against a person (pass their id) or the household (pass null).
   * Goes through the survey-draft machinery so queueing, replay and undo behave exactly
   * as a full survey does — this IS a survey, just a one-word one.
   *
   * `senior` is pre-filled from the person's record, never blanket-false: the server
   * treats a false as "un-tick", and a quick tap must not quietly clear a fact somebody
   * recorded at an earlier door (same rule the survey screen follows).
   */
  public quickSurvey(householdId: string, personId: string | null, support: KnockResponse): void {
    const person =
      personId == null ? null : (this.householdById(householdId)?.people.find((p) => p.id === personId) ?? null);
    const draft: SurveyDraft = {
      support,
      issues: [],
      wants_volunteer: false,
      wants_yard_sign: false,
      yard_sign_delivered: false,
      set_dnc: false,
      senior: person?.senior ?? false,
      contact_phone: null,
      contact_email: null,
      subscribe: false,
      notes: null,
    };
    this.commitSurveyDraft(this.saveSurveyDraft(householdId, personId, draft));
  }

  /**
   * One-tap code for a person when there was no survey to record.
   *
   * `note` is the volunteer's account of what is wrong with the record, and only
   * `data_error` collects one — the other codes say everything they mean in one word.
   */
  public personResult(
    householdId: string,
    personId: string,
    result: Exclude<CompanionPersonResult, 'canvassed'>,
    note?: string,
  ): void {
    const op: CompanionOpType = {
      ...this.baseOp(),
      type: 'person_result',
      payload: {
        household_id: householdId,
        person_id: personId,
        result,
        ...(note?.trim() ? { note: note.trim() } : {}),
      },
    };
    this.record(op, `${this.personLabel(householdId, personId)} · ${this.addressOf(householdId)}`);
  }

  /**
   * The canvasser handed over (or took back) this door's yard sign.
   *
   * Door-level, because the sign goes in the lawn rather than to a person. Returns false
   * when there is nothing to act on, so the caller can stay silent instead of claiming a
   * delivery it did not record.
   */
  public yardSign(householdId: string, delivered: boolean): boolean {
    const sign = this.householdById(householdId)?.yard_sign ?? null;
    if (sign == null) return false;
    if ((sign.status === 'delivered') === delivered) return false;
    const op: CompanionOpType = {
      ...this.baseOp(),
      type: 'yard_sign',
      payload: { household_id: householdId, delivered },
    };
    this.record(op, `${delivered ? 'Sign delivered' : 'Sign delivery undone'} · ${this.addressOf(householdId)}`);
    return true;
  }

  /**
   * Delivery outing: the volunteer left what this door's requests asked for (or took it
   * back). Rides the same yard_sign op — on a delivery turf the server flips every request
   * this outing carries at the door and writes the progress record. Keyed off the payload's
   * per-door delivery state, which only delivery turfs carry; returns false when there is
   * nothing to change, so a double tap stays silent.
   */
  public deliverDoor(householdId: string, delivered: boolean): boolean {
    const state = this.householdById(householdId)?.delivery_status;
    if (state == null) return false;
    if ((state === 'delivered') === delivered) return false;
    const op: CompanionOpType = {
      ...this.baseOp(),
      type: 'yard_sign',
      payload: { household_id: householdId, delivered },
    };
    this.record(op, `${delivered ? 'Delivered' : 'Delivery undone'} · ${this.addressOf(householdId)}`);
    return true;
  }

  /**
   * "Couldn't deliver": the reason is recorded against the door (and the request's skip
   * reason). The door stays owed to this outing — it reappears in the pool only when the
   * outing is retired.
   */
  public deliveryResult(householdId: string, reason: string): boolean {
    const trimmed = reason.trim();
    if (!trimmed || this.householdById(householdId)?.delivery_status == null) return false;
    const op: CompanionOpType = {
      ...this.baseOp(),
      type: 'delivery_result',
      payload: { household_id: householdId, reason: trimmed },
    };
    this.record(op, `Couldn't deliver · ${this.addressOf(householdId)}`);
    return true;
  }

  /**
   * Set a door-level outcome; tapping the active outcome again clears it
   * (enqueues the append-only clear_outcome inverse). Returns which happened.
   */
  public doorOutcome(householdId: string, outcome: CompanionDoorOutcome): 'set' | 'cleared' {
    const current = this.householdById(householdId)?.door_outcome ?? null;
    const address = this.addressOf(householdId);
    if (current === outcome) {
      const op: CompanionOpType = { ...this.baseOp(), type: 'clear_outcome', payload: { household_id: householdId } };
      this.record(op, `Cleared outcome · ${address}`);
      return 'cleared';
    }
    const labels: Record<CompanionDoorOutcome, string> = {
      no_answer: 'Nobody home',
      inaccessible: 'Inaccessible',
      refused: 'Refused',
      moved: 'Moved out',
    };
    const op: CompanionOpType = {
      ...this.baseOp(),
      type: 'door_outcome',
      payload: { household_id: householdId, outcome },
    };
    this.record(op, `${labels[outcome]} · ${address}`);
    return 'set';
  }

  /** "+ Add someone at this door" — shows a temp person until the ack swaps in the real id. */
  public addPerson(householdId: string, name: string): void {
    const op: CompanionOpType = {
      ...this.baseOp(),
      type: 'person_create',
      payload: { household_id: householdId, name },
    };
    this.record(op, `Added ${name} · ${this.addressOf(householdId)}`, `tmp-${op.op_id}`);
  }

  /**
   * Undo the last action. A queued op is simply removed (the replay overlay
   * reverts with it). A door outcome that already synced (or is mid-flight)
   * gets the inverse clear_outcome op. A synced survey/person result cannot
   * be undone — the server keeps knock history append-only.
   */
  public undo(): boolean {
    const action = this.lastAction();
    if (!action) return false;
    // An op in the in-flight batch is not removable: the server may already
    // have applied it. Door outcomes fall through to the inverse-op path
    // (safe either way); anything else waits for the ack.
    const inFlight = this.inFlightOpIds().has(action.op_id);
    const queued = !inFlight && this.queue().some((entry) => entry.op.op_id === action.op_id);
    this.lastAction.set(null);
    if (queued) {
      this.releaseOp(action.op_id);
      this.queue.update((q) => q.filter((entry) => entry.op.op_id !== action.op_id));
      this.localOps.update((l) => l.filter((entry) => entry.op.op_id !== action.op_id));
      this.persistQueue();
      return true;
    }
    if (action.type === 'door_outcome') {
      const op: CompanionOpType = {
        ...this.baseOp(),
        type: 'clear_outcome',
        payload: { household_id: action.household_id },
      };
      this.record(op, `Cleared outcome · ${this.addressOf(action.household_id)}`);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ sync --

  /**
   * Send everything that can be sent, one turf at a time. Manual = the "Sync now" button
   * (overrides work-offline).
   *
   * Each turf's results go to that turf's own endpoint, and what happens to one turf decides
   * nothing about the next: a turf the server refuses is set aside for the volunteer, a turf
   * the server cannot take right now stays queued, and either way the other turfs on this
   * phone are still sent. Before this, the first failed response ended the pass, so one turf
   * that could never be accepted kept every other turf's doors on the phone (REVIEW10 CMP-2).
   *
   * `force` is a planned retry: it tries although the last attempt found no connection.
   */
  public async flush(manual = false, force = false): Promise<void> {
    if (this.flushing || !this.mayWork()) return;
    // Before any early return, including the offline one: a wedged queue must show up in
    // the "couldn't sync" list the moment the app notices, not only once a POST succeeds.
    this.separateOthersResults();
    this.quarantineTooOld();
    this.quarantineUnresolvable();
    if (this.workOffline() && !manual) return;
    // Held drafts (a survey screen mid-edit) don't count: with only those queued there
    // is nothing to send yet, and claiming 'syncing' or 'error' about them would lie.
    const hasSendable = (): boolean => this.queue().some((e) => !this.heldOpIds().has(e.op.op_id));
    if (!hasSendable()) {
      this.syncStatus.set('idle');
      if (this.online()) this.stopRetrying();
      return;
    }
    if (!this.online() && !manual && !force) {
      this.syncStatus.set('offline');
      this.scheduleRetry();
      return;
    }
    this.flushing = true;
    this.syncStatus.set('syncing');
    try {
      // Turfs whose results could not be delivered on this pass and stay queued for the next.
      const deferred = new Set<string>();
      for (;;) {
        const turfKey = this.nextTurfToSend(deferred);
        if (turfKey == null) break;
        const drain = await this.drainTurf(turfKey);
        if (drain === 'session') return;
        if (drain === 'drained') continue;
        deferred.add(turfKey);
        if (drain === 'stop') break;
      }
      // Anything still sendable here is a deferred turf's, or is waiting on a person whose
      // own op has not gone through. Either way the queue did not empty, and saying 'idle'
      // would claim it had.
      if (hasSendable()) {
        this.syncStatus.set('error');
        this.scheduleRetry();
        return;
      }
      this.syncStatus.set('idle');
      this.lastSyncedAt.set(new Date());
      this.stopRetrying();
    } catch {
      // The request never got an answer (no connection). That is about the device, not about
      // a turf, so the pass ends here and every result stays queued. The server may have saved
      // some of them; they are sent again with the same ids, which it recognizes.
      this.syncStatus.set('offline');
      this.scheduleRetry();
    } finally {
      // A failed batch is treated as not applied — its ops stay queued and
      // will re-send idempotently — so they become undoable again here.
      this.inFlightOpIds.set(new Set<string>());
      this.flushing = false;
      this.persistQueue();
    }
  }

  public setWorkOffline(on: boolean): void {
    this.workOffline.set(on);
    if (!on) void this.flush(false, true);
  }

  /**
   * Put the retryable held results back on the queue and try again.
   *
   * Only the retryable ones move: a result whose person id is gone would fail in exactly
   * the same way, and a button that quietly does nothing is worse than no button. Their
   * optimistic overlay comes back with them, so the door shows the work again while it
   * is in flight.
   */
  public async retryBlocked(): Promise<void> {
    const retrying = this.blocked().filter((b) => b.retryable);
    if (retrying.length === 0) return;
    const ids = new Set(retrying.map((b) => b.entry.op.op_id));
    this.blocked.update((list) => list.filter((b) => !ids.has(b.entry.op.op_id)));
    this.persistBlocked();
    const entries = retrying.map((b) => b.entry);
    this.localOps.update((l) => [...l, ...entries]);
    this.queue.update((q) => [...q, ...entries]);
    this.persistQueue();
    await this.flush(true);
  }

  /** The volunteer decided a held result is not worth keeping. */
  public discardBlocked(opId: string): void {
    this.blocked.update((list) => list.filter((b) => b.entry.op.op_id !== opId));
    this.persistBlocked();
  }

  public discardAllBlocked(): void {
    this.blocked.set([]);
    this.persistBlocked();
  }

  /**
   * "End shift on this device" — sign this phone out and delete the turf from it.
   *
   * Unsent results stay, under their own keys: they are sent after the volunteer signs in here
   * again. Everything on the phone happens first and at once, because a weak signal must not
   * leave names and addresses behind while the app waits for an answer.
   */
  public async endShift(): Promise<void> {
    // The shift end is announced while the session is still valid, so the board reads the tap's
    // time, not a 30-minute timeout later. Handing the street back is the same kind of courtesy.
    const announced = Promise.all([
      this.send('/api/canvass/shift/end', { method: 'POST', timeoutMs: SIGN_OFF_TIMEOUT_MS }),
      this.segmentKey() == null ? null : this.postSegmentClaim(null, null),
    ]);
    try {
      localStorage.removeItem(this.myDoorsKey());
    } catch {
      // Storage is blocked, so the tally was never stored.
    }
    this.shiftEnded.set(true);
    this.letGo();
    this.localOps.set([]);
    this.myDoorIds.set(new Set<string>());
    this.heldOpIds.set(new Set<string>());
    this.lastAction.set(null);
    this.workOffline.set(false);
    this.syncStatus.set('idle');
    this.mapMode.set('walk');
    // Forgets the session and the turf copy on this phone, then revokes the session.
    await this.session.endSession(announced);
  }

  // --------------------------------------------------------------- private --

  private addressOf(householdId: string): string {
    return this.householdById(householdId)?.address ?? 'this door';
  }

  private applyAcks(batch: QueuedOp[], acks: CompanionOpAck[]): void {
    for (const ack of acks) {
      const entry = batch.find((e) => e.op.op_id === ack.op_id);
      if (!entry) continue;
      this.queue.update((q) => q.filter((e) => e.op.op_id !== ack.op_id));
      if (ack.status === 'rejected') {
        // The server did not record it, so the optimistic overlay has to go — but the
        // work itself moves to the "couldn't sync" list instead of being deleted.
        this.localOps.update((l) => l.filter((e) => e.op.op_id !== ack.op_id));
        if (this.lastAction()?.op_id === ack.op_id) this.lastAction.set(null);
        const reason = ack.error ?? 'Your organizer’s copy refused it.';
        this.block(entry, reason, true);
        // Everything queued against a person the server would not create is refused for
        // the same reason. It is shown alongside, not quietly deleted with them.
        if (entry.temp_person_id != null) {
          this.blockOpsReferencing(entry.temp_person_id, `Recorded for ${entry.label}, which could not be saved.`);
        }
        this.alerts.showError(`Couldn't sync "${entry.label}": ${reason} It is kept under Sync in the Me tab.`);
      } else if (entry.op.type === 'person_create' && entry.temp_person_id != null) {
        // `applied` and `duplicate` both mean the person exists on the server. With an
        // id we can finish the job; without one (an op applied before the ledger kept
        // results) nothing later can supply it, so we stop pretending it will.
        if (ack.person_id != null) this.swapTempId(entry.temp_person_id, ack.person_id);
        else this.forgetUnresolvedPerson(entry);
      }
      // Applied, but a best-effort side effect did not land (e.g. the survey's sign handover
      // when another campaign holds the request). The op counts as synced; the volunteer
      // still needs to hear what was NOT recorded.
      if (ack.status !== 'rejected' && ack.warning) {
        this.alerts.showInfo(`"${entry.label}": ${ack.warning}`);
      }
    }
    this.persistQueue();
    // The results just left the queue, so the stored turf has to show them from now on.
    this.saveCopy();
  }

  private baseOp(): { op_id: string; recorded_at: string } {
    return { op_id: crypto.randomUUID(), recorded_at: new Date().toISOString() };
  }

  /** A fresh survey op for the draft in its current state. */
  private surveyOp(householdId: string, personId: string | null, draft: SurveyDraft): CompanionOpType {
    return {
      ...this.baseOp(),
      type: 'survey',
      payload: {
        household_id: householdId,
        person_id: personId,
        support: draft.support,
        issues: draft.issues,
        wants_volunteer: draft.wants_volunteer,
        wants_yard_sign: draft.wants_yard_sign,
        // Meaningless without the request it delivers, and sending it alone would ask the
        // server to deliver a sign nobody has asked for.
        yard_sign_delivered: draft.wants_yard_sign && draft.yard_sign_delivered,
        set_dnc: draft.set_dnc,
        senior: draft.senior,
        contact_phone: draft.contact_phone,
        contact_email: draft.contact_email,
        subscribe: draft.subscribe,
        notes: draft.notes,
      },
    };
  }

  private holdOp(opId: string): void {
    const next = new Set(this.heldOpIds());
    next.add(opId);
    this.heldOpIds.set(next);
  }

  private releaseOp(opId: string): void {
    if (!this.heldOpIds().has(opId)) return;
    const next = new Set(this.heldOpIds());
    next.delete(opId);
    this.heldOpIds.set(next);
  }

  /** Move a result out of the queue and into the list the volunteer can act on. */
  private block(entry: QueuedOp, reason: string, retryable: boolean): void {
    this.blocked.update((list) =>
      list.some((b) => b.entry.op.op_id === entry.op.op_id) ? list : [...list, { entry, reason, retryable }],
    );
    this.persistBlocked();
  }

  /** Everything queued against one temp person, held with a shared explanation. */
  private blockOpsReferencing(tempId: string, reason: string): QueuedOp[] {
    const affected = this.queue().filter((entry) => opPersonId(entry.op) === tempId);
    if (affected.length === 0) return [];
    const ids = new Set(affected.map((entry) => entry.op.op_id));
    this.queue.update((q) => q.filter((entry) => !ids.has(entry.op.op_id)));
    this.localOps.update((l) => l.filter((entry) => !ids.has(entry.op.op_id)));
    for (const entry of affected) this.block(entry, reason, false);
    return affected;
  }

  /**
   * Say what stopped, by name where there is only one.
   *
   * The wedged state used to produce no toast and no banner at all — a volunteer who
   * never opened the Me tab had no way to learn their results had stopped going out.
   */
  private announceHeld(entries: readonly QueuedOp[]): void {
    const first = entries[0];
    if (!first) return;
    this.alerts.showError(
      entries.length === 1
        ? `Couldn't sync “${first.label}”. It is kept under Sync in the Me tab.`
        : `${entries.length} results couldn't be synced. They are kept under Sync in the Me tab.`,
    );
  }

  /**
   * The server has this person but will never tell us their id — stop showing the
   * placeholder, and hold everything recorded against it.
   *
   * Clearing the overlay entry matters as much as holding the dependents: while the
   * `tmp-` person keeps rendering on the door, every further survey or one-tap result
   * the volunteer records against them queues another op that can never be sent. The
   * real person is already on the server, so the refresh below brings them back with
   * their true id and the door reads correctly again.
   */
  private forgetUnresolvedPerson(entry: QueuedOp): void {
    const tempId = entry.temp_person_id;
    if (tempId == null) return;
    this.localOps.update((l) => l.filter((e) => e.op.op_id !== entry.op.op_id));
    this.announceHeld(this.blockOpsReferencing(tempId, UNRESOLVABLE_REASON));
    void this.refresh();
  }

  /**
   * Send one turf's queued results until none are left to send, or the server says to stop.
   *
   * The two refusals are handled differently because they mean different things:
   *
   * - The server refused the REQUEST BODY (see `classifyResultsResponse`). One op in the batch
   *   is the cause and the others are fine, so the batch is halved and re-sent until the
   *   refusal is down to a single op, which is set aside. The ops around it are delivered.
   *   (The current server answers an invalid op individually and never does this; a server one
   *   release behind still does, and so does a body over the size limit.)
   * - The server refused the TURF. Every op sent to it would get the same answer, so all of
   *   its sendable results are set aside together, in one request rather than one each.
   */
  private async drainTurf(turfKey: string): Promise<TurfDrain> {
    let limit = COMPANION_OPS_MAX_PER_BATCH;
    for (;;) {
      // The shift ended, or another tab took over, while the last batch was on its way.
      if (!this.mayWork()) return 'stop';
      const batch = this.sendableBatch(turfKey, limit);
      if (batch.length === 0) return 'drained';
      // Post to the turf the batch was recorded on, not the one currently open.
      const turfId = turfKey === NO_TURF_KEY ? this.payload()?.turf_id : turfKey;
      if (!turfId) return 'deferred';
      // Mark the batch in-flight so undo can't remove an op the server may
      // be applying right now (canUndo/undo consult this set).
      this.inFlightOpIds.set(new Set(batch.map((entry) => entry.op.op_id)));
      const res = await this.send(`/api/canvass/turf/${encodeURIComponent(turfId)}/results`, {
        method: 'POST',
        json: { ops: batch.map((entry) => entry.op) },
        timeoutMs: RESULTS_TIMEOUT_MS,
      });
      if (res == null) throw new Error('No connection.');
      const verdict = classifyResultsResponse(res);
      // Anything but an acceptance means the server applied none of the batch, so its ops are
      // ordinary queued ops again (undoable) for the rest of this pass.
      if (verdict !== 'accepted') this.inFlightOpIds.set(new Set<string>());
      switch (verdict) {
        case 'accepted': {
          const { acks } = res.body as { acks?: CompanionOpAck[] };
          this.applyAcks(batch, acks ?? []);
          this.inFlightOpIds.set(new Set<string>());
          // A response that acknowledged nothing we sent leaves this batch at the head of
          // the turf's queue, and the loop would post it again forever. Measured against the
          // batch rather than the queue length, because a volunteer can record another door
          // while the POST is in flight. Leave the turf for the next pass instead of spinning.
          const sentIds = new Set(batch.map((entry) => entry.op.op_id));
          if (this.queue().filter((entry) => sentIds.has(entry.op.op_id)).length === batch.length) return 'deferred';
          break;
        }
        case 'session':
          this.expireSession();
          return 'session';
        case 'body':
          if (batch.length > 1) {
            limit = Math.ceil(batch.length / 2);
            break;
          }
          this.setAside(batch, RESULT_REFUSED_REASON);
          // The op that was refused is out of the way; the rest go at full size again.
          limit = COMPANION_OPS_MAX_PER_BATCH;
          break;
        case 'turf':
          this.setAside(this.sendableBatch(turfKey, Infinity), this.refusalReason(res));
          return 'drained';
        case 'busy':
          return 'stop';
        case 'retry':
          return 'deferred';
        default: {
          const _exhaustive: never = verdict;
          return _exhaustive;
        }
      }
    }
  }

  /**
   * The server's own sentence for why it refused a turf ("You are not on this turf."), when it
   * sent one. These bodies come from the public companion routes, which only ever put
   * client-safe wording in `error`. Anything else — an HTML error page from a proxy, an empty
   * body — falls back to a sentence written here.
   */
  private refusalReason(res: Reply): string {
    // The toast and the held list put another sentence after this one.
    return this.serverMessage(res.body)?.replace(/[^.!?]$/, '$&.') ?? TURF_REFUSED_REASON;
  }

  private serverMessage(body: unknown): string | null {
    if (body == null || typeof body !== 'object') return null;
    const message = (body as { error?: unknown }).error;
    return typeof message === 'string' && message.trim() ? message.trim() : null;
  }

  /**
   * Take results the server refused as a request (not op by op) off the queue and put them in
   * front of the volunteer, all still retryable.
   *
   * Retryable because none of these refusals is final: an organizer can put the volunteer back
   * on the turf, and a result a one-release-old server refused is accepted by the next one.
   * Results recorded for a person one of these ops was going to create go with it — left
   * behind, they would wait on an id that is no longer coming and be held as unrecoverable,
   * so "Try again" would bring the person back without anything recorded for them.
   */
  private setAside(entries: readonly QueuedOp[], reason: string): void {
    if (entries.length === 0) return;
    const ids = new Set(entries.map((entry) => entry.op.op_id));
    const tempIds = new Set<string>();
    for (const entry of entries) {
      if (entry.op.type === 'person_create' && entry.temp_person_id != null) tempIds.add(entry.temp_person_id);
    }
    // Read from the queue so the held list keeps the order the results were recorded in —
    // "Try again" re-queues in that order, and a person must be created before their survey.
    const moving = this.queue().filter((entry) => {
      if (ids.has(entry.op.op_id)) return true;
      if (this.heldOpIds().has(entry.op.op_id)) return false;
      const personId = opPersonId(entry.op);
      return personId != null && tempIds.has(personId);
    });
    if (moving.length === 0) return;
    const movingIds = new Set(moving.map((entry) => entry.op.op_id));
    this.queue.update((q) => q.filter((entry) => !movingIds.has(entry.op.op_id)));
    // The server did not record these, so the optimistic overlay has to go with them.
    this.localOps.update((l) => l.filter((entry) => !movingIds.has(entry.op.op_id)));
    const last = this.lastAction();
    if (last != null && movingIds.has(last.op_id)) this.lastAction.set(null);
    for (const entry of moving) this.block(entry, reason, true);
    this.persistQueue();
    const first = moving[0];
    this.alerts.showError(
      moving.length === 1 && first
        ? `Couldn't sync "${first.label}": ${reason} It is kept under Sync in the Me tab.`
        : `${moving.length} results couldn't be synced: ${reason} They are kept under Sync in the Me tab.`,
    );
  }

  private expireSession(): void {
    // Ending the shift signs the phone out itself; a late refusal must not reload over that.
    if (this.shiftEnded()) return;
    // Also deletes the turf copy. Unsent results stay.
    this.session.clearSession();
    this.stopRetrying();
    this.epoch++;
    this.sessionExpired.set(true);
  }

  /** 401/403: the session is dead or not approved. Returns whether it was. */
  private refused(reply: Reply | null): boolean {
    if (reply?.status !== HTTP_UNAUTHORIZED && reply?.status !== HTTP_FORBIDDEN) return false;
    this.expireSession();
    return true;
  }

  /** The volunteer was taken off the turf, the turf was retired, or the assignment ended. */
  private isLost(reply: Reply | null): boolean {
    return reply?.status === HTTP_NOT_FOUND || reply?.status === HTTP_GONE;
  }

  /** One request. Returns null when there was no answer, and records whether there is a connection. */
  private async send(
    url: string,
    options: { method?: 'POST'; json?: unknown; timeoutMs?: number } = {},
  ): Promise<Reply | null> {
    const { method, json, timeoutMs } = options;
    const init: RequestInit = { headers: this.session.headers() };
    if (method) init.method = method;
    if (json !== undefined) {
      init.headers = { 'Content-Type': 'application/json', ...this.session.headers() };
      init.body = JSON.stringify(json);
    }
    try {
      const reply = await request(url, init, timeoutMs);
      this.online.set(true);
      return reply;
    } catch {
      this.online.set(false);
      return null;
    }
  }

  /** Common to both ways in: become the tab that writes, and read the stored results once. */
  private start(quiet: boolean): void {
    if (!quiet) this.loadError.set(null);
    if (this.restored) return;
    this.restored = true;
    try {
      localStorage.setItem(TAB_KEY, this.tabId);
    } catch {
      // Full: clear the name of an earlier tab, or this one would take itself for the older one.
      try {
        localStorage.removeItem(TAB_KEY);
      } catch {
        // Blocked: nothing is shared between tabs, so there is nothing to protect.
      }
    }
    this.restoreQueue();
  }

  private ownsStorage(): boolean {
    try {
      const owner = localStorage.getItem(TAB_KEY);
      return owner == null || owner === this.tabId;
    } catch {
      return true;
    }
  }

  /**
   * Whether this tab may still send, load and store.
   *
   * A tab holding results the browser would not store keeps working even after a newer tab took
   * over, because nobody else has them. The server ignores a result it already has.
   */
  private mayWork(): boolean {
    if (this.shiftEnded() || this.sessionExpired()) return false;
    if (this.openElsewhere()) return false;
    if (!this.restored || this.ownsStorage() || (this.resultsNotSaved() && this.unsyncedCount() > 0)) return true;
    this.openElsewhere.set(true);
    this.geo.stop();
    this.stopRetrying();
    return false;
  }

  private copyOwner(): TurfCopyOwner | null {
    const session = this.session.sessionToken();
    return session == null ? null : { session, link: this.token || null };
  }

  /**
   * Store the turf as it stands: what the server sent, plus results it has accepted since.
   * Results still waiting are left out; they are stored on their own and replayed on top.
   */
  private saveCopy(): void {
    const payload = this.payload();
    const at = this.lastRefreshedAt();
    const owner = this.copyOwner();
    if (!payload || !at || !owner || this.shiftEnded() || !this.ownsStorage()) return;
    const waiting = new Set(this.queue().map((e) => e.op.op_id));
    const accepted = this.localOps().filter((e) => !waiting.has(e.op.op_id));
    const households = applyLocalOps(payload.households, accepted);
    this.turfNotSaved.set(!saveTurfCopy(owner, { ...payload, households }, at));
  }

  private openCopy(turfId: string | null = null): boolean {
    const owner = this.copyOwner();
    const copy = owner && readTurfCopy(owner, turfId);
    if (!copy) return false;
    this.openTurf(copy.payload, copy.savedAt);
    return true;
  }

  private openTurf(payload: CompanionTurfPayload, at: Date): void {
    this.epoch++;
    this.reopen = null;
    this.loadError.set(null);
    this.volunteerName = payload.canvasser_name;
    this.separateOthersResults();
    this.payload.set(payload);
    this.lastRefreshedAt.set(at);
    // After the payload, because the tally is keyed by turf id.
    this.restoreMyDoors();
    this.applyDefaultScope();
    this.startLocationSharing();
  }

  /** The turf could not be loaded. Fall back to the copy, and keep trying if trying can help. */
  private openFailed(
    reply: Reply | null,
    message: string,
    again: () => Promise<void>,
    turfId: string | null = null,
  ): void {
    const worthRetrying = reply == null || isRetryableStatus(reply.status);
    if (!worthRetrying) {
      this.loadError.set(message);
      return;
    }
    if (!this.openCopy(turfId)) {
      // An automatic repeat leaves the reason already on the screen.
      if (this.loadError() == null) this.loadError.set(message);
      this.reopen = again;
    }
    if (this.queue().length > 0) this.syncStatus.set(this.online() ? 'error' : 'offline');
    this.scheduleRetry();
  }

  /** Take the turf off the screen and delete its copy. Unsent results stay and are still sent. */
  private closeTurf(message: string): void {
    this.letGo();
    this.loadError.set(message);
    void this.flush();
  }

  private letGo(): void {
    this.geo.stop();
    this.stopRetrying();
    this.epoch++;
    if (this.ownsStorage()) deleteTurfCopy();
    this.payload.set(null);
    this.segmentKey.set(null);
    this.sideFilter.set('both');
    this.view.set({ kind: 'landing' });
  }

  /** Apply the 24-hour limit to the stored copy, and to a turf left open on the screen. */
  private checkAge(): void {
    purgeTurfCopy();
    const at = this.lastRefreshedAt();
    if (this.payload() == null || at == null || !isTurfTooOld(at.getTime())) return;
    this.closeTurf(TURF_TOO_OLD);
    const token = this.token;
    this.reopen = () => (token ? this.load(token, true) : this.bootstrapFromSession(null, true));
    void this.reconnect();
  }

  /** One planned retry at a time, further apart after each failure. */
  private scheduleRetry(): void {
    if (this.retryTimer != null || !this.mayWork()) return;
    this.failures++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.reconnect();
    }, retryDelayMs(this.failures));
  }

  private stopRetrying(): void {
    this.failures = 0;
    if (this.retryTimer != null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /** Try again whatever is outstanding: opening the turf, sending results, then reading the turf. */
  private async reconnect(): Promise<void> {
    if (this.retryTimer != null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (!this.mayWork()) return;
    if (this.reopen) return this.reopen();
    await this.flush(false, true);
    const at = this.lastRefreshedAt();
    const behind = at == null || Date.now() - at.getTime() >= LOCATION_PING_INTERVAL_MS;
    // Results that did not go through have planned the next attempt already.
    if (!this.workOffline() && this.syncStatus() !== 'idle') return;
    if (!this.online() || behind) await this.refresh(true);
  }

  /**
   * Keep unsent results that a different volunteer recorded on this phone apart from this
   * volunteer's. They stay stored until that volunteer signs in here again.
   *
   * Recognized by the session, or by name after signing in again. Until a turf has said who this
   * is, only the session counts; the rest wait and come back as soon as the name is known.
   */
  private separateOthersResults(): void {
    const token = this.session.sessionToken();
    const session = token == null ? null : fingerprint(token);
    const isMine = (e: QueuedOp): boolean =>
      e.by == null || (e.session != null && e.session === session) || e.by === this.volunteerName;

    const returned = this.othersQueue().filter(isMine);
    const leaving = this.queue().filter((e) => !isMine(e));
    if (returned.length > 0 || leaving.length > 0) {
      this.othersQueue.update((list) => [...list.filter((e) => !isMine(e)), ...leaving]);
      this.queue.update((list) => [...returned, ...list.filter(isMine)]);
      this.localOps.update((list) => [...returned, ...list.filter(isMine)]);
    }
    const othersBlocked = [...this.othersBlocked(), ...this.blocked()].filter((b) => !isMine(b.entry));
    if (othersBlocked.length !== this.othersBlocked().length) {
      this.blocked.set([...this.othersBlocked(), ...this.blocked()].filter((b) => isMine(b.entry)));
      this.othersBlocked.set(othersBlocked);
    }
  }

  /**
   * Post (or release) this device's street claim. Silent on every failure by design —
   * see `chooseSegment`. A null key releases whatever was held.
   */
  private async postSegmentClaim(key: string | null, street: string | null): Promise<void> {
    const turfId = this.payload()?.turf_id;
    if (!turfId || !this.online()) return;
    // Advisory only — on failure the group's picture is briefly stale and nothing else changes.
    await this.send(`/api/canvass/turf/${encodeURIComponent(turfId)}/segment`, {
      method: 'POST',
      json: { street_key: key, street },
      timeoutMs: SIGN_OFF_TIMEOUT_MS,
    });
  }

  /**
   * Start (or resume) the location broadcast for a freshly opened turf. This is the one
   * place the app asks for the permission without a tap: the volunteer has just opened
   * their turf and the shell is showing the sharing banner, so the prompt has its
   * context. A refusal is respected — one `{denied:true}` report and nothing more.
   */
  private startLocationSharing(): void {
    this.deniedReportedForTurf = null;
    this.geo.request();
  }

  /**
   * One location broadcast. Silent on every failure by design — a volunteer at a
   * doorstep must never see an error about a dot on an organizer's map; the next
   * minute's ping is the retry. Sends `{denied:true}` once per turf when the
   * permission is off, so the board can say "Location off" instead of nothing.
   */
  private async sendLocationPing(): Promise<void> {
    const turfId = this.payload()?.turf_id;
    if (!turfId || !this.online() || !this.mayWork()) return;
    const state = this.geo.state();
    let body: object | null = null;
    if (state === 'ready') {
      const fix = this.geo.fix();
      if (!fix) return;
      body = {
        lat: fix.lat,
        lng: fix.lng,
        accuracy_m: fix.accuracy_m ?? undefined,
        recorded_at: fix.at.toISOString(),
      };
    } else if (state === 'denied' && this.deniedReportedForTurf !== turfId) {
      body = { denied: true };
    }
    if (body == null) return;
    const reply = await this.send(`/api/canvass/turf/${encodeURIComponent(turfId)}/location`, {
      method: 'POST',
      json: body,
    });
    if (reply?.ok && state === 'denied') this.deniedReportedForTurf = turfId;
  }

  private personLabel(householdId: string, personId: string | null): string {
    if (personId == null) return 'This household';
    const person = this.householdById(householdId)?.people.find((p) => p.id === personId);
    return person?.name ?? 'Someone';
  }

  private persistQueue(): void {
    this.persist(QUEUE_KEY, [...this.queue(), ...this.othersQueue()]);
  }

  private persistBlocked(): void {
    this.persist(BLOCKED_KEY, [...this.blocked(), ...this.othersBlocked()]);
  }

  /**
   * Store unsent results. They matter more than the turf copy, which can be downloaded again, so
   * when the storage is full the copy makes room for them. If that is not enough either, the
   * volunteer is told: the results then live only as long as this page.
   */
  private persist(key: string, entries: readonly unknown[]): void {
    if (!this.ownsStorage()) return;
    let stored = tryStore(key, entries);
    if (!stored) {
      deleteTurfCopy();
      this.turfNotSaved.set(true);
      stored = tryStore(key, entries);
    }
    if (stored) this.notStoredKeys.delete(key);
    else this.notStoredKeys.add(key);
    this.resultsNotSaved.set(this.notStoredKeys.size > 0);
  }

  private record(op: CompanionOpType, label: string, tempPersonId?: string): void {
    if (!this.mayWork()) {
      this.alerts.showError('This result was not saved. pplCRM is open in another tab. Record it there.');
      return;
    }
    const turfId = this.payload()?.turf_id;
    const by = this.payload()?.canvasser_name;
    const token = this.session.sessionToken();
    const entry: QueuedOp = {
      op,
      label,
      ...(tempPersonId == null ? {} : { temp_person_id: tempPersonId }),
      ...(turfId == null ? {} : { turf_id: turfId }),
      ...(by ? { by } : {}),
      ...(token == null ? {} : { session: fingerprint(token) }),
    };
    const householdId = String(op.payload.household_id);
    this.lastAction.set({ op_id: op.op_id, type: op.type, household_id: householdId });
    this.localOps.update((l) => [...l, entry]);
    this.queue.update((q) => [...q, entry]);
    this.markMyDoor(householdId);
    this.persistQueue();
    void this.flush();
  }

  private markMyDoor(householdId: string): void {
    if (this.myDoorIds().has(householdId)) return;
    const next = new Set(this.myDoorIds());
    next.add(householdId);
    this.myDoorIds.set(next);
    try {
      localStorage.setItem(this.myDoorsKey(), JSON.stringify([...next]));
    } catch {
      // Storage full/blocked — the tally still holds for this visit.
    }
  }

  /** Keyed by turf, not by token: switching turfs must not carry the tally across. */
  private myDoorsKey(): string {
    return `${MY_DOORS_KEY_PREFIX}${this.payload()?.turf_id ?? this.token}`;
  }

  private restoreMyDoors(): void {
    try {
      const raw = localStorage.getItem(this.myDoorsKey());
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      this.myDoorIds.set(new Set(parsed.filter((v): v is string => typeof v === 'string')));
    } catch {
      // Corrupt/blocked storage — start the tally fresh rather than crash.
    }
  }

  private restoreQueue(): void {
    this.blocked.set(readStoredList(BLOCKED_KEY, isBlockedOp));
    this.adoptLegacyQueue();
    const entries = readStoredList(QUEUE_KEY, isQueuedOp);
    this.localOps.set(entries);
    this.queue.set(entries);
  }

  /** Adopt a queue written under the old per-token key, then retire that key. */
  private adoptLegacyQueue(): void {
    if (!this.token) return;
    const legacyKey = `${LEGACY_QUEUE_KEY_PREFIX}${this.token}`;
    const legacy = readStoredList(legacyKey, isQueuedOp);
    if (legacy.length === 0) return;
    // Removed only once the new key holds them.
    if (tryStore(QUEUE_KEY, [...readStoredList(QUEUE_KEY, isQueuedOp), ...legacy])) {
      localStorage.removeItem(legacyKey);
    }
  }

  /**
   * The temp person ids a `person_create` still sitting in the queue will produce.
   *
   * This is the whole test for "can this dependency ever resolve?". A queued op naming a
   * temp person that no queued `person_create` produces is waiting on something that no
   * longer exists — a fact about the queue, not a guess. It needs no attempt counter and
   * no clock, so it cannot drop a result early because the network was slow, and it
   * cannot leave a phone wedged while a timer runs down. It also covers the phones
   * already stuck in the field, whose `person_create` was dequeued by an earlier build.
   */
  private producibleTempPersonIds(): ReadonlySet<string> {
    const out = new Set<string>();
    for (const entry of this.queue()) {
      if (entry.op.type !== 'person_create') continue;
      const temp = entry.temp_person_id;
      if (temp != null) out.add(temp);
    }
    return out;
  }

  /** Queue entries waiting on a person nobody will ever create. */
  private unresolvableEntries(): QueuedOp[] {
    const producible = this.producibleTempPersonIds();
    return this.queue().filter((entry) => {
      // A held draft is still being edited; pulling it out from under the open screen
      // would strand the volunteer's next tap. It is judged once its screen closes.
      if (this.heldOpIds().has(entry.op.op_id)) return false;
      const personId = opPersonId(entry.op);
      return personId != null && isTempPersonId(personId) && !producible.has(personId);
    });
  }

  /**
   * Take unresolvable results off the queue and put them in front of the volunteer.
   *
   * The backstop that does not need the server: a phone that wedged before the ledger
   * stored op results has no fix coming from the other end, so the app has to notice on
   * its own. Dropping them silently would be the same bug wearing a different face, so
   * every one of them lands in `blocked` with what it was and why it stopped.
   */
  private quarantineUnresolvable(): void {
    const stuck = this.unresolvableEntries();
    if (stuck.length === 0) return;
    const ids = new Set(stuck.map((entry) => entry.op.op_id));
    this.queue.update((q) => q.filter((entry) => !ids.has(entry.op.op_id)));
    this.localOps.update((l) => l.filter((entry) => !ids.has(entry.op.op_id)));
    for (const entry of stuck) this.block(entry, UNRESOLVABLE_REASON, false);
    this.persistQueue();
    this.announceHeld(stuck);
  }

  /** Hold results the server could no longer recognize as a repeat — see `MAX_SEND_AGE_MS`. */
  private quarantineTooOld(): void {
    const oldest = Date.now() - MAX_SEND_AGE_MS;
    const old = this.queue().filter(({ op }) => op.recorded_at != null && new Date(op.recorded_at).getTime() < oldest);
    if (old.length === 0) return;
    const ids = new Set(old.map((entry) => entry.op.op_id));
    for (const entry of old) this.block(entry, TOO_OLD_REASON, false);
    this.queue.update((q) => q.filter((entry) => !ids.has(entry.op.op_id)));
    this.localOps.update((l) => l.filter((entry) => !ids.has(entry.op.op_id)));
    this.persistQueue();
    this.announceHeld(old);
  }

  /** Not mid-edit on an open survey screen, and not waiting on a person still being created. */
  private isSendable(entry: QueuedOp, producible: ReadonlySet<string>): boolean {
    // A held draft is mid-edit on an open survey screen; it travels once released.
    if (this.heldOpIds().has(entry.op.op_id)) return false;
    const personId = opPersonId(entry.op);
    return !(personId != null && isTempPersonId(personId) && producible.has(personId));
  }

  /**
   * The turf of the first queued result that can be sent now, leaving out turfs this pass has
   * already given up on. Null when nothing is left to try.
   */
  private nextTurfToSend(deferred: ReadonlySet<string>): string | null {
    const producible = this.producibleTempPersonIds();
    for (const entry of this.queue()) {
      const key = turfKeyOf(entry);
      if (!deferred.has(key) && this.isSendable(entry, producible)) return key;
    }
    return null;
  }

  /**
   * The next batch to send for one turf: its entries in the order they were recorded, skipping
   * any still waiting on a `person_create` ahead of them in the queue.
   *
   * Skipping rather than stopping is the point. One held-back entry used to end the scan,
   * so a single unresolvable result at the head froze every unrelated door recorded after
   * it. The held-back entry travels in a later batch, once its person has an id.
   *
   * One turf per batch because each batch posts to one turf's endpoint, and a queue can span
   * turfs after a mid-shift switch. Entries for other turfs are passed over, not stopped at:
   * they are sent in their own turn whatever happens to this turf's batch.
   *
   * Capped at `limit`, which is at most the server's per-POST limit: a batch over it is
   * rejected whole by the request schema, and since nothing here would shrink it, the phone
   * re-sent the same over-limit body forever. The overflow travels in the next batch.
   */
  private sendableBatch(turfKey: string, limit: number): QueuedOp[] {
    const producible = this.producibleTempPersonIds();
    const out: QueuedOp[] = [];
    for (const entry of this.queue()) {
      if (out.length >= limit) break;
      if (turfKeyOf(entry) !== turfKey || !this.isSendable(entry, producible)) continue;
      out.push(entry);
    }
    return out;
  }

  /** The server created the person — swap the temp id everywhere it appears. */
  private swapTempId(tempId: string, realId: string): void {
    const swap = (entries: QueuedOp[]): QueuedOp[] =>
      entries.map((entry) => {
        let next = entry;
        if (entry.temp_person_id === tempId) next = { ...next, temp_person_id: realId };
        const op = next.op;
        if (op.type === 'survey' && op.payload.person_id != null && String(op.payload.person_id) === tempId) {
          next = { ...next, op: { ...op, payload: { ...op.payload, person_id: realId } } };
        } else if (op.type === 'person_result' && String(op.payload.person_id) === tempId) {
          next = { ...next, op: { ...op, payload: { ...op.payload, person_id: realId } } };
        }
        return next;
      });
    this.localOps.update(swap);
    this.queue.update(swap);
    // Keep an open survey view pointed at the person after their id changes.
    const view = this.view();
    if (view.kind === 'survey' && view.person_id === tempId) {
      this.view.set({ ...view, person_id: realId });
    }
  }
}
