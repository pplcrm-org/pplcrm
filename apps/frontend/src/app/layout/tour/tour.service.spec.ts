import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, provideRouter, Router } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../auth/auth-service';
import { OrgModeService } from '../../services/org-mode.service';
import type { ModuleId } from '@common';
import { TOUR_STOPS } from './tour-stops';
import { TourService } from './tour.service';

describe('TourService', () => {
  let user: ReturnType<typeof signal<Record<string, unknown> | null>>;
  let service: TourService;
  let getState: ReturnType<typeof vi.fn>;
  let setState: ReturnType<typeof vi.fn>;
  let enabledModules: ReturnType<typeof signal<ReadonlySet<ModuleId>>>;

  const build = (): TourService => {
    // Reset first: several tests re-build with different stored state, and TestBed refuses to be
    // reconfigured once instantiated.
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        // Real stub routes for the destinations the tour walks between, so navigation is
        // exercised rather than silently swallowed by the service's guard.
        provideRouter(
          ['dashboard', 'people', 'lists', 'newsletters', 'canvassing'].map((path) => ({ path, children: [] })),
        ),
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: CAN_WRITE, useFactory: () => computed(() => user()?.['role'] !== 'viewer') },
        { provide: OrgModeService, useValue: { enabledModules } },
      ],
    });
    const svc = TestBed.inject(TourService);
    // Stub the tRPC seam rather than the service's own logic.
    (svc as unknown as { api: unknown }).api = {
      auth: { getTourState: { query: getState }, setTourState: { mutate: setState } },
    };
    return svc;
  };

  const openDashboard = () => TestBed.inject(Router).navigateByUrl('/dashboard');

  beforeEach(() => {
    user = signal<Record<string, unknown> | null>({ tenant_demo_mode_at: new Date(), role: 'admin' });
    getState = vi.fn().mockResolvedValue({ lastStep: 0, startedAt: null, completedAt: null, dismissedAt: null });
    setState = vi.fn().mockResolvedValue({});
    enabledModules = signal<ReadonlySet<ModuleId>>(
      new Set<ModuleId>(['canvassing', 'deliveries', 'donations', 'volunteerAccess']),
    );
    vi.stubGlobal('innerWidth', 1280);
    service = build();
  });

  describe('auto-start', () => {
    beforeEach(() => openDashboard());

    it('starts once for a demo workspace that has never been offered the tour', async () => {
      await service.maybeAutoStart();
      expect(service.active()).toBe(true);

      await service.skip();
      await service.maybeAutoStart();
      expect(service.active()).toBe(false);
    });

    // tour-1: opening /people directly in a new demo workspace moved the user to the dashboard.
    it('leaves a user who opened another page there, and starts when they reach the dashboard', async () => {
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/people');
      await service.maybeAutoStart();

      expect(router.url).toBe('/people');
      expect(service.active()).toBe(false);
      expect(service.hasBeenOffered()).toBe(false);
      expect(setState).not.toHaveBeenCalled();

      await openDashboard();
      await service.maybeAutoStart();
      expect(service.active()).toBe(true);
    });

    it('starts once when the shell offers it twice while the state is loading', async () => {
      await Promise.all([service.maybeAutoStart(), service.maybeAutoStart()]);
      expect(service.active()).toBe(true);
      expect(setState).toHaveBeenCalledOnce();
    });

    it('does not restart a tour started by hand on another page', async () => {
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/people');
      const offers: Promise<void>[] = [];
      router.events.subscribe((event) => {
        if (event instanceof NavigationEnd) offers.push(service.maybeAutoStart());
      });
      await service.start(true);
      await Promise.all(offers);

      expect(offers).toHaveLength(1);
      expect(router.url).toBe('/dashboard');
      expect(service.active()).toBe(true);
      expect(setState).toHaveBeenCalledOnce();
    });

    /** The dashboard does not await auto-start; a user who already left must not be pulled back. */
    it('does not start, or navigate, when the user left the page while the state was loading', async () => {
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/dashboard');
      let releaseState: (value: unknown) => void = () => undefined;
      getState.mockReturnValue(new Promise((resolve) => (releaseState = resolve)));

      const pending = service.maybeAutoStart();
      await router.navigateByUrl('/people');
      releaseState({ lastStep: 0, startedAt: null, completedAt: null, dismissedAt: null });
      await pending;

      expect(router.url).toBe('/people');
      expect(service.active()).toBe(false);
      expect(setState).not.toHaveBeenCalled();
    });

    /** Every stop lands on a seeded record. Outside demo mode there is nothing to point at. */
    it('does not start outside demo mode', async () => {
      user.set({ tenant_demo_mode_at: null, role: 'admin' });
      await service.maybeAutoStart();
      expect(service.active()).toBe(false);
    });

    it('does not start again after the user skipped', async () => {
      getState.mockResolvedValue({
        lastStep: 2,
        startedAt: '2026-01-01',
        completedAt: null,
        dismissedAt: '2026-01-01',
      });
      service = build();
      await openDashboard();

      await service.maybeAutoStart();
      expect(service.active()).toBe(false);
    });

    it('does not start again after the user finished it', async () => {
      getState.mockResolvedValue({
        lastStep: 6,
        startedAt: '2026-01-01',
        completedAt: '2026-01-01',
        dismissedAt: null,
      });
      service = build();
      await openDashboard();

      await service.maybeAutoStart();
      expect(service.active()).toBe(false);
    });

    /** Anchored bubbles have nowhere sensible to sit on a phone, and the CRM is a desktop
     * product — the mobile surfaces are the companion apps. */
    it('does not take over a small viewport', async () => {
      vi.stubGlobal('innerWidth', 480);
      await service.maybeAutoStart();
      expect(service.active()).toBe(false);
    });

    it('can still be started by hand after a skip', async () => {
      getState.mockResolvedValue({
        lastStep: 3,
        startedAt: '2026-01-01',
        completedAt: null,
        dismissedAt: '2026-01-01',
      });
      service = build();

      await service.start(true);
      expect(service.active()).toBe(true);
      expect(service.index()).toBe(0);
    });
  });

  describe('navigation', () => {
    it('resumes where it left off, and finishes on the last stop', async () => {
      getState.mockResolvedValue({ lastStep: 5, startedAt: '2026-01-01', completedAt: null, dismissedAt: null });
      service = build();

      await service.start();
      expect(service.index()).toBe(5);

      await service.next();
      expect(service.isLast()).toBe(true);

      await service.next();
      expect(service.active()).toBe(false);
      expect(setState).toHaveBeenCalledWith(expect.objectContaining({ completedAt: expect.any(String) }));
    });

    it('will not step back past the first stop', async () => {
      await service.start(true);
      await service.previous();
      expect(service.index()).toBe(0);
    });

    it('ignores an out-of-range jump', async () => {
      await service.start(true);
      await service.goTo(99);
      expect(service.index()).toBe(0);
    });
  });

  it('exposes the current stop’s anchor only while running', async () => {
    await service.start(true);
    expect(service.activeAnchor()).toBe(TOUR_STOPS[0]?.anchor ?? null);

    await service.skip();
    expect(service.activeAnchor()).toBeNull();
  });

  /** Showing a viewer an action they will be refused is a dead end delivered in advance. */
  it('uses viewer copy for a viewer', async () => {
    user.set({ tenant_demo_mode_at: new Date(), role: 'viewer' });
    await service.start(true);
    await service.next();

    expect(service.body()).toBe(TOUR_STOPS[1]?.viewerBody);
    expect(service.body()).not.toMatch(/editable cell/i);
  });

  it('uses the default copy for an admin', async () => {
    await service.start(true);
    await service.next();
    expect(service.body()).toBe(TOUR_STOPS[1]?.body);
  });

  /** A tour is a nicety. Failing to read or write its progress must never block the shell. */
  it('survives a failing progress endpoint', async () => {
    getState.mockRejectedValue(new Error('offline'));
    setState.mockRejectedValue(new Error('offline'));
    service = build();
    await openDashboard();

    await expect(service.maybeAutoStart()).resolves.toBeUndefined();
    expect(service.active()).toBe(true);
    await expect(service.next()).resolves.toBeUndefined();
  });

  /**
   * Nonprofit and church workspaces hide canvassing by default (ORG_MODE_MODULE_DEFAULTS). Left
   * unfiltered the tour would navigate them to /canvassing and spotlight `nav-canvassing`, an
   * anchor the sidebar never renders — a bubble pointing at nothing, on a page the workspace has
   * deliberately turned off.
   */
  describe('module-aware stops', () => {
    it('drops a stop whose module the workspace has turned off', () => {
      expect(service.stops().some((s) => s.id === 'canvassing')).toBe(true);

      enabledModules.set(new Set<ModuleId>(['donations', 'volunteerAccess']));

      expect(service.stops().some((s) => s.id === 'canvassing')).toBe(false);
      expect(service.stops().length).toBe(TOUR_STOPS.length - 1);
    });

    it('keeps every module-free stop whatever is turned off', () => {
      enabledModules.set(new Set<ModuleId>());
      const universal = TOUR_STOPS.filter((s) => !s.moduleId).map((s) => s.id);
      expect(service.stops().map((s) => s.id)).toEqual(universal);
    });

    it('reports the last stop against the filtered list', async () => {
      enabledModules.set(new Set<ModuleId>());
      await service.start();
      await service.goTo(service.stops().length - 1);
      expect(service.isLast()).toBe(true);
    });
  });
});
