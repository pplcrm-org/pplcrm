import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type ActivatedRouteSnapshot, provideRouter, Router, type Routes } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';

import { appRoutes } from './app.routes';
import { dashboardRoutes } from './dashboard.routes';

/**
 * Every link written in the frontend's source must lead to a page. The source is searched for
 * router links, `navigate` calls and breadcrumb, menu and quick-command routes, and each address is opened against the
 * real route table. An address can match the table and still show nothing: a route that has children
 * but no page of its own is accepted by the router and renders a blank screen.
 */
const SOURCE_FILES = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' }).filter(
  (file) => /\.(ts|html)$/.test(file) && !file.endsWith('.spec.ts'),
);

/** Stands in for the parts of an address that are only known while the app runs. */
const RUNTIME_PART = '1';

const PLAIN_LINK = /(?:routerLink="|route: *'|url: *'|navigateByUrl\(')(\/[^"'{?#]*)["']/g;
const LINK_PARTS = /(?:\[routerLink\]="|navigate\(|route: *)\[ *'(\/[^']+)'([^\]]*)\]/g;

function addressOf(first: string, rest: string): string {
  const parts = rest
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => /^'([^']*)'$/.exec(part)?.[1] ?? RUNTIME_PART);
  return [first, ...parts].join('/');
}

function writtenLinks(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of SOURCE_FILES) {
    const source = readFileSync(join(import.meta.dirname, file), 'utf8');
    for (const [, address] of source.matchAll(PLAIN_LINK)) if (address) found.set(address, file);
    for (const [, first, rest] of source.matchAll(LINK_PARTS)) if (first) found.set(addressOf(first, rest ?? ''), file);
  }
  return found;
}

@Component({ selector: 'pc-page-stub', template: '' })
class PageStub {}

/** The real addresses and redirects, without guards, resolvers or the real pages. */
function addressesOnly(routes: Routes): Routes {
  return routes
    .filter((route) => route.path !== '**' || route.redirectTo !== undefined)
    .map(({ path, matcher, pathMatch, redirectTo, component, loadComponent, loadChildren, children }) => {
      if (redirectTo !== undefined) return { path, pathMatch, redirectTo };
      const nested = loadChildren ? dashboardRoutes : children;
      return {
        ...(matcher ? { matcher } : { path, pathMatch }),
        ...(component || loadComponent ? { component: PageStub } : {}),
        ...(nested ? { children: addressesOnly(nested) } : {}),
      };
    });
}

describe('links written in the frontend', () => {
  let router: Router;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter(addressesOnly([...appRoutes]))] });
    router = TestBed.inject(Router);
  });

  /** True when the last route the address matches has a page. */
  async function opensPage(address: string): Promise<boolean> {
    const matched = await router.navigateByUrl(address).catch(() => false);
    if (matched === false) return false;
    let last: ActivatedRouteSnapshot = router.routerState.snapshot.root;
    while (last.firstChild) last = last.firstChild;
    return last.component !== null;
  }

  it('recognises an address with no page', async () => {
    expect(await opensPage('/people/5')).toBe(true);
    expect(await opensPage('/shifts/5')).toBe(true);
    expect(await opensPage('/no-such-page')).toBe(false);

    router.resetConfig([{ path: 'folder', children: [{ path: 'add', component: PageStub }] }]);
    expect(await opensPage('/folder/add')).toBe(true);
    expect(await opensPage('/folder')).toBe(false);
  });

  // F2:OPS-2: Cancel on a new donation page goes here, and no link in the source names the address.
  it('sends the address above the donation pages to their tab of the donations', async () => {
    expect(await opensPage('/donation-pages')).toBe(true);
    expect(router.url).toBe('/donations/pages');
  });

  it.each([
    ['/events/shifts', '/shifts'],
    ['/events/shifts/add', '/shifts/add'],
    ['/events/shifts/5?from=mail', '/shifts/5?from=mail'],
    ['/events/shifts/5/edit', '/shifts/5/edit'],
  ])('opens the shift page for the old address %s', async (old, current) => {
    expect(await opensPage(old)).toBe(true);
    expect(router.url).toBe(current);
  });

  it('all lead to a page', async () => {
    const links = writtenLinks();
    // Guards against the search silently finding nothing.
    expect(links.size).toBeGreaterThan(60);

    const broken: string[] = [];
    for (const [address, file] of links) if (!(await opensPage(address))) broken.push(`${address} in ${file}`);
    expect(broken).toEqual([]);
    // Opens every page of the app, which takes longer than the usual limit when all tests run together.
  }, 30_000);

  it('keeps contact links from older notices working, which used /persons', async () => {
    await router.navigateByUrl('/persons/42');
    expect(router.url).toBe('/people/42');
  });
});
