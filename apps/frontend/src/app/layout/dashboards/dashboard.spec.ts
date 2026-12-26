import { CUSTOM_ELEMENTS_SCHEMA, computed, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterModule } from '@angular/router';
import { Icon } from '@icons/icon';
import { CAN_WRITE } from '@uxcommon/write-access';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AuthService } from '../../auth/auth-service';
import { SidebarService } from 'apps/frontend/src/app/layout/sidebar/sidebar-service';
import { TabTitleService } from '../../services/tab-title.service';
import { TourService } from '../tour/tour.service';
import { Dashboard } from './dashboard';

describe('Dashboard', () => {
  let fixture: ComponentFixture<Dashboard>;
  let userSignal: ReturnType<typeof signal<{ role: string } | null>>;
  let mockSidebarSvc: { isMobileOpen: () => boolean };

  beforeEach(async () => {
    userSignal = signal<{ role: string } | null>(null);
    mockSidebarSvc = { isMobileOpen: () => false };

    await TestBed.configureTestingModule({
      imports: [Dashboard],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { getUserSignal: () => userSignal } },
        { provide: CAN_WRITE, useFactory: () => computed(() => userSignal()?.role !== 'viewer') },
        { provide: SidebarService, useValue: mockSidebarSvc },
      ],
    })
      // Child components (navbar/sidebar/alerts) have their own specs; here we
      // only exercise Dashboard's own DI wiring and computed state.
      .overrideComponent(Dashboard, { set: { template: '<div></div>' } })
      .compileComponents();

    fixture = TestBed.createComponent(Dashboard);
    fixture.detectChanges();
  });

  it('is not in viewer mode for a non-viewer user', () => {
    userSignal.set({ role: 'admin' });
    fixture.detectChanges();

    expect((fixture.componentInstance as unknown as { isViewer: () => boolean }).isViewer()).toBe(false);
  });

  it('is in viewer mode when the current user has the viewer role', () => {
    userSignal.set({ role: 'viewer' });
    fixture.detectChanges();

    expect((fixture.componentInstance as unknown as { isViewer: () => boolean }).isViewer()).toBe(true);
  });

  it('is not in viewer mode when there is no signed-in user', () => {
    userSignal.set(null);
    fixture.detectChanges();

    expect((fixture.componentInstance as unknown as { isViewer: () => boolean }).isViewer()).toBe(false);
  });

  it('delegates isMobileOpen() to the sidebar service', () => {
    mockSidebarSvc.isMobileOpen = () => true;

    expect(fixture.componentInstance.isMobileOpen()).toBe(true);
  });
});

describe('Dashboard with its own template', () => {
  let fixture: ComponentFixture<Dashboard>;
  const maybeAutoStart = vi.fn();
  const loadOptional = vi.fn();

  beforeEach(async () => {
    maybeAutoStart.mockReset().mockResolvedValue(undefined);
    loadOptional.mockReset().mockResolvedValue(undefined);
    await TestBed.configureTestingModule({
      imports: [Dashboard],
      providers: [
        provideRouter(['dashboard', 'people'].map((path) => ({ path, children: [] }))),
        { provide: AuthService, useValue: { getUserSignal: () => signal(null) } },
        { provide: SidebarService, useValue: { isMobileOpen: () => false } },
        { provide: TourService, useValue: { maybeAutoStart } },
        { provide: SettingsService, useValue: { loadOptional } },
      ],
    })
      // The child components are left as unknown elements; only the shell itself is under test.
      .overrideComponent(Dashboard, { set: { imports: [RouterModule, Icon], schemas: [CUSTOM_ELEMENTS_SCHEMA] } })
      .compileComponents();

    fixture = TestBed.createComponent(Dashboard);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  });

  afterEach(() => fixture.nativeElement.remove());

  // frontend2-9: with <base href="/"> the browser would load /#main-content and leave the page.
  it('moves focus to the content, without leaving the page, when "Skip to main content" is used', () => {
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('a[href="#main-content"]');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe('main-content');
  });

  // frontend2-3: without the settings, every page shows the default currency and date format.
  it('loads the workspace settings once, whichever page opens first', async () => {
    await TestBed.inject(Router).navigateByUrl('/people');
    expect(loadOptional).toHaveBeenCalledOnce();
  });

  // tour-1: the tour waits for the dashboard, so the shell has to offer it after later page changes.
  it('offers the tour again each time a page opens', async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/people');
    maybeAutoStart.mockClear();
    await router.navigateByUrl('/dashboard');

    expect(maybeAutoStart).toHaveBeenCalledOnce();
  });

  // UX-62: a page change was silent for a screen reader.
  it('says the title of a new page once, and says nothing for the first page or a change of filter', async () => {
    vi.useFakeTimers();
    try {
      const router = TestBed.inject(Router);
      const tabTitle = TestBed.inject(TabTitleService);
      const region: HTMLElement = fixture.nativeElement.querySelector('p[aria-live="polite"]');
      const said: string[] = [];
      const open = async (url: string, screen: string): Promise<void> => {
        await router.navigateByUrl(url);
        tabTitle.setScreen(screen);
        await vi.advanceTimersByTimeAsync(5000);
        fixture.detectChanges();
        said.push(region.textContent ?? '');
      };

      await open('/dashboard', 'Dashboard');
      await open('/people', 'People');
      // A record page changes its title again when it saves; that is not a page change.
      await open('/people?tag=donor', 'Something else');
      expect(said).toEqual(['', 'People', 'People']);
    } finally {
      vi.useRealTimers();
    }
  });
});
