import type { DestroyRef } from '@angular/core';

export type RequestGuard = {
  /**
   * Marks the start of a new request and returns a checker for it. After each
   * `await`, bail out unless the checker still returns true — a newer request
   * has superseded this one (or its owner is gone) and its (stale) response must not land.
   */
  begin(): () => boolean;
};

/**
 * Guards a reloadable async data source against out-of-order responses: when a
 * component reloads on an input change (e.g. prev/next record navigation), a
 * slow earlier response must not overwrite the newer record.
 *
 * ```ts
 * private readonly guard = createRequestGuard();
 *
 * async load(id: string) {
 *   const isCurrent = this.guard.begin();
 *   const data = await this.svc.getById(id);
 *   if (!isCurrent()) return;
 *   this.detail.set(data);
 * }
 * ```
 *
 * Pass the component's `DestroyRef` when a late answer would do something outside the
 * component: change the address bar, show a message, open a page. Without it a request
 * stays current after the component is destroyed, and does that to the page that replaced it.
 */
export function createRequestGuard(destroyRef?: Pick<DestroyRef, 'onDestroy'>): RequestGuard {
  let sequence = 0;
  let destroyed = false;
  destroyRef?.onDestroy(() => (destroyed = true));
  return {
    begin(): () => boolean {
      const requestId = ++sequence;
      return () => !destroyed && requestId === sequence;
    },
  };
}
