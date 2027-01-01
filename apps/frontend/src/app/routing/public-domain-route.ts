import type { Route, UrlSegment } from '@angular/router';

import { isPublicDomain } from '../shared/public-pages';

/** The pages a supporter can open, by first part of the address, with how many parts may follow it. */
const SUPPORTER_PAGES: Readonly<Record<string, readonly number[]>> = {
  f: [1],
  e: [1],
  v: [1],
  g: [0, 1],
  volunteer: [0],
  'confirm-subscription': [0],
};

/** Whether one of the supporter pages in app.routes.ts has this address. */
export function isSupporterPage(segments: readonly UrlSegment[]): boolean {
  const [first, ...rest] = segments;
  if (!first || !Object.hasOwn(SUPPORTER_PAGES, first.path)) return false;
  return SUPPORTER_PAGES[first.path]?.includes(rest.length) ?? false;
}

/**
 * The front page of an organization's public address: its one-page website. The page itself says
 * "Page not found" for an organization that has not published one.
 */
export const publicDomainSiteRoute: Route = {
  title: 'Website',
  matcher: (segments) => (isPublicDomain() && segments.length === 0 ? { consumed: [] } : null),
  loadComponent: () => import('../experiences/sites/ui/public-site').then((m) => m.PublicSiteComponent),
};

/**
 * Takes every other address on the public domains, before the staff routes can. A supporter with a wrong
 * link then reads "Page not found" and never sees the sign-in page or the staff app.
 */
export const publicDomainNotFoundRoute: Route = {
  title: 'Page not found',
  matcher: (segments) => (isPublicDomain() && !isSupporterPage(segments) ? { consumed: segments } : null),
  loadComponent: () =>
    import('../shared/components/public-page/public-not-found-page').then((m) => m.PublicNotFoundPage),
};
