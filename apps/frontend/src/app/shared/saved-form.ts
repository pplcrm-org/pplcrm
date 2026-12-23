import type { Signal, WritableSignal } from '@angular/core';
import type { FieldTree } from '@angular/forms/signals';

/**
 * Two steps for a page that saves a form and stays open. The fields stay open for typing while a save
 * runs, so what the user typed in that time is a new unsaved change. It must survive the save.
 */

type FieldState = () => { dirty(): boolean; markAsDirty(): void };

/** One field per key of the payload; TypeScript cannot express that lookup (see injectUnsavedChanges). */
function fieldsOf<TModel extends object>(form: FieldTree<TModel>): Record<string, FieldState | undefined> {
  return form as unknown as Record<string, FieldState | undefined>;
}

function dirtyKeys<TModel extends object>(form: FieldTree<TModel>, payload: TModel): string[] {
  return Object.keys(payload).filter((key) => fieldsOf(form)[key]?.().dirty());
}

function resetExcept<TModel extends object>(form: FieldTree<TModel>, edited: string[]): void {
  form().reset();
  for (const key of edited) fieldsOf(form)[key]?.().markAsDirty();
}

/** The server stored `sent`: only fields that the user changed after that are still unsaved. */
export function markSaved<TModel extends object>(form: FieldTree<TModel>, payload: Signal<TModel>, sent: TModel): void {
  const before = new Map<string, unknown>(Object.entries(sent));
  const now = new Map<string, unknown>(Object.entries(payload()));
  resetExcept(
    form,
    dirtyKeys(form, payload()).filter((key) => now.get(key) !== before.get(key)),
  );
}

/** Show the stored values, except in fields with an unsaved change. */
export function showStoredValues<TModel extends object>(
  form: FieldTree<TModel>,
  payload: WritableSignal<TModel>,
  stored: TModel,
): void {
  const edited = dirtyKeys(form, payload());
  const typed = Object.entries(payload()).filter(([key]) => edited.includes(key));
  payload.set({ ...stored, ...Object.fromEntries(typed) });
  resetExcept(form, edited);
}
