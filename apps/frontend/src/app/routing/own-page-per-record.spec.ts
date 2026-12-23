import { Component, OnInit, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  type Route,
  RouteReuseStrategy,
  Router,
  type Routes,
  provideRouter,
  withComponentInputBinding,
} from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { dashboardRoutes } from '../dashboard.routes';
import { CustomRouteReuseStrategy } from './route-reuse-strategy';

const stored: Record<string, string> = { '1': 'data of 1', '2': 'data of 2' };
let saved: { id: string | undefined; data: string }[];
let mayLeave: boolean;

/** Like the real edit forms: it reads its record once, and saves to the id in the address. */
@Component({ template: '' })
class EditForm implements OnInit {
  public readonly id = input<string>();
  private data = '';

  public ngOnInit(): void {
    this.data = stored[this.id() ?? ''] ?? '';
  }
  public save(): void {
    saved.push({ id: this.id(), data: this.data });
  }
}

/** The app's own route at a path such as 'teams/:id/edit', so its settings are the ones tested. */
function appRoute(routes: Routes, path: string): Route | undefined {
  for (const route of routes) {
    if (route.path === path) return route;
    if (route.children && route.path && path.startsWith(`${route.path}/`)) {
      const child = appRoute(route.children, path.slice(route.path.length + 1));
      if (child) return child;
    }
  }
  return undefined;
}

/** F5:REC-3, for the edit forms that do not load again by themselves. */
describe.each([
  'teams/:id/edit',
  'events/pages/:id/edit',
  'events/shifts/:id/edit',
  'workspace/campaigns/:id/edit',
  'lists/:id/edit',
  'newsletters/:id/edit',
  'donation-pages/:id/edit',
  'automations/:id',
])('going from one record to another at %s', (path) => {
  const address = (id: string): string => `/${path.replace(':id', id)}`;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    saved = [];
    mayLeave = true;
    const route = appRoute(dashboardRoutes, path);
    expect(route?.loadComponent).toBeDefined();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [{ path, component: EditForm, data: route?.data, canDeactivate: [() => mayLeave] }],
          withComponentInputBinding(),
        ),
        { provide: RouteReuseStrategy, useClass: CustomRouteReuseStrategy },
      ],
    });
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(address('1'), EditForm);
  });

  it('saves the second record with its own data', async () => {
    (await harness.navigateByUrl(address('2'), EditForm)).save();
    expect(saved).toEqual([{ id: '2', data: 'data of 2' }]);
  });

  it('still asks the first form whether it may be left', async () => {
    mayLeave = false;
    await harness.navigateByUrl(address('2'));
    expect(TestBed.inject(Router).url).toBe(address('1'));
  });

  it('control: keeps the form when only the query changes', async () => {
    const form = harness.routeDebugElement?.componentInstance as EditForm;
    expect(await harness.navigateByUrl(`${address('1')}?tab=2`, EditForm)).toBe(form);
  });
});
