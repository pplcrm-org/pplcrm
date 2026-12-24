import { Location } from '@angular/common';
import { Component, EnvironmentInjector, createEnvironmentInjector, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ROUTER_CONFIGURATION, Router, provideRouter, withRouterConfig } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { appConfig } from '../app.config';
import { unsavedChangesGuard } from '../services/unsaved-changes-guard';
import { replaceAddress } from './replace-address';

@Component({ template: 'page' })
class Page {}

/** A record page: it shows the record's name in the address, as the person page does. */
@Component({ template: 'record' })
class RecordPage {
  constructor() {
    const location = inject(Location);
    const id = location.path().split('/').at(-1);
    setTimeout(() => replaceAddress(location, `/people/record-${id}`));
  }
}

/** What the user answers when asked whether to leave the form. */
let keepEditing: boolean;
/** Whether the record at /deleted/:id was deleted, which sends the visitor to the list. */
let deleted: boolean;
/** How many times the user was asked whether to leave the form. */
let asked: number;

@Component({ template: 'edit' })
class EditPage {
  public canDeactivate(): Promise<boolean> {
    asked++;
    return Promise.resolve(!keepEditing);
  }
}

/** F4:SHR-8. The real router with the options of app.config.ts, and the real unsaved-changes guard. */
describe('Back and Forward', () => {
  let router: Router;
  let location: Location;
  let go: (url: string, options?: { replaceUrl: boolean }) => Promise<void>;

  beforeEach(async () => {
    keepEditing = false;
    deleted = false;
    asked = 0;
    TestBed.configureTestingModule({});
    const app = createEnvironmentInjector(appConfig.providers, TestBed.inject(EnvironmentInjector));
    const options = app.get(ROUTER_CONFIGURATION, null, { optional: true }) ?? {};
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { path: 'people', component: Page },
            { path: 'persons', redirectTo: 'people' },
            {
              path: 'gone',
              component: Page,
              canActivate: [() => inject(Router).parseUrl('/people')],
            },
            {
              path: 'broken',
              component: Page,
              canActivate: [
                () => {
                  throw new Error('no data');
                },
              ],
            },
            {
              path: 'deleted/:id',
              component: Page,
              canActivate: [() => !deleted || inject(Router).parseUrl('/people')],
            },
            { path: 'people/:id', component: Page },
            { path: 'named/:id', component: RecordPage },
            { path: 'people/:id/edit', component: EditPage, canDeactivate: [unsavedChangesGuard] },
          ],
          withRouterConfig({ ...options, resolveNavigationPromiseOnError: true }),
        ),
      ],
    });
    await RouterTestingHarness.create('/people');
    router = TestBed.inject(Router);
    location = TestBed.inject(Location);
    router.initialNavigation();
    await settled();
    go = async (url, extras) => {
      await router.navigateByUrl(url, extras);
      await settled();
    };
  });

  async function back(): Promise<string> {
    location.back();
    await settled();
    return router.url;
  }

  async function forward(): Promise<string> {
    location.forward();
    await settled();
    return router.url;
  }

  it('opens the record after "Keep editing", also when that was chosen more than once', async () => {
    await go('/people/7');
    await go('/people/7/edit');
    keepEditing = true;
    for (let i = 0; i < 3; i++) {
      expect(await back()).toBe('/people/7/edit');
      expect(location.path()).toBe('/people/7/edit');
    }
    keepEditing = false;
    expect(await back()).toBe('/people/7');
    expect(await back()).toBe('/people');
  });

  it('opens the record after "Keep editing" when the record page changed its own address', async () => {
    await go('/named/7');
    expect(location.path()).toBe('/people/record-7');
    await go('/people/7/edit');
    keepEditing = true;
    expect(await back()).toBe('/people/7/edit');
    expect(location.path()).toBe('/people/7/edit');
    keepEditing = false;
    expect(await back()).toBe('/people/record-7');
    expect(await back()).toBe('/people');
  });

  it('can go forward after "Keep editing" refused to go forward', async () => {
    await go('/people/7/edit');
    await go('/people/7');
    expect(await back()).toBe('/people/7/edit');
    keepEditing = true;
    expect(await forward()).toBe('/people/7/edit');
    expect(location.path()).toBe('/people/7/edit');
    keepEditing = false;
    expect(await forward()).toBe('/people/7');
    expect(await back()).toBe('/people/7/edit');
  });

  it('goes back through the records opened with next, one at a time', async () => {
    await go('/people/7');
    await go('/people/8');
    await go('/people/8/edit');
    keepEditing = true;
    expect(await back()).toBe('/people/8/edit');
    keepEditing = false;
    expect(await back()).toBe('/people/8');
    expect(await back()).toBe('/people/7');
    expect(await forward()).toBe('/people/8');
  });

  it('keeps its place after a link away from the form was refused', async () => {
    await go('/people/7');
    await go('/people/7/edit');
    keepEditing = true;
    await go('/people');
    expect(location.path()).toBe('/people/7/edit');
    keepEditing = false;
    expect(await back()).toBe('/people/7');
  });

  it('keeps its place after an address was replaced', async () => {
    await go('/people/7');
    await go('/people/7/edit');
    await go('/people/7/edit?step=2', { replaceUrl: true });
    keepEditing = true;
    expect(await back()).toBe('/people/7/edit?step=2');
    keepEditing = false;
    expect(await back()).toBe('/people/7');
  });

  it.each(['/persons', '/gone'])('keeps its place after %s redirected to another page', async (redirected) => {
    await go('/people/7');
    await go(redirected);
    expect(router.url).toBe('/people');
    await go('/people/9/edit');
    keepEditing = true;
    expect(await back()).toBe('/people/9/edit');
    keepEditing = false;
    expect(await back()).toBe('/people');
    expect(await back()).toBe('/people/7');
  });

  it('keeps its place after Back led to a page that redirects', async () => {
    await go('/deleted/7');
    await go('/people/9/edit');
    deleted = true;
    expect(await back()).toBe('/people');
    expect(location.path()).toBe('/people');
    expect(await forward()).toBe('/people/9/edit');
    keepEditing = true;
    expect(await back()).toBe('/people/9/edit');
    expect(location.path()).toBe('/people/9/edit');
    keepEditing = false;
    expect(await back()).toBe('/people');
  });

  it('asks once when Back leads to a page that redirects, and asks again after the next visit', async () => {
    await go('/deleted/7');
    await go('/people/9/edit');
    deleted = true;
    expect(await back()).toBe('/people');
    expect(asked).toBe(1);

    expect(await forward()).toBe('/people/9/edit');
    keepEditing = true;
    expect(await back()).toBe('/people/9/edit');
    expect(asked).toBe(2);
    expect(await back()).toBe('/people/9/edit');
    expect(asked).toBe(3);
  });

  it('asks again when the page that the user agreed to leave for fails to open', async () => {
    await go('/people/9/edit');
    await go('/broken');
    expect(router.url).toBe('/people/9/edit');
    expect(asked).toBe(1);
    await go('/people');
    expect(asked).toBe(2);
  });

  it('stays on the page when the next one fails to open', async () => {
    await go('/people/7');
    await go('/broken');
    expect(router.url).toBe('/people/7');
    expect(location.path()).toBe('/people/7');
    expect(await back()).toBe('/people');
  });
});

/** Back and Forward are answered by timers, and a refused one goes through the history twice. */
async function settled(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve));
}
