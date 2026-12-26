import { Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { dashboardRoutes } from '../dashboard.routes';
import { replaceAddress } from '../routing/replace-address';
import { injectTabInAddress } from './tab-in-address';

@Component({ template: '{{ tabs.tab() }}' })
class Page {
  public readonly tabs = injectTabInAddress(['imports', 'exports']);
}

@Component({ template: '{{ tabs.tab() }}/{{ inner.tab() }}' })
class KeptPage {
  public readonly tabs = injectTabInAddress(['all', 'mine'], { keepOnPlainAddress: true });
  public readonly inner = injectTabInAddress(['open', 'done'], { param: 'inner' });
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
      providers: [
        provideRouter([
          { path: 'imports', component: Page },
          { path: 'kept', component: KeptPage },
          { path: 'record/:id', component: Page },
          EXPORTS_REDIRECT,
        ]),
      ],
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

  it('changes the tab at once, and keeps both of two changes made at the same time', async () => {
    const page = await harness.navigateByUrl('/kept', KeptPage);
    page.tabs.open('mine');
    page.inner.open('done');
    expect([page.tabs.tab(), page.inner.tab()]).toEqual(['mine', 'done']);
    await harness.fixture.whenStable();
    expect(router.url).toBe('/kept?tab=mine&inner=done');
  });

  // The sidebar links to the plain address of a page that is still in memory.
  it('keeps the tab of a kept page on its plain address, and adds it there', async () => {
    const page = await harness.navigateByUrl('/kept?tab=mine', KeptPage);
    await harness.navigateByUrl('/kept');
    await harness.fixture.whenStable();
    expect(page.tabs.tab()).toBe('mine');
    expect(router.url).toBe('/kept?tab=mine');

    page.tabs.open('all');
    await harness.fixture.whenStable();
    expect(page.tabs.tab()).toBe('all');
    expect(router.url).toBe('/kept');
  });

  // A record page is opened by its id and then shows the record's name in the address.
  it('keeps the name of a record in the address, and the tab when the name is put there', async () => {
    const location = TestBed.inject(Location);
    const page = await harness.navigateByUrl('/record/12?tab=exports', Page);
    replaceAddress(location, '/record/ann-lee');
    expect(location.path()).toBe('/record/ann-lee?tab=exports');

    page.tabs.open('imports');
    await harness.fixture.whenStable();
    expect(location.path()).toBe('/record/ann-lee');
    page.tabs.open('exports');
    await harness.fixture.whenStable();
    expect(location.path()).toBe('/record/ann-lee?tab=exports');
  });

  it('does not stop the user from leaving when a tab is opened on the way out', async () => {
    const page = await harness.navigateByUrl('/imports', Page);
    const leaving = router.navigateByUrl('/kept');
    page.tabs.open('exports');
    await leaving;
    expect(router.url).toBe('/kept');
  });
});
