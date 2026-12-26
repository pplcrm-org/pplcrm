import type { CompanionHousehold, CompanionOpType, KnockResponse } from '@common/companion';

import type { LocalOp } from './canvass-derive';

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
   * Who recorded it: the name results save under, the volunteer's id, and the device session (a
   * fingerprint). The id decides; the name can be corrected by staff, and two volunteers can share it.
   *
   * Unsent results outlive the shift, so the next person to sign in on a shared phone can find
   * somebody else's. Sending those would save them under the wrong name, and listing them would
   * show residents from a turf that person may not be on. Absent on entries from older builds.
   */
  by?: string;
  volunteer_id?: string;
  session?: string;
  /**
   * When the answers of a survey were last changed (ms), while its screen is still open. Stored so that a
   * page reload does not end the survey: see `CanvassStore.resumeSurveyDraft`. Absent once it is closed.
   */
  editing_at?: number;
  /** How many times in a row the server took the request but left this result without an answer. */
  unanswered?: number;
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
  /** Only when the volunteer changed it. Absent means that nobody was asked. */
  senior?: boolean;
  contact_phone: string | null;
  contact_email: string | null;
  subscribe: boolean;
  notes: string | null;
}

/** A survey that a page reload interrupted, and the door as it was before that survey. */
export interface InterruptedSurvey {
  op_id: string;
  draft: SurveyDraft;
  before: CompanionHousehold | null;
}

export interface LastAction {
  op_id: string;
  op: CompanionOpType;
  household_id: string;
  /** It was this volunteer's first result at the door, so taking it back takes the door off their count. */
  countedDoor: boolean;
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

/** How one turf's share of a sync pass ended. */
export type TurfDrain =
  /** Nothing sendable is left for the turf: acked, or set aside for the volunteer. */
  | 'drained'
  /** Its results stay queued; the rest of the pass carries on without it. */
  | 'deferred'
  /** Its results stay queued, and the pass stops — the answer applies to the whole device. */
  | 'stop'
  /** The session was refused; the store has already sent the volunteer back to the gate. */
  | 'session';
