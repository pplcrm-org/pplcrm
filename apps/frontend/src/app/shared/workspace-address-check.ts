import { DestroyRef, inject, signal, type Signal } from '@angular/core';
import {
  WORKSPACE_ADDRESS_PROBLEM_MESSAGES,
  normWorkspaceAddress,
  workspaceAddressProblem,
  type WorkspaceAddressCheck,
} from '@common';

/**
 * Whether the address someone is typing (`<address>.pplforms.com`) can be taken, for the sign-up page
 * and Workspace settings. What is wrong with the writing is said at once; whether the address is free
 * is asked of the server once the typing pauses.
 */
export type AddressCheckState =
  /** Nothing to say: the box is empty, or holds the address the workspace already has. */
  | { kind: 'idle' }
  | { kind: 'invalid'; message: string }
  | { kind: 'checking' }
  | { kind: 'free'; slug: string }
  | { kind: 'taken'; message: string }
  /** The server could not be asked. Saving still checks, so this stops nobody. */
  | { kind: 'unknown' };

/** How long the typing must pause before the server is asked. */
export const ADDRESS_CHECK_PAUSE_MS = 400;

export interface WorkspaceAddressChecker {
  readonly state: Signal<AddressCheckState>;
  /** Call with what the box holds after each change. `current` is an address that needs no check. */
  look(value: string, current?: string): void;
  /** Ask now what was still waiting for a pause, and wait for the answer. */
  settle(): Promise<void>;
}

/** Must be made while a component is created: the waiting check ends with that component. */
export function createWorkspaceAddressChecker(
  ask: (slug: string) => Promise<WorkspaceAddressCheck>,
): WorkspaceAddressChecker {
  const state = signal<AddressCheckState>({ kind: 'idle' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: string | null = null;
  let asking: Promise<void> = Promise.resolve();
  /** Counts the values looked at, so that a late answer about an earlier one is dropped. */
  let turn = 0;
  let destroyed = false;

  const stopTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const askNow = async (slug: string, mine: number): Promise<void> => {
    try {
      const answer = await ask(slug);
      if (destroyed || mine !== turn) return;
      state.set(answer.available ? { kind: 'free', slug: answer.slug } : { kind: 'taken', message: answer.message });
    } catch (err) {
      if (destroyed || mine !== turn) return;
      console.error('Failed to check the address', err);
      state.set({ kind: 'unknown' });
    }
  };

  const start = (): void => {
    stopTimer();
    if (waiting === null) return;
    const slug = waiting;
    waiting = null;
    asking = askNow(slug, turn);
  };

  inject(DestroyRef).onDestroy(() => {
    destroyed = true;
    waiting = null;
    stopTimer();
  });

  return {
    state: state.asReadonly(),
    look(value: string, current?: string): void {
      turn += 1;
      stopTimer();
      waiting = null;
      const slug = normWorkspaceAddress(value);
      if (slug === '' || slug === current) {
        state.set({ kind: 'idle' });
        return;
      }
      const problem = workspaceAddressProblem(slug);
      if (problem !== null) {
        state.set({ kind: 'invalid', message: WORKSPACE_ADDRESS_PROBLEM_MESSAGES[problem] });
        return;
      }
      state.set({ kind: 'checking' });
      waiting = slug;
      timer = setTimeout(start, ADDRESS_CHECK_PAUSE_MS);
    },
    async settle(): Promise<void> {
      start();
      await asking;
    },
  };
}
