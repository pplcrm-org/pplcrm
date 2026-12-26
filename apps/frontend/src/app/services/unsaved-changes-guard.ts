import { DestroyRef, computed, inject } from '@angular/core';
import type { Signal } from '@angular/core';
import {
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  Router,
  type CanDeactivateFn,
} from '@angular/router';
import type { FieldTree } from '@angular/forms/signals';
import { isReplacingDocument } from '../routing/session-end';
import { ConfirmDialogService } from './shared-dialog.service';
import { countOf } from '@uxcommon/number-text';

/**
 * Writes the form's pending edits and resolves true only if the write landed. It must NOT navigate:
 * the router is already mid-navigation when the leave prompt runs (forms pass `stayPut`/no `done`).
 */
export type SaveOnLeave = () => Promise<boolean>;

export interface UnsavedChangesHandle {
  dirtyCount: Signal<number>;
  headerLine: Signal<string | null>;
  confirmDiscardIfDirty(recordName: string, save?: SaveOnLeave): Promise<boolean>;
}

/** The two ways out of the leave prompt; cancelling it (Keep editing) resolves to null instead. */
type LeaveChoice = 'save' | 'discard';

interface Deactivatable {
  canDeactivate?(): boolean | Promise<boolean>;
}

/** Pages the user agreed to leave, until that navigation ends. */
const leaving = new WeakSet<Deactivatable>();

/**
 * Route-level guard: lets any edit-page component veto navigation away while it has unsaved changes.
 *
 * When the next page redirects, the router asks again for the redirect. The user already answered, so
 * they are not asked twice.
 */
export const unsavedChangesGuard: CanDeactivateFn<Deactivatable> = (component) => {
  if (!component.canDeactivate || leaving.has(component)) return true;
  const answer = component.canDeactivate();
  return typeof answer === 'boolean' ? answer : rememberUntilNavigationEnds(component, answer, inject(Router));
};

async function rememberUntilNavigationEnds(
  component: Deactivatable,
  answer: Promise<boolean>,
  router: Router,
): Promise<boolean> {
  const askedFor = router.currentNavigation()?.id;
  const leave = await answer;
  if (!leave || askedFor === undefined || router.currentNavigation()?.id !== askedFor) return leave;
  leaving.add(component);
  const subscription = router.events.subscribe((event) => {
    const redirects = event instanceof NavigationCancel && event.code === NavigationCancellationCode.Redirect;
    const ended =
      event instanceof NavigationEnd || event instanceof NavigationCancel || event instanceof NavigationError;
    if (!ended || redirects) return;
    leaving.delete(component);
    subscription.unsubscribe();
  });
  return leave;
}

/**
 * Ask the browser to warn before the tab is closed or reloaded while `hasUnsavedWork` is true.
 *
 * That is not a route change, so unsavedChangesGuard never sees it. The browser words the prompt
 * itself and it cannot offer to save. When the session has ended the page must go, so no warning is
 * asked for then. Must be called in an injection context.
 */
export function warnBeforeTabCloses(hasUnsavedWork: () => boolean): void {
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!isReplacingDocument() && hasUnsavedWork()) event.preventDefault();
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  inject(DestroyRef).onDestroy(() => window.removeEventListener('beforeunload', onBeforeUnload));
}

/** The leave prompt of a page that cannot save the work itself. Resolves true when the user discards it. */
export function confirmDiscard(dialogs: ConfirmDialogService, message: string): Promise<boolean> {
  return dialogs.confirm({
    title: 'Leave without saving?',
    message,
    variant: 'warning',
    confirmText: 'Discard changes',
    cancelText: 'Keep editing',
    emphasizeCancel: true,
  });
}

/**
 * Wires an Angular Signal Forms `form`/`payload` pair up to the "Unsaved changes · N fields" header
 * line, a leave-confirm dialog naming the changed fields, and the browser's own warning on tab close. `dirty()` is per-field and already used
 * to gate the Save button (see pc-form-actions) - this just reads the same signals.
 *
 * @param extraDirty the changed parts a page keeps outside its form (a step list, say), in words the
 * user reads. They count and are named the same way as changed fields.
 */
export function injectUnsavedChanges<TModel extends Record<string, unknown>>(
  form: FieldTree<TModel>,
  payload: Signal<TModel>,
  extraDirty?: Signal<readonly string[]>,
): UnsavedChangesHandle {
  const dialogs = inject(ConfirmDialogService);

  // Subfields<TModel> guarantees one FieldTree per data key, so indexing by the payload's
  // own keys is safe even though TypeScript can't express a dynamic per-key lookup here.
  const fields = form as unknown as Record<string, () => { dirty(): boolean }>;

  const dirtyKeys = computed(() => Object.keys(payload()).filter((key) => fields[key]?.().dirty()));
  const dirtyNames = computed(() => [...dirtyKeys().map(humanizeFieldKey), ...(extraDirty?.() ?? [])]);
  const dirtyCount = computed(() => dirtyNames().length);
  warnBeforeTabCloses(() => dirtyCount() > 0);
  const headerLine = computed(() => (dirtyCount() > 0 ? `Unsaved changes · ${countOf(dirtyCount(), 'field')}` : null));

  return {
    dirtyCount,
    headerLine,
    async confirmDiscardIfDirty(recordName: string, save?: SaveOnLeave): Promise<boolean> {
      if (dirtyCount() === 0) return true;
      const fieldList = joinWithAnd(dirtyNames());

      // Without a save handler the page can only offer the two lossy ways out.
      if (!save) {
        return confirmDiscard(dialogs, `Your changes to ${recordName} (${fieldList}) will be lost.`);
      }

      // Offer the way out of the trap, not just the two ways to lose it: saving is the
      // emphasized default, discarding is the de-emphasized escape.
      const choice = await dialogs.choose<LeaveChoice>({
        title: 'Leave without saving?',
        message: `Your changes to ${recordName} (${fieldList}) are not saved yet.`,
        variant: 'warning',
        choices: [
          { label: 'Save changes', value: 'save', variant: 'info' },
          { label: 'Discard changes', value: 'discard', variant: 'warning' },
        ],
        cancelText: 'Keep editing',
      });
      // A failed save keeps the user on the form with their edits intact (the toast says why).
      // A save that was already running may have stored everything meanwhile. A second one would then add
      // a new record a second time.
      if (choice === 'save') return dirtyCount() === 0 || save();
      return choice === 'discard';
    },
  };
}

function humanizeFieldKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase();
}

export function joinWithAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
}
