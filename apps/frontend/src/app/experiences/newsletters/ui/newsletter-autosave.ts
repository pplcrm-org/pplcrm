import { signal } from '@angular/core';

/** How long after the last change the draft is saved. */
export const AUTOSAVE_DELAY_MS = 3_000;
/**
 * The longest a change waits while the user keeps typing without a pause. With the save itself this
 * keeps the work a closed tab can lose to about 30 seconds.
 */
export const AUTOSAVE_MAX_WAIT_MS = 20_000;
/** How long after a failed save the next attempt is made when nothing else changes. */
export const AUTOSAVE_RETRY_MS = 30_000;

/** The result of one save attempt. `reason` is a sentence the status line shows as it is. */
export type AutosaveOutcome =
  | { ok: true; /** A save by hand took a scheduled newsletter off the calendar. */ scheduleCancelled?: boolean }
  | { ok: false; reason: string };

/** What the status line says. */
export type AutosaveState =
  /** Nothing has been saved automatically yet and nothing is waiting. */
  | { kind: 'idle' }
  /** There are unsaved changes; a save is scheduled. */
  | { kind: 'pending' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: Date }
  | { kind: 'failed'; reason: string };

/** What the autosave needs from the wizard. */
export interface AutosaveHost {
  /** True while the wizard holds changes that are not saved. */
  isDirty(): boolean;
  /**
   * Null when a save may run now, otherwise why not (a send is in progress, the leave prompt is
   * open). A blocked save is tried again after AUTOSAVE_DELAY_MS.
   */
  blockedReason(): string | null;
  /** Saves the draft without closing the wizard and without a toast. */
  save(): Promise<AutosaveOutcome>;
}

/**
 * Saves the newsletter wizard's draft a few seconds after the user stops changing it.
 *
 * The wizard calls `changed()` on every edit and `savedElsewhere()` after a save of its own (Save
 * draft, the leave prompt). The status line reads `state`. Failures are reported only through
 * `state`, never as a toast, because the next attempt follows a few seconds later.
 */
export class DraftAutosave {
  private readonly _state = signal<AutosaveState>({ kind: 'idle' });
  public readonly state = this._state.asReadonly();

  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private maxWaitTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private disposed = false;

  constructor(private readonly host: AutosaveHost) {}

  /** Records a change: the save waits for a pause in the changes, but never longer than the max wait. */
  public changed(): void {
    if (this.disposed) return;
    // A failure stays on screen until the next attempt, so the user is not told "saving shortly"
    // about a save that is failing.
    const current = this._state().kind;
    if (current !== 'failed' && current !== 'saving') this._state.set({ kind: 'pending' });
    clearTimeout(this.retryTimer);
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => void this.run(), AUTOSAVE_DELAY_MS);
    this.maxWaitTimer ??= setTimeout(() => void this.run(), AUTOSAVE_MAX_WAIT_MS);
  }

  /** The wizard saved the draft itself. Only changes made while that save ran are still waiting. */
  public savedElsewhere(at: Date = new Date()): void {
    if (this.disposed) return;
    this.clearTimers();
    this._state.set({ kind: 'saved', at });
    if (this.host.isDirty()) this.changed();
  }

  /** Stops every timer; nothing runs after this. */
  public dispose(): void {
    this.disposed = true;
    this.clearTimers();
  }

  private async run(): Promise<void> {
    this.clearTimers();
    if (this.disposed || this.running) return;
    if (!this.host.isDirty()) {
      // Saved by other means in the meantime (Save draft, a send).
      if (this._state().kind === 'pending') this._state.set({ kind: 'idle' });
      return;
    }
    if (this.host.blockedReason() !== null) {
      this.debounceTimer = setTimeout(() => void this.run(), AUTOSAVE_DELAY_MS);
      return;
    }

    this.running = true;
    this._state.set({ kind: 'saving' });
    let outcome: AutosaveOutcome;
    try {
      outcome = await this.host.save();
    } catch {
      outcome = { ok: false, reason: 'Something went wrong while saving.' };
    } finally {
      this.running = false;
    }
    if (this.disposed) return;

    if (!outcome.ok) {
      this._state.set({ kind: 'failed', reason: outcome.reason });
      this.retryTimer = setTimeout(() => void this.run(), AUTOSAVE_RETRY_MS);
      return;
    }
    this._state.set({ kind: 'saved', at: new Date() });
    // Changes made while the save was in flight are not in it; they get a save of their own.
    if (this.host.isDirty()) this.changed();
  }

  private clearTimers(): void {
    clearTimeout(this.debounceTimer);
    clearTimeout(this.maxWaitTimer);
    clearTimeout(this.retryTimer);
    this.debounceTimer = undefined;
    this.maxWaitTimer = undefined;
    this.retryTimer = undefined;
  }
}

/** The autosave line next to Save draft: its words and its colour. */
export interface AutosaveStatusView {
  tone: 'muted' | 'success' | 'warning' | 'error';
  text: string;
}

const UNSAVED: AutosaveStatusView = { tone: 'warning', text: 'Unsaved changes. Saving in a few seconds.' };

/**
 * What the status line says for an autosave state. `dirty` is the wizard's own flag: it can be set
 * again after a save (a newer change), and then the line must not still say "Saved". Returns null
 * when there is nothing to say (a new newsletter that has not been changed yet).
 */
export function autosaveStatusView(
  state: AutosaveState,
  dirty: boolean,
  isEditing: boolean,
  timeFormatter: Intl.DateTimeFormat,
): AutosaveStatusView | null {
  switch (state.kind) {
    case 'saving':
      return { tone: 'muted', text: 'Saving…' };
    case 'failed':
      return {
        tone: 'error',
        text: `Not saved. ${state.reason} Trying again in ${AUTOSAVE_RETRY_MS / 1000} seconds.`,
      };
    case 'pending':
      return UNSAVED;
    case 'saved':
      return dirty ? UNSAVED : { tone: 'success', text: `Saved at ${timeFormatter.format(state.at)}` };
    case 'idle':
      if (dirty) return UNSAVED;
      return isEditing ? { tone: 'muted', text: 'No unsaved changes' } : null;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}
