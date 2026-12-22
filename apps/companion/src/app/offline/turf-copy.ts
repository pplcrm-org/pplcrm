import type { CompanionTurfPayload } from '@common/companion';

/**
 * The one copy of a turf kept on the phone, so that the app can be reloaded with no signal.
 *
 * It holds residents' names and addresses, so:
 * - there is only ever one, under one key, replaced by each successful sync;
 * - it opens only for the device session that saved it, and through the link that saved it;
 * - its age is checked every time it is read, not only by a timer, because no timer runs while
 *   the app is closed;
 * - losing the session deletes it (see `CompanionSessionService.clearSession`).
 *
 * Unsent results are NOT here. They are kept under their own keys by `CanvassStore` and outlive
 * this copy, because deleting the turf must not delete work that has not reached pplCRM.
 */

const COPY_KEY = 'pc-canvass-turf';
const COPY_VERSION = 1;
export const TURF_COPY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface TurfCopyOwner {
  /** The device-session token. Only a fingerprint of it is stored with the copy. */
  session: string;
  /** The token in the page address (`/t/:token`), or null on `/canvass`. */
  link: string | null;
}

export interface TurfCopy {
  payload: CompanionTurfPayload;
  savedAt: Date;
}

interface StoredCopy {
  v: typeof COPY_VERSION;
  saved_at: number;
  session: string;
  link: string | null;
  payload: CompanionTurfPayload;
}

/**
 * A short one-way label (32-bit FNV-1a) for telling two secrets apart without storing either
 * again. It is a comparison label, not protection: the real check is made by the server.
 */
export function fingerprint(secret: string): string {
  const FNV_OFFSET = 0x811c9dc5;
  const FNV_PRIME = 0x01000193;
  let hash = FNV_OFFSET;
  for (let i = 0; i < secret.length; i++) hash = Math.imul(hash ^ secret.charCodeAt(i), FNV_PRIME);
  return (hash >>> 0).toString(16);
}

export function isTurfPayload(value: unknown): value is CompanionTurfPayload {
  if (value == null || typeof value !== 'object') return false;
  const candidate = value as { turf_id?: unknown; households?: unknown };
  return typeof candidate.turf_id === 'string' && Array.isArray(candidate.households);
}

/** True when data from `savedAt` may no longer be used. A time in the future counts as too old. */
export function isTurfTooOld(savedAt: number): boolean {
  const age = Date.now() - savedAt;
  return !(age >= 0 && age < TURF_COPY_MAX_AGE_MS);
}

/** Returns false when the browser would not store it. */
export function saveTurfCopy(owner: TurfCopyOwner, payload: CompanionTurfPayload, savedAt: Date): boolean {
  const copy: StoredCopy = {
    v: COPY_VERSION,
    saved_at: savedAt.getTime(),
    session: fingerprint(owner.session),
    link: owner.link == null ? null : fingerprint(owner.link),
    // Who else is on which street is out of date within minutes and names other volunteers.
    payload: { ...payload, segment_claims: [] },
  };
  try {
    localStorage.setItem(COPY_KEY, JSON.stringify(copy));
    return true;
  } catch {
    // The previous copy must not stay behind looking like the latest one.
    deleteTurfCopy();
    return false;
  }
}

/**
 * The copy, if this session may open it through this link. `/canvass` carries no link, so there
 * the session alone decides. Pass `turfId` to accept only that turf.
 */
export function readTurfCopy(owner: TurfCopyOwner, turfId: string | null = null): TurfCopy | null {
  const copy = readUsable();
  if (!copy) return null;
  if (copy.session !== fingerprint(owner.session)) {
    deleteTurfCopy();
    return null;
  }
  if (owner.link != null && copy.link !== fingerprint(owner.link)) return null;
  if (turfId != null && copy.payload.turf_id !== turfId) return null;
  return { payload: copy.payload, savedAt: new Date(copy.saved_at) };
}

export function deleteTurfCopy(): void {
  try {
    localStorage.removeItem(COPY_KEY);
  } catch {
    // Storage is blocked, so there is no copy.
  }
}

/** Delete the copy if it is too old, damaged, or for an assignment that has ended. */
export function purgeTurfCopy(): void {
  readUsable();
}

function readUsable(): StoredCopy | null {
  try {
    const raw = localStorage.getItem(COPY_KEY);
    if (raw == null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (isStoredCopy(parsed) && !isTurfTooOld(parsed.saved_at) && !hasEnded(parsed.payload)) return parsed;
  } catch {
    // Damaged, or storage is blocked.
  }
  deleteTurfCopy();
  return null;
}

function hasEnded(payload: CompanionTurfPayload): boolean {
  return payload.expires_at != null && new Date(payload.expires_at).getTime() <= Date.now();
}

function isStoredCopy(value: unknown): value is StoredCopy {
  if (value == null || typeof value !== 'object') return false;
  const c = value as { [K in keyof StoredCopy]?: unknown };
  return (
    c.v === COPY_VERSION &&
    typeof c.saved_at === 'number' &&
    typeof c.session === 'string' &&
    (c.link === null || typeof c.link === 'string') &&
    isTurfPayload(c.payload)
  );
}
