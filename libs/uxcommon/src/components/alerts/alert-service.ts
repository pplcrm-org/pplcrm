import { Service, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';

import { HeldErrors } from './held-errors';

/** How long a toast stays. Warnings say what to do next, so they stay long enough to read. */
const DEFAULT_DURATION_MS = 3000;
const WARNING_DURATION_MS = 6000;
/** The least time a toast with a button stays, so that there is time to reach the button. */
const MIN_ACTION_DURATION_MS = 8000;
/** The least time left after the pointer or the keyboard focus leaves a toast. */
const MIN_RESUME_MS = 1000;

/** The one button of a toast, e.g. Undo. */
export interface AlertAction {
  label: string;
  run: () => void;
}

/** The default for the type; an error has none and stays until it is closed. */
function defaultDuration(type: ALERTTYPE | undefined): number | null {
  if (type === 'error') return null;
  return type === 'warning' ? WARNING_DURATION_MS : DEFAULT_DURATION_MS;
}

export class AlertMessage {
  public readonly visible = signal(true);
  /** How many identical (same text+type) toasts have coalesced into this one (§2). */
  public readonly count = signal(1);

  public readonly action?: AlertAction;
  /** Null stays until it is closed. */
  public duration: number | null;
  /** When the running timer ends, in epoch milliseconds. */
  public endsAt = 0;
  /** The time that was left when the timer was paused. */
  public pausedWithMs = 0;
  public id: string;
  public text: string;
  public timeoutId: NodeJS.Timeout | undefined;
  public type?: ALERTTYPE;

  constructor(init?: Partial<AlertMessage>) {
    Object.assign(this, init);
    this.id = init?.id ?? crypto.randomUUID();
    const duration = init?.duration || defaultDuration(init?.type);
    this.duration = duration && init?.action ? Math.max(duration, MIN_ACTION_DURATION_MS) : duration;
    this.text = init?.text ?? 'Alert';
  }
}

/** Max simultaneous toasts (§2). */
const MAX_TOAST_STACK = 3;

/**
 * The toast that makes room for a new one: the oldest that would have gone by itself, or else the
 * oldest. `list` is newest-first and its first entry is the new toast.
 */
function toastToDrop(list: readonly AlertMessage[]): AlertMessage | undefined {
  const oldestFirst = list.slice(1).reverse();
  return oldestFirst.find((m) => m.duration !== null) ?? oldestFirst[0];
}

@Service()
export class AlertService {
  private readonly alertsSignal = signal<AlertMessage[]>([]);

  /**
   * Epoch-ms deadline until which {@link showError} drops error toasts. Armed by the app on a
   * sign-out redirect: a dead session makes every in-flight query fail with UNAUTHORIZED at once,
   * and each caller would otherwise raise its own misleading "Failed to load …" error — noise that
   * is both wrong (the real cause is the expired session) and redundant with the sign-in redirect.
   * Only errors are muted; info/success toasts (e.g. the "please sign in again" nudge) still show.
   */
  private errorsMutedUntil = 0;

  private readonly heldErrors = inject(HeldErrors);

  public readonly alertList = this.alertsSignal.asReadonly();
  public readonly alerts$ = toObservable(this.alertsSignal);

  public dismiss(id: string): void {
    const alert = this.findById(id);

    if (!alert) return;

    // Clear any pending removal timeout
    clearTimeout(alert.timeoutId);
    alert.timeoutId = undefined;

    alert.visible.set(false);

    // Have to let the animation do its thing first
    setTimeout(() => {
      const next = this.alertsSignal().filter((msg) => msg.id !== id);
      this.alertsSignal.set(next);
    }, 300);
  }

  public getAlerts(): AlertMessage[] {
    return this.alertsSignal();
  }

  /** Stops the timer of a toast that is being read or used. */
  public pause(id: string): void {
    const alert = this.findById(id);
    if (!alert?.timeoutId) return;
    clearTimeout(alert.timeoutId);
    alert.timeoutId = undefined;
    alert.pausedWithMs = alert.endsAt - Date.now();
  }

  /** Lets a paused toast run for the time it had left. */
  public resume(id: string): void {
    const alert = this.findById(id);
    // An error has no timer to go on with.
    if (!alert || alert.duration === null || alert.timeoutId || !alert.visible()) return;
    this.startTimer(alert, Math.max(alert.pausedWithMs, MIN_RESUME_MS));
  }

  /** Runs the button of a toast and closes it. A second press finds it closed and does nothing. */
  public runAction(id: string): void {
    const alert = this.findById(id);
    if (!alert?.action || !alert.visible()) return;
    this.dismiss(id);
    alert.action.run();
  }

  /** Suppress error toasts for the next `ms` (see {@link errorsMutedUntil}). Used on sign-out. */
  public muteErrorsFor(ms: number): void {
    this.errorsMutedUntil = Date.now() + ms;
  }

  public show(alert: Partial<AlertMessage>): void {
    // Coalesce an identical (same text + type) toast into a ×N count with a
    // refreshed timer instead of stacking duplicates (§2). One already fading out is left to go:
    // counting into it would hide the repeat.
    // Two toasts with a button are never the same: each Undo belongs to its own change.
    const existing = alert.action
      ? undefined
      : this.alertsSignal().find((m) => m.text === alert.text && m.type === alert.type && !m.action && m.visible());

    if (existing) {
      existing.count.update((c) => c + 1);
      this.startTimer(existing, existing.duration);
      return;
    }

    const messageWithMeta: AlertMessage = new AlertMessage({ ...alert });
    this.alertsSignal.update((list) => {
      const next = [messageWithMeta, ...list];
      if (next.length <= MAX_TOAST_STACK) return next;
      const dropped = toastToDrop(next);
      clearTimeout(dropped?.timeoutId);
      return next.filter((m) => m !== dropped);
    });
    this.startTimer(messageWithMeta, messageWithMeta.duration);
  }

  /**
   * When this reports a failed request, the general message for that request is left out ({@link HeldErrors}).
   * @param action a button in the toast, e.g. `{ label: 'Try again', run }`.
   */
  public showError(text: string, action?: AlertAction): void {
    // A sign-out in progress mutes the burst of "Failed to load …" toasts its 401s would raise.
    if (Date.now() < this.errorsMutedUntil) return;
    this.show(new AlertMessage({ text: this.heldErrors.matchReport(text), type: 'error', action }));
  }

  public showInfo(text: string): void {
    this.show(new AlertMessage({ text, type: 'info' }));
  }

  /** @param action a button in the toast, e.g. `{ label: 'Undo', run }`. */
  public showSuccess(text: string, action?: AlertAction): void {
    this.show(new AlertMessage({ text, type: 'success', action }));
  }

  /** @param action a button in the toast, e.g. `{ label: 'Review', run }`. */
  public showWarn(text: string, action?: AlertAction): void {
    this.show(new AlertMessage({ text, type: 'warning', action }));
  }

  private startTimer(alert: AlertMessage, duration: number | null): void {
    clearTimeout(alert.timeoutId);
    alert.timeoutId = undefined;
    if (duration === null) return;
    alert.endsAt = Date.now() + duration;
    alert.timeoutId = setTimeout(() => this.dismiss(alert.id), duration);
  }

  private findById(id: string) {
    return this.alertsSignal().find((m) => m.id === id);
  }
}

export type ALERTTYPE = 'info' | 'error' | 'warning' | 'success';
