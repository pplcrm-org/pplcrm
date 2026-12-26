import { DOCUMENT, Injectable, Injector, afterNextRender, inject } from '@angular/core';
import { CachedPageShownService } from './cached-page-shown.service';
import {
  ActivatedRouteSnapshot,
  destroyDetachedRouteHandle,
  DetachedRouteHandle,
  NavigationEnd,
  Router,
  RouteReuseStrategy,
} from '@angular/router';

/** Marks an element whose scroll position returns with a kept page: `<div data-keep-scroll>`. */
const KEEP_SCROLL = '[data-keep-scroll]';

interface ScrollPosition {
  element: Element;
  top: number;
  left: number;
}

@Injectable()
export class CustomRouteReuseStrategy implements RouteReuseStrategy {
  private handlers = new Map<string, DetachedRouteHandle>();

  /** Where the marked elements were scrolled to when each kept page left the screen. */
  private readonly scrolled = new Map<string, ScrollPosition[]>();

  private readonly maxCacheSize = 5;

  private readonly document = inject(DOCUMENT);

  private injector = inject(Injector);
  private readonly shown = inject(CachedPageShownService);
  private _router: Router | null = null;
  private isSubscribedToRouterEvents = false;

  private get router(): Router {
    if (!this._router) {
      this._router = this.injector.get(Router);
    }
    return this._router;
  }

  private ensureRouterSubscription(): void {
    if (this.isSubscribedToRouterEvents) {
      return;
    }
    this.isSubscribedToRouterEvents = true;
    try {
      this.router.events.subscribe((event) => {
        if (event instanceof NavigationEnd) {
          if (event.urlAfterRedirects.includes('/signin') || event.urlAfterRedirects.includes('/signup')) {
            this.clearAllHandlers();
          }
        }
      });
    } catch (_e) {
      // Reset flag if router couldn't be resolved yet
      this.isSubscribedToRouterEvents = false;
    }
  }

  private getKey(route: ActivatedRouteSnapshot): string {
    return route.data['key'] || route.routeConfig?.path || 'unknown';
  }

  // Pure lookup — the router calls retrieve() twice per reattach (once while
  // building the router state, once at activation via shouldAttach). Deleting
  // here makes the second lookup miss, so the outlet creates a fresh component
  // instead of reattaching the stored one. The router clears a consumed handle
  // itself by calling store(route, null) after attaching.
  public retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null {
    this.ensureRouterSubscription();
    if (!route.data['shouldReuse']) {
      return null;
    }
    return this.handlers.get(this.getKey(route)) ?? null;
  }

  public shouldAttach(route: ActivatedRouteSnapshot): boolean {
    this.ensureRouterSubscription();
    return !!route.data['shouldReuse'] && this.handlers.has(this.getKey(route));
  }

  public shouldDetach(route: ActivatedRouteSnapshot): boolean {
    this.ensureRouterSubscription();
    if (!route.data['shouldReuse']) return false;
    // The router asks this just before it takes the page off the screen, which clears its scroll position.
    this.rememberScroll(this.getKey(route));
    return true;
  }

  public shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    this.ensureRouterSubscription();
    if (future.routeConfig !== curr.routeConfig) return false;
    // `ownPagePerRecord`: this form reads its record once and saves to the id in the address. Kept for
    // another record, it would save the first record's data over the second.
    return !future.data['ownPagePerRecord'] || future.params['id'] === curr.params['id'];
  }

  public store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle | null): void {
    this.ensureRouterSubscription();
    if (!route.data['shouldReuse']) {
      return;
    }
    const key = this.getKey(route);

    if (!handle) {
      // store(route, null) is the router saying the handle was just re-attached
      // and is live in an outlet again — forget it WITHOUT destroying it.
      if (this.handlers.delete(key)) {
        this.shown.notify();
        this.restoreScroll(key);
      }
      return;
    }

    if (this.handlers.has(key)) {
      const oldHandle = this.handlers.get(key);
      if (oldHandle && oldHandle !== handle) {
        destroyDetachedRouteHandle(oldHandle);
      }
      this.handlers.delete(key);
    } else if (this.handlers.size >= this.maxCacheSize) {
      // Evict oldest (Map maintains insertion order, so keys().next().value is the oldest)
      const oldestKey = this.handlers.keys().next().value;
      if (oldestKey !== undefined) {
        const oldestHandle = this.handlers.get(oldestKey);
        if (oldestHandle) {
          destroyDetachedRouteHandle(oldestHandle);
        }
        this.handlers.delete(oldestKey);
        this.scrolled.delete(oldestKey);
      }
    }

    this.handlers.set(key, handle);
  }

  public clearAllHandlers(): void {
    this.handlers.forEach((handle) => {
      destroyDetachedRouteHandle(handle);
    });
    this.handlers.clear();
    this.scrolled.clear();
  }

  private rememberScroll(key: string): void {
    this.scrolled.set(
      key,
      Array.from(this.document.querySelectorAll(KEEP_SCROLL), (element) => ({
        element,
        top: element.scrollTop,
        left: element.scrollLeft,
      })),
    );
  }

  /** The page is put on screen after this call, so its elements can be scrolled only once it is drawn. */
  private restoreScroll(key: string): void {
    const positions = this.scrolled.get(key) ?? [];
    this.scrolled.delete(key);
    afterNextRender(
      () => {
        for (const { element, top, left } of positions) {
          element.scrollTop = top;
          element.scrollLeft = left;
        }
      },
      { injector: this.injector },
    );
  }
}
