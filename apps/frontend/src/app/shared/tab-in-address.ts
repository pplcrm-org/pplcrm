import type { Signal } from '@angular/core';
import { computed, effect, inject, linkedSignal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';

import { CachedPageShownService } from '../routing/cached-page-shown.service';
import { AddressParams } from './address-params.service';

/** The name of the open tab in the address: `/imports?tab=exports`. */
export const TAB_PARAM = 'tab';

export interface TabInAddress<T extends string> {
  /** The open tab. The address decides it, so a link, a reload and Back all open the right one. */
  readonly tab: Signal<T>;
  /** Opens a tab. A name that is not one of the page's tabs is ignored. */
  open(tab: string): void;
}

export interface TabInAddressOptions {
  /** The parameter to use, for a second row of tabs on the same page. */
  param?: string;
  /**
   * For a page kept in memory (`shouldReuse`): a plain address, such as the sidebar entry, keeps the
   * tab that was open and gets it added. Without this a plain address opens the first tab.
   */
  keepOnPlainAddress?: boolean;
}

/**
 * Keeps a page's open tab in its address. The first tab is the one a plain address opens, so it is
 * left out of the address. Call it where `inject()` works, such as a class field.
 */
export function injectTabInAddress<T extends string>(
  tabs: readonly [T, ...T[]],
  { param = TAB_PARAM, keepOnPlainAddress = false }: TabInAddressOptions = {},
): TabInAddress<T> {
  const address = inject(AddressParams);
  const route = inject(ActivatedRoute);
  const params = toSignal(route.queryParamMap);
  const known = (name: string | null | undefined): T | undefined => tabs.find((tab) => tab === name);
  const inAddress = computed(() => known(params()?.get(param)));

  /** Set at once when a tab is opened, so the page does not wait for the address. */
  const tab = linkedSignal<ReturnType<typeof params>, T>({
    source: params,
    computation: (_params, previous) =>
      untracked(inAddress) ?? (keepOnPlainAddress ? previous?.value : undefined) ?? tabs[0],
  });
  const write = (): Promise<void> => address.write(route, { [param]: tab() === tabs[0] ? null : tab() });

  if (keepOnPlainAddress) {
    const shown = inject(CachedPageShownService);
    effect(() => {
      params();
      shown.count();
      untracked(() => {
        if (inAddress() === undefined && tab() !== tabs[0]) void write();
      });
    });
  }

  return {
    tab: tab.asReadonly(),
    open: (name) => {
      const next = known(name);
      if (next === undefined || next === tab()) return;
      tab.set(next);
      void write();
    },
  };
}
