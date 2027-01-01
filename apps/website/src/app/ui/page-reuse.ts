import { Service } from '@angular/core';
import { BaseRouteReuseStrategy, type ActivatedRouteSnapshot } from '@angular/router';

/**
 * Route data key naming a page that several routes share. Moving between two routes with the same
 * value keeps the page on screen and only changes its content, so that page has to read its route
 * data as a signal or observable, never once from the snapshot.
 */
export const SHARED_PAGE = 'sharedPage';

@Service()
export class SharedPageReuseStrategy extends BaseRouteReuseStrategy {
  public override shouldReuseRoute(future: ActivatedRouteSnapshot, current: ActivatedRouteSnapshot): boolean {
    if (super.shouldReuseRoute(future, current)) return true;
    const page: unknown = future.routeConfig?.data?.[SHARED_PAGE];
    return page !== undefined && page === current.routeConfig?.data?.[SHARED_PAGE];
  }
}
