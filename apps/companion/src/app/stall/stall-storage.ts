import type { StallConfig } from '@common/companion';

/**
 * What sign-up sheet mode keeps on the tablet, in the browser's storage.
 *
 * Two things, kept apart on purpose. The entries waiting to upload must survive everything short of
 * the server confirming them: a reload, a sign-out, leaving sign-up mode. The state of the mode
 * itself (which link, the form, the PIN) is thrown away when the volunteer leaves.
 */

/** Entries members of the public submitted that the server has not confirmed yet. */
export const STALL_QUEUE_KEY = 'pc-stall-queue';
/** The sign-up sheet this tablet is showing. */
export const STALL_STATE_KEY = 'pc-stall-state';

export interface StallQueuedEntry {
  /** Made when the person pressed submit. The server applies one id once, however often it arrives. */
  op_id: string;
  /** The tablet's clock when the person pressed submit. */
  submitted_at: string;
  answers: Record<string, string>;
  /** The link the entry was made with. */
  code: string;
  /**
   * The volunteer's device session at that moment. An entry is uploaded with the session that took
   * it, so the server knows whose tablet it was, also after someone else signs in on it.
   */
  session: string;
  /** The server said it will not take this entry any more. It stays here until staff restore access. */
  refused?: true;
  /** Why, when the entry itself is at fault (an answer too long, for example). Shown to the volunteer. */
  refused_reason?: string;
}

export interface StallState {
  code: string;
  /** The form as last loaded, so the sheet opens with no connection. */
  config: StallConfig | null;
  /**
   * The PIN the volunteer chose for leaving sign-up mode. Stored as typed: four digits have ten
   * thousand values, so no way of scrambling them here would keep them from someone who can read
   * this storage. It keeps a passer-by at the screen out, which is what it is for.
   */
  pin: string | null;
}

function isAnswers(value: unknown): value is Record<string, string> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((answer) => typeof answer === 'string');
}

export function isQueuedEntry(value: unknown): value is StallQueuedEntry {
  if (value == null || typeof value !== 'object') return false;
  const entry = value as { [K in keyof StallQueuedEntry]?: unknown };
  return (
    typeof entry.op_id === 'string' &&
    typeof entry.submitted_at === 'string' &&
    typeof entry.code === 'string' &&
    typeof entry.session === 'string' &&
    (entry.refused === undefined || entry.refused === true) &&
    (entry.refused_reason === undefined || typeof entry.refused_reason === 'string') &&
    isAnswers(entry.answers)
  );
}

/** The stored queue. Never throws: storage that cannot be read gives an empty list. */
export function readQueue(): StallQueuedEntry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STALL_QUEUE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isQueuedEntry) : [];
  } catch {
    return [];
  }
}

/** False when the browser refused the write (storage full or blocked). The caller must say so. */
export function writeQueue(entries: readonly StallQueuedEntry[]): boolean {
  try {
    localStorage.setItem(STALL_QUEUE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

export function readState(): StallState | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STALL_STATE_KEY) ?? 'null');
    if (parsed == null || typeof parsed !== 'object') return null;
    const state = parsed as { [K in keyof StallState]?: unknown };
    if (typeof state.code !== 'string') return null;
    return {
      code: state.code,
      config: state.config != null && typeof state.config === 'object' ? (state.config as StallConfig) : null,
      pin: typeof state.pin === 'string' ? state.pin : null,
    };
  } catch {
    return null;
  }
}

export function writeState(state: StallState | null): void {
  try {
    if (state) localStorage.setItem(STALL_STATE_KEY, JSON.stringify(state));
    else localStorage.removeItem(STALL_STATE_KEY);
  } catch {
    // Without storage the sheet still works until the page is reloaded.
  }
}
