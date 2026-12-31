import { TooManyRequestsError } from '../errors/app-errors';

export interface KeyedLimits {
  /** Pieces of work of one key that run at the same time. */
  running: number;
  /** How many more may wait. Above this a caller is refused at once. */
  waiting: number;
  /** How long one may wait before it is refused. */
  waitMs: number;
  /** What a refused caller is told. */
  message: string;
}

interface Entry {
  running: number;
  /** In the order in which they arrived. Calling one lets it start. */
  waiting: Set<() => void>;
}

/**
 * Lets only a few pieces of work of one key run at the same time; the next ones wait their turn, first
 * come first served. Keys do not affect each other. The count is per process.
 */
export class KeyedLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly limits: KeyedLimits) {}

  /**
   * Waits for a place. Resolves with the function that gives it back, which must be called when the
   * work has ended, however it ended. Rejects with the reason of `signal` when that is aborted first.
   */
  public async take(key: string, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    const entry = this.entryOf(key);
    if (entry.running < this.limits.running) entry.running++;
    else if (entry.waiting.size >= this.limits.waiting) throw new TooManyRequestsError(this.limits.message);
    else await this.waitForTurn(entry, signal);
    return this.placeOf(key, entry);
  }

  /** Takes a place without waiting, even above the limit. For work that already had one and goes on. */
  public takeAtOnce(key: string): () => void {
    const entry = this.entryOf(key);
    entry.running++;
    return this.placeOf(key, entry);
  }

  private entryOf(key: string): Entry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { running: 0, waiting: new Set() };
      this.entries.set(key, entry);
    }
    return entry;
  }

  /** Resolves once a place was handed over; `running` then already counts this caller. */
  private waitForTurn(entry: Entry, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const stopWaiting = (): void => {
        entry.waiting.delete(start);
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const start = (): void => {
        stopWaiting();
        resolve();
      };
      const onAbort = (): void => {
        stopWaiting();
        reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'));
      };
      const timer = setTimeout(() => {
        stopWaiting();
        reject(new TooManyRequestsError(this.limits.message));
      }, this.limits.waitMs);
      signal?.addEventListener('abort', onAbort);
      entry.waiting.add(start);
    });
  }

  private placeOf(key: string, entry: Entry): () => void {
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      entry.running--;
      const [next] = entry.waiting;
      if (next && entry.running < this.limits.running) {
        entry.running++;
        next();
      }
      if (entry.running === 0) this.entries.delete(key);
    };
  }
}
