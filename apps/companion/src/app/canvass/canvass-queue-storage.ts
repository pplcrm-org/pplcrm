import type { CompanionOpType } from '@common/companion';
import { CompanionOpObj } from '@common/companion';

import { isTempPersonId } from './canvass-derive';
import type { BlockedOp, QueuedOp } from './canvass-store.types';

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
export const QUEUE_KEY = 'pc-canvass-queue';
/** Pre-2026-07-28 per-token keys, adopted once so a deploy never eats an offline shift. */
export const LEGACY_QUEUE_KEY_PREFIX = 'pc-canvass-queue:';
/**
 * Results that came off the queue without syncing. Persisted like the queue, because a
 * reload must not be the thing that finally destroys work the app already told the
 * volunteer it was holding for them.
 */
export const BLOCKED_KEY = 'pc-canvass-blocked';
/**
 * Which browser tab may write to storage: the one that opened the app last.
 *
 * Every tab keeps the whole queue in memory and writes the whole queue, so two tabs writing in
 * turn would erase each other's results. Holding one writer is simpler than merging.
 */
export const TAB_KEY = 'pc-canvass-tab';

/**
 * Queue entries written before ops carried their turf have no `turf_id`; they travel as one
 * group, to whichever turf is open. A real turf id is never the empty string.
 */
export const NO_TURF_KEY = '';

export function turfKeyOf(entry: QueuedOp): string {
  return entry.turf_id ?? NO_TURF_KEY;
}

/**
 * Doors THIS device logged this shift.
 *
 * Kept separately from the queue because the queue empties as results sync, while
 * "what you personally did today" must survive syncing. It matters now that several
 * volunteers can walk one turf at once: the turf payload carries everyone's knocks,
 * so turf-wide totals would otherwise be shown back to one volunteer as their own.
 */
export const MY_DOORS_KEY_PREFIX = 'pc-canvass-mydoors:';

/** When this volunteer last pressed the start button under the note about their location. */
export const LOCATION_TOLD_KEY = 'pc-canvass-location-told';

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

export function isQueuedOp(value: unknown): value is QueuedOp {
  if (value == null || typeof value !== 'object') return false;
  const candidate = value as { [K in keyof QueuedOp]?: unknown };
  if (typeof candidate.label !== 'string') return false;
  if (candidate.temp_person_id !== undefined && typeof candidate.temp_person_id !== 'string') return false;
  if (candidate.turf_id !== undefined && typeof candidate.turf_id !== 'string') return false;
  if (candidate.by !== undefined && typeof candidate.by !== 'string') return false;
  if (candidate.volunteer_id !== undefined && typeof candidate.volunteer_id !== 'string') return false;
  if (candidate.session !== undefined && typeof candidate.session !== 'string') return false;
  if (candidate.editing_at !== undefined && typeof candidate.editing_at !== 'number') return false;
  if (candidate.unanswered !== undefined && typeof candidate.unanswered !== 'number') return false;
  return isStorableOp(candidate.op);
}

export function isBlockedOp(value: unknown): value is BlockedOp {
  if (value == null || typeof value !== 'object') return false;
  const candidate = value as { entry?: unknown; reason?: unknown; retryable?: unknown };
  if (typeof candidate.reason !== 'string') return false;
  if (typeof candidate.retryable !== 'boolean') return false;
  return isQueuedOp(candidate.entry);
}

/** The entries stored under a key that pass `guard`. Never throws. */
export function readStoredList<T>(key: string, guard: (value: unknown) => value is T): T[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(guard) : [];
  } catch {
    // Corrupt or blocked storage — start empty rather than crash.
    return [];
  }
}

export function tryStore(key: string, entries: readonly unknown[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}
