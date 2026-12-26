import { Location } from '@angular/common';
import { Service, inject, untracked } from '@angular/core';
import { type ActivatedRoute, type Params, Router } from '@angular/router';

import { replaceAddress } from '../routing/replace-address';

/** The part of an address before `?` and `#`. */
const pathOf = (url: string): string => url.split(/[?#]/)[0] ?? '';

/**
 * Writes what a page is narrowed to (its open tab, its filters) into the page's address.
 *
 * Every writer goes through here. The router drops a navigation when a second one starts, so two
 * writers that each navigated would lose one of the two changes. Here a change is sent again with every
 * later one until the address holds it.
 */
@Service()
export class AddressParams {
  private readonly router = inject(Router);
  private readonly location = inject(Location);

  private route: ActivatedRoute | null = null;
  /** Changes the address does not hold yet. */
  private waiting: Params = {};
  private sending = 0;

  /** Sets these parameters, keeping the others. A null value removes the parameter. */
  public write(route: ActivatedRoute, params: Params): Promise<void> {
    if (this.route !== route) {
      this.route = route;
      this.waiting = {};
    }
    this.waiting = { ...this.waiting, ...params };
    return this.send(route);
  }

  private async send(route: ActivatedRoute): Promise<void> {
    // The user is already on the way to another page. Navigating here would keep them on this one.
    if (this.sending === 0 && untracked(this.router.currentNavigation)) {
      this.waiting = {};
      return;
    }
    const sent = this.waiting;
    // A record page shows its record's name in the address while the router knows it by its id.
    const shown = pathOf(this.location.path());
    const renamed = shown !== pathOf(this.router.url);
    this.sending++;
    try {
      const done = await this.router.navigate([], {
        relativeTo: route,
        queryParams: sent,
        queryParamsHandling: 'merge',
        // Back leaves the page; it does not step through the tabs and filters that were tried.
        replaceUrl: true,
        // Keeps what the previous page passed on, such as the new task to highlight.
        state: window.history.state ?? undefined,
      });
      if (this.route !== route || this.waiting !== sent) return;
      this.waiting = {};
      if (done && renamed) replaceAddress(this.location, shown);
    } finally {
      this.sending--;
    }
  }
}
