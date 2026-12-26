import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type Route, Router, provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { CAN_WRITE } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dashboardRoutes } from '../dashboard.routes';
import { AuthService } from './auth-service';
import { roleGuard } from './role-guard';
import { writeGuard } from './write-guard';

// The first visit to a page loads that page, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe('writeGuard', () => {
  const canWrite = signal(true);
  const showInfo = vi.fn();
  const getUser = vi.fn();
  const getCurrentUser = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    getUser.mockReturnValue({ role: 'viewer' });
    canWrite.set(false);
    TestBed.configureTestingModule({
      providers: [
        provideRouter(dashboardRoutes),
        { provide: AuthService, useValue: { getUser, getCurrentUser } },
        { provide: AlertService, useValue: { showInfo } },
        { provide: CAN_WRITE, useValue: canWrite },
      ],
    });
  });

  async function go(url: string): Promise<string> {
    const router = TestBed.inject(Router);
    await router.navigateByUrl(url);
    return router.url;
  }

  it.each([
    ['/companies/add', '/companies'],
    ['/companies/7/edit?tab=2', '/companies/7'],
    ['/forms/new', '/forms'],
    ['/forms/12/edit', '/forms/12'],
    ['/imports/new?type=people', '/imports'],
    ['/canvassing/assign', '/canvassing'],
  ])('sends a Viewer who opens %s to %s and says why', async (from, to) => {
    expect(await go(from)).toBe(to);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith('Viewers can look at records but not change them.');
  });

  it.each(['/companies', '/companies/7', '/forms/12'])('lets a Viewer read %s', async (url) => {
    expect(await go(url)).toBe(url);
    expect(showInfo).not.toHaveBeenCalled();
  });

  it('lets everybody else open the form', async () => {
    canWrite.set(true);
    expect(await go('/companies/add')).toBe('/companies/add');
    expect(showInfo).not.toHaveBeenCalled();
  });

  it('waits for the sign-in to be read after a reload before it decides', async () => {
    getUser.mockReturnValueOnce(null);
    getCurrentUser.mockImplementation(() => Promise.resolve(canWrite.set(true)));
    expect(await go('/companies/add')).toBe('/companies/add');
    expect(getCurrentUser).toHaveBeenCalledOnce();
  });

  it('is on every page that only creates or changes something', () => {
    const unguarded: string[] = [];
    let guarded = 0;
    const visit = (routes: Route[], parent: string, adminOnly: boolean): void => {
      for (const route of routes) {
        const path = `${parent}/${route.path ?? '(matcher)'}`;
        const guards = route.canActivate ?? [];
        const forAdmins = adminOnly || guards.includes(roleGuard);
        if (guards.includes(writeGuard)) guarded++;
        else if (/\/(add|edit|new)$/.test(path) && route.redirectTo === undefined && !forAdmins) unguarded.push(path);
        visit(route.children ?? [], path, forAdmins);
      }
    };
    visit(dashboardRoutes, '', false);
    expect(unguarded).toEqual([]);
    expect(guarded).toBeGreaterThan(20);
  });
});
