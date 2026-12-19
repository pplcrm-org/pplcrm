import { logger } from '../../../logger';

/**
 * How many syncs may try to save one message before it is given up on. Syncs run every 10 minutes,
 * so a message gets well over an hour. A try costs one provider request, a skipped message is
 * missing for good, hence the generous number.
 */
export const MAX_SAVE_TRIES = 10;

/**
 * Where the lists live inside the stored position JSON (`delta_link`), beside the folder names.
 * A folder's list and its position must be written as one value: two runs of the same mailbox can
 * overlap, and whichever saves last must leave a position and a list that describe the same moment.
 */
const RETRY_KEY = '_retry';

/** Message id → how many syncs have already failed to save it. */
type TriesById = Record<string, number>;

export interface SyncState<TPosition> {
  positions: Record<string, TPosition>;
  retries: Record<string, TriesById>;
}

/** The provider turned the request away for reasons that have nothing to do with the message. */
export class ProviderRefusedError extends Error {
  public override readonly name = 'ProviderRefusedError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read the stored position JSON. Nothing stored, unreadable text, or the `_needs_full_sync` marker
 * (set on reconnect and by "Re-sync recent mail") all give an empty state, which makes every folder
 * start again from the initial window.
 */
export function parseSyncState<TPosition>(
  stored: string | null,
  isPosition: (value: unknown) => value is TPosition,
): SyncState<TPosition> {
  const state: SyncState<TPosition> = { positions: {}, retries: {} };
  if (!stored) return state;

  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return state;
  }
  if (!isRecord(parsed) || parsed['_needs_full_sync']) return state;

  for (const [folder, value] of Object.entries(parsed)) {
    if (folder !== RETRY_KEY && isPosition(value)) state.positions[folder] = value;
  }

  const lists = parsed[RETRY_KEY];
  if (isRecord(lists)) {
    for (const [folder, list] of Object.entries(lists)) {
      if (!isRecord(list)) continue;
      const tries: TriesById = {};
      for (const [id, count] of Object.entries(list)) {
        if (typeof count === 'number') tries[id] = count;
      }
      state.retries[folder] = tries;
    }
  }
  return state;
}

export function serializeSyncState<TPosition>(state: SyncState<TPosition>): string {
  const lists = Object.entries(state.retries).filter(([, tries]) => Object.keys(tries).length > 0);
  return JSON.stringify({
    ...state.positions,
    ...(lists.length > 0 ? { [RETRY_KEY]: Object.fromEntries(lists) } : {}),
  });
}

/**
 * The messages of one folder that could not be saved yet, for the length of one sync run.
 *
 * The folder's position moves on even when a message fails, so newer mail is never held up and the
 * range is not fetched again. The failed message is remembered here by id and fetched by id on
 * later runs, until it is saved, has left the folder, or has used MAX_SAVE_TRIES.
 */
export class FolderRetryList {
  private readonly before: ReadonlyMap<string, number>;
  private readonly pending: Map<string, number>;
  private readonly handled = new Set<string>();

  constructor(stored: TriesById | undefined) {
    this.before = new Map(Object.entries(stored ?? {}));
    this.pending = new Map(this.before);
  }

  /** Ids carried over from earlier runs that this run has not dealt with yet. */
  public untriedIds(): string[] {
    return [...this.before.keys()].filter((id) => !this.handled.has(id));
  }

  /** Saved, or no longer in the folder: nothing left to do for it. */
  public resolve(id: string): void {
    this.handled.add(id);
    this.pending.delete(id);
  }

  /** Keep for a later run without using up a try. */
  public postpone(ids: readonly string[]): void {
    for (const id of ids) {
      if (!this.pending.has(id)) this.pending.set(id, 0);
    }
  }

  /**
   * Count a failed save. Counted from the number the run started with, so a message that is listed
   * twice in one run (a Graph walk that restarts) uses one try, not two.
   */
  public recordFailure(id: string): { tries: number; skipped: boolean } {
    const tries = (this.before.get(id) ?? 0) + 1;
    const skipped = tries >= MAX_SAVE_TRIES;
    this.handled.add(id);
    if (skipped) this.pending.delete(id);
    else this.pending.set(id, tries);
    return { tries, skipped };
  }

  public toJSON(): TriesById {
    return Object.fromEntries(this.pending);
  }
}

/**
 * What may be logged about a failed save. The error's own message and properties are left out: a
 * Postgres error can carry the whole rejected row, which holds addresses and message text.
 */
function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { errorName: typeof err };
  const code: unknown = 'code' in err ? err.code : undefined;
  const frames = (err.stack ?? '').split('\n').filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line));
  return { errorName: err.name, errorCode: code, errorAt: frames.map((line) => line.trim()) };
}

/** Count a failed save against the message's cap and log it, loudly when it is given up on. */
export function recordFailedSave(
  list: FolderRetryList,
  messageId: string,
  err: unknown,
  context: { provider: 'google' | 'ms'; tenantId: string; campaignId: string; folder: string },
): void {
  const { tries, skipped } = list.recordFailure(messageId);
  const details = { ...context, messageId, tries, maxTries: MAX_SAVE_TRIES, ...describeError(err) };
  if (skipped) {
    logger.error(details, 'Mailbox sync gave up on a message: it could not be saved and is skipped from now on');
  } else {
    logger.warn(details, 'Mailbox sync could not save a message; a later sync will try it again');
  }
}
