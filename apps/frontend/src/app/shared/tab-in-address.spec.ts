import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { dashboardRoutes } from '../dashboard.routes';
import { injectTabInAddress } from './tab-in-address';

@Component({ template: '{{ tabs.tab() }}' })
class Page {
  public readonly tabs = injectTabInAddress(['imports', 'exports']);
}

/** The app's own redirect from the address in export emails and notifications. */
const EXPORTS_REDIRECT = dashboardRoutes
  .flatMap((route) => [route, ...(route.children ?? [])])
  .find((route) => route.path === 'exports');

// UX-24. The link in the "your export is ready" email opened the Imports tab.
describe('injectTabInAddress', () => {
  let harness: RouterTestingHarness;
  let router: Router;

  beforeEach(async () => {
    if (!EXPORTS_REDIRECT) throw new Error('no /exports route');
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'imports', component: Page }, EXPORTS_REDIRECT])],
    });
    harness = await RouterTestingHarness.create();
    router = TestBed.inject(Router);
  });

  const shown = async (): Promise<string> => {
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness.routeNativeElement?.textContent ?? '';
  };

  it('opens Exports from /exports, and the first tab from a plain address', async () => {
    await harness.navigateByUrl('/exports', Page);
    expect(await shown()).toBe('exports');
    expect(router.url).toBe('/imports?tab=exports');

    await harness.navigateByUrl('/imports', Page);
    expect(await shown()).toBe('imports');
  });

  it('writes the opened tab to the address, keeping the rest of it, and opens it again from the same link', async () => {
    const page = await harness.navigateByUrl('/imports?from=mail', Page);
    page.tabs.open('exports');
    expect(await shown()).toBe('exports');
    expect(router.url).toBe('/imports?from=mail&tab=exports');

    page.tabs.open('imports');
    expect(await shown()).toBe('imports');
    expect(router.url).toBe('/imports?from=mail');

    await harness.navigateByUrl('/exports', Page);
    expect(await shown()).toBe('exports');
  });

  it('opens the first tab for an unknown name, and ignores opening one', async () => {
    const page = await harness.navigateByUrl('/imports?tab=nothing', Page);
    expect(await shown()).toBe('imports');
    page.tabs.open('other');
    expect(await shown()).toBe('imports');
    expect(router.url).toBe('/imports?tab=nothing');
  });
});
