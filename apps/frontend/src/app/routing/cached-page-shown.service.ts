import { Service, signal } from '@angular/core';

/**
 * Counts how often a page was put back on screen from the route-reuse cache.
 *
 * A cached page keeps its component, so `ngOnInit` does not run when the page is shown again and
 * the page would keep the rows it first loaded. `CustomRouteReuseStrategy` raises this count each
 * time it hands a cached page back. The effects of a page that is off screen do not run, so only
 * the page being shown reacts. One count is enough for all pages.
 */
@Service()
export class CachedPageShownService {
  private readonly _count = signal(0);
  public readonly count = this._count.asReadonly();

  public notify(): void {
    this._count.update((n) => n + 1);
  }
}
