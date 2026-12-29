import type { CheckinOpType, CheckinPayload, CheckinRefusal } from '@common/companion';

/**
 * What event check-in keeps on the phone, in the browser's storage.
 *
 * Two kinds of thing, kept apart on purpose. The changes waiting to be sent (and the ones the
 * server refused) must stay until the server has answered for each of them by id, or the volunteer
 * removes them. The copy of the guest list is other people's names: it goes when the link ends,
 * when the session that loaded it goes, and when the server says the link no longer works.
 */

/** Check-ins, undos and walk-ins the server has not confirmed. One list per device. */
export const CHECKIN_QUEUE_KEY = 'pc-checkin-queue';
/** Changes the server refused. Kept so the volunteer can read why and decide. */
export const CHECKIN_HELD_KEY = 'pc-checkin-held';
/** The guest list as last loaded, so the page opens with no connection. */
export const CHECKIN_COPY_KEY = 'pc-checkin-copy';

/** The id a walk-in has on this phone until the server has answered with its own. */
export const TEMP_GUEST_PREFIX = 'tmp-';

export function isTempGuestId(id: string): boolean {
  return id.startsWith(TEMP_GUEST_PREFIX);
}

export interface QueuedCheckin {
  op: CheckinOpType;
  /** The link the change was made with. */
  code: string;
  /** The volunteer's device session at that moment. A change is sent with the session that made it. */
  session: string;
  /** The guest's name, for the lists of waiting and refused changes. */
  label: string;
  /** For a walk-in: the id its row has on this phone. */
  temp_id?: string;
  /**
   * A request that carried this change was started while the phone had a connection, as far as the
   * browser knew. The server may hold the change even when no answer came back, so it can no longer be
   * taken back by deleting it here.
   */
  sent?: boolean;
}

export interface HeldCheckin {
  entry: QueuedCheckin;
  /** Why the server refused it, in its own words. */
  reason: string;
  /** Set where the phone offers something to do about it. */
  refusal?: CheckinRefusal;
}

export interface CheckinCopy {
  code: string;
  /** The device session that loaded the list. Another session never reads it. */
  session: string;
  saved_at: string;
  payload: CheckinPayload;
}

const OP_TYPES: readonly string[] = ['check_in', 'undo_check_in', 'walk_in'];

function isOp(value: unknown): value is CheckinOpType {
  if (value == null || typeof value !== 'object') return false;
  const op = value as { op_id?: unknown; type?: unknown; payload?: unknown };
  return (
    typeof op.op_id === 'string' &&
    typeof op.type === 'string' &&
    OP_TYPES.includes(op.type) &&
    op.payload != null &&
    typeof op.payload === 'object'
  );
}

export function isQueuedCheckin(value: unknown): value is QueuedCheckin {
  if (value == null || typeof value !== 'object') return false;
  const entry = value as { [K in keyof QueuedCheckin]?: unknown };
  return (
    typeof entry.code === 'string' &&
    typeof entry.session === 'string' &&
    typeof entry.label === 'string' &&
    (entry.temp_id === undefined || typeof entry.temp_id === 'string') &&
    (entry.sent === undefined || typeof entry.sent === 'boolean') &&
    isOp(entry.op)
  );
}

export function isHeldCheckin(value: unknown): value is HeldCheckin {
  if (value == null || typeof value !== 'object') return false;
  const held = value as { entry?: unknown; reason?: unknown };
  return typeof held.reason === 'string' && isQueuedCheckin(held.entry);
}

function readList<T>(key: string, guard: (value: unknown) => value is T): T[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(guard) : [];
  } catch {
    // Storage that cannot be read gives an empty list, never a crash at the door.
    return [];
  }
}

function writeList(key: string, entries: readonly unknown[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

export function readQueue(): QueuedCheckin[] {
  return readList(CHECKIN_QUEUE_KEY, isQueuedCheckin);
}

/** False when the browser refused the write (storage full or blocked). The caller must say so. */
export function writeQueue(entries: readonly QueuedCheckin[]): boolean {
  return writeList(CHECKIN_QUEUE_KEY, entries);
}

export function readHeld(): HeldCheckin[] {
  return readList(CHECKIN_HELD_KEY, isHeldCheckin);
}

export function writeHeld(entries: readonly HeldCheckin[]): boolean {
  return writeList(CHECKIN_HELD_KEY, entries);
}

function isCopy(value: unknown): value is CheckinCopy {
  if (value == null || typeof value !== 'object') return false;
  const copy = value as { [K in keyof CheckinCopy]?: unknown };
  if (typeof copy.code !== 'string' || typeof copy.session !== 'string' || typeof copy.saved_at !== 'string') {
    return false;
  }
  const payload = copy.payload as Partial<CheckinPayload> | null | undefined;
  return (
    payload != null &&
    typeof payload === 'object' &&
    typeof payload.ends_at === 'string' &&
    Array.isArray(payload.guests) &&
    Array.isArray(payload.ticket_types) &&
    payload.event != null
  );
}

export function deleteCopy(): void {
  try {
    localStorage.removeItem(CHECKIN_COPY_KEY);
  } catch {
    // Storage is blocked, so nothing was stored.
  }
}

/** What is stored as the guest list, whatever it is. Null when nothing is, or it cannot be read. */
function storedCopy(): unknown {
  try {
    return JSON.parse(localStorage.getItem(CHECKIN_COPY_KEY) ?? 'null');
  } catch {
    return null;
  }
}

/** Whether a stored guest list may still be on this phone for this session. */
function mayStay(copy: unknown, session: string | null, now: Date): copy is CheckinCopy {
  return isCopy(copy) && session != null && copy.session === session && new Date(copy.payload.ends_at) > now;
}

/**
 * The stored guest list of `code` for this session. Null, and the copy deleted, when it belongs to
 * another session or when the link has ended.
 */
export function readCopy(code: string, session: string | null, now: Date = new Date()): CheckinCopy | null {
  const copy = storedCopy();
  if (copy == null) return null;
  if (!mayStay(copy, session, now)) {
    deleteCopy();
    return null;
  }
  return copy.code === code ? copy : null;
}

/**
 * Deletes a guest list that may no longer be on this phone: its link has ended, or the session that
 * loaded it is not the one signed in. Runs whenever the check-in page opens, for whichever link.
 */
export function purgeCopy(session: string | null, now: Date = new Date()): void {
  const copy = storedCopy();
  if (copy != null && !mayStay(copy, session, now)) deleteCopy();
}

export function writeCopy(copy: CheckinCopy): boolean {
  try {
    localStorage.setItem(CHECKIN_COPY_KEY, JSON.stringify(copy));
    return true;
  } catch {
    return false;
  }
}
