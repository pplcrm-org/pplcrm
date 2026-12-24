import type { Signal } from '@angular/core';
import { computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

/** The name of the open tab in the address: `/imports?tab=exports`. */
const TAB_PARAM = 'tab';

export interface TabInAddress<T extends string> {
  /** The open tab. The address decides it, so a link, a reload and Back all open the right one. */
  readonly tab: Signal<T>;
  /** Opens a tab. A name that is not one of the page's tabs is ignored. */
  open(tab: string): void;
}

/**
 * Keeps a page's open tab in its address. The first tab is the one a plain address opens, so it is
 * left out of the address. Call it where `inject()` works, such as a class field.
 */
export function injectTabInAddress<T extends string>(tabs: readonly [T, ...T[]]): TabInAddress<T> {
  const router = inject(Router);
  const route = inject(ActivatedRoute);
  const params = toSignal(route.queryParamMap);
  const known = (name: string | null | undefined): T | undefined => tabs.find((tab) => tab === name);

  return {
    tab: computed(() => known(params()?.get(TAB_PARAM)) ?? tabs[0]),
    open: (name) => {
      const tab = known(name);
      if (tab === undefined) return;
      void router.navigate([], {
        relativeTo: route,
        queryParams: { [TAB_PARAM]: tab === tabs[0] ? null : tab },
        queryParamsHandling: 'merge',
        // Back leaves the page; it does not step through the tabs that were opened on it.
        replaceUrl: true,
      });
    },
  };
}
