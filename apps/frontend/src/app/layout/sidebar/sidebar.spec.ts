import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Sidebar } from './sidebar';
import { SidebarService } from './sidebar-service';
import { SidebarItems, type ISidebarItem } from './sidebar-items';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AuthService } from '../../auth/auth-service';
import { CampaignContextService } from '../../services/campaign-context.service';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { DuplicatesService } from '@experiences/duplicates/services/duplicates-service';
import { DeliveriesRequestsService } from '@experiences/deliveries/services/deliveries-requests-service';
import { VolunteerAccessService } from '@experiences/volunteer-access/services/volunteer-access-service';
import { EmailsService } from '@experiences/emails/services/emails-service';
import { EmailFoldersStore } from '@experiences/emails/services/store/email-folders.store';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NavigationStart, Router, provideRouter } from '@angular/router';
import { Component, signal, type WritableSignal } from '@angular/core';

describe('Sidebar Component', () => {
  let component: Sidebar;
  let fixture: ComponentFixture<Sidebar>;
  let mockSidebarSvc: any;
  let mockAuthService: any;
  let mockTasksSvc: any;

  /** The component reads the width of the window at construction, so call this before creating the
   *  fixture you want to test. */
  function setScreen(screen: 'phone' | 'narrow' | 'large'): void {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === '(width < 40rem)' ? screen === 'phone' : screen === 'large',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  }

  function setLargeScreen(matches: boolean): void {
    setScreen(matches ? 'large' : 'narrow');
  }

  beforeEach(async () => {
    setLargeScreen(false);
    mockSidebarSvc = {
      getItems: vi.fn().mockReturnValue(signal([{ label: 'Test Item' }])),
      closeMobile: vi.fn(),
      isCollapsed: vi.fn().mockReturnValue(false),
      isFull: vi.fn().mockReturnValue(true),
      isHalf: vi.fn().mockReturnValue(false),
      isMobileOpen: vi.fn().mockReturnValue(true),
      toggleCollapsed: vi.fn(),
      toggleDrawer: vi.fn(),
    };

    mockAuthService = {
      getUser: vi.fn().mockReturnValue({ role: 'admin' }),
      getUserSignal: vi.fn().mockReturnValue(signal({ role: 'admin' })),
    };

    mockTasksSvc = {
      countSlaBreaches: vi.fn().mockResolvedValue(0),
    };

    await TestBed.configureTestingModule({
      imports: [Sidebar],
      providers: [
        { provide: SidebarService, useValue: mockSidebarSvc },
        { provide: AuthService, useValue: mockAuthService },
        { provide: TasksService, useValue: mockTasksSvc },
        provideRouter([]), // needed for RouterLink
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(Sidebar);
    component = fixture.componentInstance;
  });

  it('should retrieve items from SidebarService', () => {
    fixture.detectChanges();
    expect(component['items']()).toEqual([{ label: 'Test Item' }]);
    expect(mockSidebarSvc.getItems).toHaveBeenCalled();
  });

  it('should check if section is collapsed', () => {
    expect(component['isCollapsed']('section1')).toBe(false);
    expect(mockSidebarSvc.isCollapsed).toHaveBeenCalledWith('section1');
  });

  it('should hide adminOnly sections from editors', () => {
    mockAuthService.getUser.mockReturnValue({ role: 'user' });
    mockSidebarSvc.getItems.mockReturnValue(
      signal([
        { name: 'Admin', type: 'subheading', adminOnly: true, children: [] },
        { name: 'People', route: '/people' },
      ]),
    );
    expect(component['items']().map((item: { name: string }) => item.name)).toEqual(['People']);
  });

  it('should honor collapse state on the expanded desktop sidebar', () => {
    // The only place chevrons exist: large screen, full drawer, mobile menu closed.
    setLargeScreen(true);
    mockSidebarSvc.isCollapsed.mockReturnValue(true);
    mockSidebarSvc.isMobileOpen.mockReturnValue(false);
    const desktop = TestBed.createComponent(Sidebar).componentInstance;
    expect(desktop['isVisuallyCollapsed']('section1')).toBe(true);
  });

  it('should ignore collapse state in the menu of a phone', () => {
    setScreen('phone');
    mockSidebarSvc.isCollapsed.mockReturnValue(true);
    // The menu has no chevrons, so a collapsed section would be a dead end — it always shows everything.
    const phone = TestBed.createComponent(Sidebar).componentInstance;
    expect(phone['isVisuallyCollapsed']('section1')).toBe(false);
    expect(phone['isEffectivelyNarrow']()).toBe(false);
  });

  describe('the menu of a phone', () => {
    let page: ComponentFixture<Sidebar>;
    let open: WritableSignal<boolean>;

    const menu = (): HTMLDialogElement => page.nativeElement.querySelector('dialog');

    // jsdom has no PointerEvent with a pointer type.
    const touch = (type: string, x: number, y: number, pointerType = 'touch'): void => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      menu().querySelector('.modal-box')?.dispatchEvent(event);
    };

    beforeEach(() => {
      setScreen('phone');
      open = signal(false);
      mockSidebarSvc.isMobileOpen.mockImplementation(() => open());
      mockSidebarSvc.closeMobile.mockImplementation(() => open.set(false));
      // jsdom has no modal dialogs.
      HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
        this.open = true;
      };
      HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
        this.open = false;
      };
      page = TestBed.createComponent(Sidebar);
      page.detectChanges();
      open.set(true);
      page.detectChanges();
    });

    it('opens and closes as a dialog, and takes the place of the sidebar', () => {
      expect(menu().open).toBe(true);
      expect(page.nativeElement.querySelectorAll('nav')).toHaveLength(1);

      open.set(false);
      page.detectChanges();
      expect(menu().open).toBe(false);
    });

    it('closes with its button, a tap beside it, and Escape or the back gesture', () => {
      const ways = [
        () => menu().querySelector<HTMLButtonElement>('button[aria-label="Close navigation menu"]')?.click(),
        () =>
          menu()
            .querySelector('form')
            ?.dispatchEvent(new Event('submit', { cancelable: true })),
        () => menu().dispatchEvent(new Event('cancel', { cancelable: true })),
      ];
      for (const close of ways) {
        open.set(true);
        close();
        expect(open()).toBe(false);
      }
    });

    it('closes on a swipe to the left, and on no other movement', () => {
      const move = (from: [number, number], to: [number, number], pointerType?: string): void => {
        touch('pointerdown', ...from, pointerType);
        touch('pointerup', ...to, pointerType);
      };
      move([200, 100], [170, 100]); // too short
      move([100, 100], [200, 100]); // to the right
      move([200, 100], [130, 300]); // mostly down
      move([200, 100], [100, 100], 'mouse');
      expect(open()).toBe(true);

      touch('pointerdown', 200, 100);
      touch('pointercancel', 190, 140); // the browser scrolls instead
      touch('pointerup', 100, 140);
      expect(open()).toBe(true);

      move([200, 100], [130, 110]);
      expect(open()).toBe(false);
    });

    it('closes when the browser goes back, but not when the page only updates its address', () => {
      const events = TestBed.inject(Router).events as unknown as { next(event: NavigationStart): void };
      events.next(new NavigationStart(1, '/people?q=a', 'imperative'));
      expect(open()).toBe(true);
      events.next(new NavigationStart(2, '/dashboard', 'popstate'));
      expect(open()).toBe(false);
    });
  });

  it('closes the menu when the window is too wide for it', () => {
    setLargeScreen(false);
    TestBed.createComponent(Sidebar).detectChanges();
    expect(mockSidebarSvc.closeMobile).toHaveBeenCalled();
  });

  it('should ignore collapse state on the narrow icon rail', () => {
    mockSidebarSvc.isCollapsed.mockReturnValue(true);
    // The default screen of these tests is the narrow window.
    mockSidebarSvc.isMobileOpen.mockReturnValue(false);
    expect(component['isVisuallyCollapsed']('section1')).toBe(false);
  });

  it('should name the width button for what it will do, and switch the width when clicked', () => {
    setLargeScreen(true);
    mockSidebarSvc.isMobileOpen.mockReturnValue(false);
    const buttonIn = (f: ComponentFixture<Sidebar>): HTMLButtonElement =>
      f.nativeElement.querySelector('[data-testid="sidebar-width-toggle"]');

    const full = TestBed.createComponent(Sidebar);
    full.detectChanges();
    expect(buttonIn(full).textContent?.trim()).toBe('Collapse sidebar');
    expect(buttonIn(full).getAttribute('aria-label')).toBe('Collapse sidebar');
    buttonIn(full).click();
    expect(mockSidebarSvc.toggleDrawer).toHaveBeenCalledTimes(1);

    mockSidebarSvc.isHalf.mockReturnValue(true);
    const rail = TestBed.createComponent(Sidebar);
    rail.detectChanges();
    expect(buttonIn(rail).textContent?.trim()).toBe('');
    expect(buttonIn(rail).getAttribute('aria-label')).toBe('Expand sidebar');
    expect(buttonIn(rail).getAttribute('title')).toBe('Expand sidebar');
  });

  it('should give each entry of the icon rail a name for the pointer and for a screen reader', () => {
    setLargeScreen(true);
    mockSidebarSvc.isMobileOpen.mockReturnValue(false);
    mockSidebarSvc.getItems.mockReturnValue(signal([{ name: 'Lists', route: '/lists', icon: 'queue-list' }]));
    const entryIn = (f: ComponentFixture<Sidebar>): HTMLAnchorElement =>
      f.nativeElement.querySelector('a[href="/lists"]');

    const full = TestBed.createComponent(Sidebar);
    full.detectChanges();
    expect(entryIn(full).textContent?.trim()).toBe('Lists');
    expect(entryIn(full).hasAttribute('title')).toBe(false);

    mockSidebarSvc.isHalf.mockReturnValue(true);
    const rail = TestBed.createComponent(Sidebar);
    rail.detectChanges();
    expect(entryIn(rail).title).toBe('Lists');
    expect(entryIn(rail).getAttribute('aria-label')).toBe('Lists');
    // The app's tooltip is not shown for a control whose text already says the same.
    expect(entryIn(rail).textContent?.trim()).toBe('');
  });

  /**
   * Module visibility. An off module — off by the MODE's default or by an explicit USER
   * override — is DIMMED, not dropped: it stays visible so the user learns it exists,
   * and clicking it explains instead of navigating. The route stays resolvable and the
   * `g` chord keeps working, because "off" is a default the user can undo, not a
   * permission.
   */
  describe('organization mode', () => {
    function buildWith(mode: string, overrides: Record<string, boolean> = {}, role = 'admin'): Sidebar {
      TestBed.resetTestingModule();
      setLargeScreen(false);
      const user = signal({ role, tenant_org_mode: mode, tenant_module_overrides: overrides });
      TestBed.configureTestingModule({
        imports: [Sidebar],
        providers: [
          { provide: SidebarService, useValue: { ...mockSidebarSvc, getItems: () => signal(SidebarItems) } },
          { provide: AuthService, useValue: { getUser: () => user(), getUserSignal: () => user } },
          { provide: TasksService, useValue: mockTasksSvc },
          { provide: SettingsService, useValue: { snapshotSignal: signal({}), upsert: vi.fn() } },
          { provide: AlertService, useValue: { showInfo: vi.fn(), showError: vi.fn() } },
          provideRouter([]),
        ],
      });
      return TestBed.createComponent(Sidebar).componentInstance;
    }

    function find(cmp: Sidebar, name: string) {
      const items = (cmp as any).items() as ISidebarItem[];
      return items.flatMap((i) => (i.children ? [i, ...i.children] : [i])).find((i) => i.name === name);
    }

    it('dims canvassing in church mode (off by mode default, still visible)', () => {
      const cmp = buildWith('church');
      expect(find(cmp, 'Canvassing')?.dimmed).toBe(true);
      expect(find(cmp, 'Canvassing')?.hidden).toBeFalsy();
    });

    it('dims donations in office mode', () => {
      const cmp = buildWith('office');
      expect(find(cmp, 'Donations')?.dimmed).toBe(true);
      expect(find(cmp, 'Donations')?.hidden).toBeFalsy();
    });

    it('dims a module the user explicitly turned off, same as a mode default', () => {
      const campaign = buildWith('campaign', { donations: false });
      expect(find(campaign, 'Donations')?.dimmed).toBe(true);
      expect(find(campaign, 'Donations')?.hidden).toBeFalsy();

      // Same treatment when the user's decision matches the mode default.
      const church = buildWith('church', { canvassing: false });
      expect(find(church, 'Canvassing')?.dimmed).toBe(true);
      expect(find(church, 'Canvassing')?.hidden).toBeFalsy();
    });

    it('keeps them fully visible in campaign mode', () => {
      const cmp = buildWith('campaign');
      expect(find(cmp, 'Canvassing')?.hidden).toBeFalsy();
      expect(find(cmp, 'Canvassing')?.dimmed).toBeFalsy();
    });

    it('lets an explicit override re-show a module the mode turned off', () => {
      const cmp = buildWith('church', { canvassing: true });
      expect(find(cmp, 'Canvassing')?.hidden).toBeFalsy();
      expect(find(cmp, 'Canvassing')?.dimmed).toBeFalsy();
    });

    it('never hides or dims an entry that belongs to no optional module', () => {
      const cmp = buildWith('church');
      expect(find(cmp, 'Teams')?.hidden).toBeFalsy();
      expect(find(cmp, 'Teams')?.dimmed).toBeFalsy();
      expect(find(cmp, 'People')?.hidden).toBeFalsy();
      expect(find(cmp, 'People')?.dimmed).toBeFalsy();
    });

    it('words the mode-sensitive entries from the term table', () => {
      const cmp = buildWith('church');
      const canvassing = find(cmp, 'Canvassing');
      expect(canvassing).toBeDefined();
      expect((cmp as any).label(canvassing)).toBe('Visitation');
      expect((cmp as any).label(find(cmp, 'Donations'))).toBe('Giving');
    });

    it('toasts instead of navigating when a dimmed entry is clicked', () => {
      const cmp = buildWith('office');
      const donations = find(cmp, 'Donations');
      const event = { preventDefault: vi.fn() };
      (cmp as any).onNavClick(donations, event);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(TestBed.inject(AlertService).showInfo).toHaveBeenCalledWith('Turn on Donations in Workspace → Modules.');
      expect(mockSidebarSvc.closeMobile).not.toHaveBeenCalled();
    });

    it('sends people who cannot open Workspace to an admin instead', () => {
      const cmp = buildWith('office', {}, 'editor');
      const event = { preventDefault: vi.fn() };
      (cmp as any).onNavClick(find(cmp, 'Donations'), event);
      (cmp as any).onNavClick({ ...find(cmp, 'Donations'), planLocked: true }, event);

      const info = TestBed.inject(AlertService).showInfo;
      expect(info).toHaveBeenNthCalledWith(1, 'Ask a workspace admin to turn on Donations.');
      expect(info).toHaveBeenNthCalledWith(
        2,
        'Donations requires the Grassroots plan or higher. Ask a workspace admin to upgrade.',
      );
    });

    it('points an admin at Billing for a plan-locked entry', () => {
      const cmp = buildWith('campaign');
      (cmp as any).onNavClick({ ...find(cmp, 'Donations'), planLocked: true }, { preventDefault: vi.fn() });
      expect(TestBed.inject(AlertService).showInfo).toHaveBeenCalledWith(
        'Donations requires the Grassroots plan or higher. Upgrade in Workspace → Billing.',
      );
    });

    it('closes the mobile menu, with no toast, when an enabled entry is clicked', () => {
      const cmp = buildWith('campaign');
      const donations = find(cmp, 'Donations');
      const event = { preventDefault: vi.fn() };
      (cmp as any).onNavClick(donations, event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(TestBed.inject(AlertService).showInfo).not.toHaveBeenCalled();
      expect(mockSidebarSvc.closeMobile).toHaveBeenCalled();
    });

    it('names the off reason in the dimmed entry tooltip, using the mode wording', () => {
      const cmp = buildWith('office');
      expect((cmp as any).tooltipFor(find(cmp, 'Donations'))).toBe('Donations is turned off for this workspace');
    });
  });

  /**
   * REVIEW10 NET-7. The Inbox badge count comes from `emails.countAssignedOpen`, and the server
   * refuses every `emails.*` call (reads included) on a plan without the shared inbox. The
   * sidebar asked for it on every app load regardless of plan, so every Free workspace got one
   * refused request and one error message per load. The sidebar must not ask at all unless the
   * plan includes the inbox, must wait for the plan to be known, and must leave the badge empty
   * (no number, no error message) when the request fails.
   *
   * The other half — the request opting out of the global error message — is asserted in
   * `emails-service.spec.ts`, against the real tRPC error link.
   */
  describe('Inbox badge count and the plan gate (REVIEW10 NET-7)', () => {
    interface TestUser {
      role: string;
      tenant_plan?: string;
      tenant_demo_mode_at?: Date | null;
      avatar_url?: string;
    }

    const FREE: TestUser = { role: 'admin', tenant_plan: 'free' };
    const GRASSROOTS: TestUser = { role: 'admin', tenant_plan: 'grassroots' };

    let user: WritableSignal<TestUser | null>;
    let storeCount: WritableSignal<number | null>;
    let activeCampaignId: WritableSignal<string | null>;
    let countAssignedOpen: ReturnType<typeof vi.fn>;
    let alerts: { showError: ReturnType<typeof vi.fn>; showInfo: ReturnType<typeof vi.fn> };
    let inbox: ComponentFixture<Sidebar>;

    /** Builds the sidebar with the real nav items and every badge request mocked, so the only
     *  requests and messages in play are the ones each test sets up. */
    function build(initialUser: TestUser | null): void {
      TestBed.resetTestingModule();
      setLargeScreen(true);
      user = signal(initialUser);
      storeCount = signal(null);
      activeCampaignId = signal(null);
      alerts = { showError: vi.fn(), showInfo: vi.fn() };
      TestBed.configureTestingModule({
        imports: [Sidebar],
        providers: [
          { provide: SidebarService, useValue: { ...mockSidebarSvc, getItems: () => signal(SidebarItems) } },
          { provide: AuthService, useValue: { getUser: () => user(), getUserSignal: () => user } },
          { provide: TasksService, useValue: mockTasksSvc },
          { provide: DuplicatesService, useValue: { countQueue: vi.fn().mockResolvedValue(0) } },
          { provide: DeliveriesRequestsService, useValue: { getReadyCount: vi.fn().mockResolvedValue(0) } },
          {
            provide: VolunteerAccessService,
            useValue: { pendingApprovals: signal(null), refreshPendingCount: vi.fn().mockResolvedValue(undefined) },
          },
          { provide: EmailsService, useValue: { countAssignedOpen } },
          { provide: EmailFoldersStore, useValue: { assignedOpenCount: storeCount } },
          { provide: CampaignContextService, useValue: { activeCampaignId } },
          { provide: SettingsService, useValue: { snapshotSignal: signal({}), upsert: vi.fn() } },
          { provide: AlertService, useValue: alerts },
          provideRouter([]),
        ],
      });
      inbox = TestBed.createComponent(Sidebar);
    }

    /** Runs the pending effects, lets the mocked requests settle, and re-renders. */
    async function settle(): Promise<void> {
      inbox.detectChanges();
      await inbox.whenStable();
      inbox.detectChanges();
    }

    function inboxLink(): HTMLAnchorElement {
      const links = Array.from((inbox.nativeElement as HTMLElement).querySelectorAll('a'));
      const link = links.find((a) => a.textContent?.includes('Inbox'));
      if (!link) throw new Error('The Inbox entry was not rendered');
      return link;
    }

    /** The number shown on the Inbox entry, or null when the entry carries no badge. */
    function inboxBadge(): string | null {
      return inboxLink().querySelector('[data-badge]')?.textContent?.trim() ?? null;
    }

    /** A request the test settles by hand, to control when the answer arrives. */
    function deferred(): { promise: Promise<number>; resolve: (value: number) => void } {
      let resolve: (value: number) => void = () => undefined;
      const promise = new Promise<number>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    }

    beforeEach(() => {
      countAssignedOpen = vi.fn().mockResolvedValue(4);
    });

    it('does not request the count, and shows no error, on a plan without the inbox', async () => {
      build(FREE);
      await settle();

      expect(countAssignedOpen).not.toHaveBeenCalled();
      expect(alerts.showError).not.toHaveBeenCalled();
      expect(inboxBadge()).toBeNull();
      // The entry is still there, dimmed and plan-locked — only the request is gone.
      expect(inboxLink().getAttribute('aria-disabled')).toBe('true');
    });

    it('requests the count once and shows it on a plan with the inbox', async () => {
      build(GRASSROOTS);
      await settle();

      expect(countAssignedOpen).toHaveBeenCalledTimes(1);
      expect(inboxBadge()).toBe('4');
      expect(inboxLink().getAttribute('aria-disabled')).toBeNull();
    });

    it('requests the count in a demo workspace whose stored plan is Free (demo gates as the top tier)', async () => {
      build({ ...FREE, tenant_demo_mode_at: new Date('2026-08-10T00:00:00Z') });
      await settle();

      expect(countAssignedOpen).toHaveBeenCalledTimes(1);
      expect(inboxBadge()).toBe('4');
    });

    it('leaves the badge empty and shows no error when the count request fails', async () => {
      countAssignedOpen.mockRejectedValue(new Error('Shared inbox (mailbox sync) requires the Grassroots plan'));
      build(GRASSROOTS);
      await settle();

      expect(countAssignedOpen).toHaveBeenCalledTimes(1);
      expect(inboxBadge()).toBeNull();
      expect(alerts.showError).not.toHaveBeenCalled();
    });

    it('waits for the plan: no request while the user is unknown, exactly one once the plan includes the inbox', async () => {
      build(null);
      await settle();
      expect(countAssignedOpen).not.toHaveBeenCalled();
      expect(inboxBadge()).toBeNull();

      user.set(GRASSROOTS);
      await settle();
      expect(countAssignedOpen).toHaveBeenCalledTimes(1);
      expect(inboxBadge()).toBe('4');

      // A user update that leaves the plan alone (a new avatar) must not ask again.
      user.set({ ...GRASSROOTS, avatar_url: 'https://example.com/a.png' });
      await settle();
      expect(countAssignedOpen).toHaveBeenCalledTimes(1);
    });

    it('makes no request when the user becomes known on a plan without the inbox', async () => {
      build(null);
      await settle();

      user.set(FREE);
      await settle();

      expect(countAssignedOpen).not.toHaveBeenCalled();
      expect(alerts.showError).not.toHaveBeenCalled();
    });

    it('requests the count after an upgrade in the same session', async () => {
      build(FREE);
      await settle();
      expect(countAssignedOpen).not.toHaveBeenCalled();

      user.set(GRASSROOTS);
      await settle();

      expect(countAssignedOpen).toHaveBeenCalledTimes(1);
      expect(inboxBadge()).toBe('4');
    });

    it('empties the badge on a downgrade, and a failed request after re-upgrading does not bring the old count back', async () => {
      build(GRASSROOTS);
      await settle();
      expect(inboxBadge()).toBe('4');

      user.set(FREE);
      // The Inbox page's own live count, were it still held, must not show either.
      storeCount.set(7);
      await settle();
      expect(inboxBadge()).toBeNull();

      storeCount.set(null);
      countAssignedOpen.mockRejectedValue(new Error('offline'));
      user.set(GRASSROOTS);
      await settle();

      expect(countAssignedOpen).toHaveBeenCalledTimes(2);
      expect(inboxBadge()).toBeNull();
      expect(alerts.showError).not.toHaveBeenCalled();
    });

    it('ignores an answer that arrives after the plan stopped including the inbox', async () => {
      const first = deferred();
      const second = deferred();
      countAssignedOpen.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      build(GRASSROOTS);
      inbox.detectChanges();
      expect(countAssignedOpen).toHaveBeenCalledTimes(1);

      user.set(FREE);
      inbox.detectChanges();
      first.resolve(9);
      await settle();

      // Back on a plan with the inbox, with the new request still unanswered: the count asked
      // for before the downgrade must not be on show.
      user.set(GRASSROOTS);
      inbox.detectChanges();
      await Promise.resolve();
      inbox.detectChanges();
      expect(countAssignedOpen).toHaveBeenCalledTimes(2);
      expect(inboxBadge()).toBeNull();

      second.resolve(2);
      await settle();
      expect(inboxBadge()).toBe('2');
    });

    // S7:UI-5, F3:INB-8
    it('counts again when another campaign is selected, and shows no number until the answer arrives', async () => {
      build(GRASSROOTS);
      await settle();
      activeCampaignId.set('office'); // The first load finished: the count already asked for is for this campaign.
      await settle();
      expect(countAssignedOpen).toHaveBeenCalledTimes(1);
      expect(inboxBadge()).toBe('4');

      const election = deferred();
      countAssignedOpen.mockReturnValueOnce(election.promise);
      activeCampaignId.set('election');
      inbox.detectChanges();
      inbox.detectChanges();
      expect(countAssignedOpen).toHaveBeenCalledTimes(2);
      expect(inboxBadge()).toBeNull();

      election.resolve(1);
      await settle();
      expect(inboxBadge()).toBe('1');
    });

    it('ignores the count of the campaign selected before when it arrives last', async () => {
      const office = deferred();
      countAssignedOpen.mockReturnValueOnce(office.promise).mockResolvedValueOnce(1);
      build(GRASSROOTS);
      activeCampaignId.set('office');
      inbox.detectChanges();
      activeCampaignId.set('election');
      inbox.detectChanges();
      office.resolve(4);
      await settle();
      expect(inboxBadge()).toBe('1');
    });

    it('does not request the count for another campaign on a plan without the inbox', async () => {
      build(FREE);
      activeCampaignId.set('office');
      await settle();
      activeCampaignId.set('election');
      await settle();
      expect(countAssignedOpen).not.toHaveBeenCalled();
    });
  });

  // The count is of the selected campaign's requests, so the number of the campaign that was selected
  // before must not stay beside Canvassing. (S1:SCOPE-2)
  it('counts the ready delivery requests again when another campaign is selected, and not before', async () => {
    const activeCampaignId = signal<string | null>(null);
    const answers: Array<(count: number) => void> = [];
    const getReadyCount = vi.fn(() => new Promise<number>((resolve) => answers.push(resolve)));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [Sidebar],
      providers: [
        { provide: SidebarService, useValue: mockSidebarSvc },
        { provide: AuthService, useValue: mockAuthService },
        { provide: TasksService, useValue: mockTasksSvc },
        { provide: DuplicatesService, useValue: { countQueue: vi.fn().mockResolvedValue(0) } },
        { provide: DeliveriesRequestsService, useValue: { getReadyCount } },
        {
          provide: VolunteerAccessService,
          useValue: { pendingApprovals: signal(null), refreshPendingCount: vi.fn().mockResolvedValue(undefined) },
        },
        { provide: EmailFoldersStore, useValue: { assignedOpenCount: signal(null) } },
        { provide: CampaignContextService, useValue: { activeCampaignId } },
        provideRouter([]),
      ],
    });
    const sidebar = TestBed.createComponent(Sidebar);
    sidebar.detectChanges();
    activeCampaignId.set('1'); // The first load finished: the count already asked for is for this campaign.
    sidebar.detectChanges();
    expect(getReadyCount).toHaveBeenCalledTimes(1);

    activeCampaignId.set('2');
    sidebar.detectChanges();
    expect(getReadyCount).toHaveBeenCalledTimes(2);

    answers[1]?.(3);
    answers[0]?.(8); // The answer for the campaign that was selected before arrives last.
    await vi.waitFor(() => expect(sidebar.componentInstance['deliveriesReadyCount']()).toBe(3));
    await sidebar.whenStable();
    expect(sidebar.componentInstance['deliveriesReadyCount']()).toBe(3);
  });

  describe('the entry and group of the current page', () => {
    @Component({ template: '' })
    class Blank {}

    let page: ComponentFixture<Sidebar>;
    let harnessRouter: Router;

    async function open(url: string): Promise<void> {
      await harnessRouter.navigateByUrl(url);
      page.detectChanges();
    }

    /** The real sidebar with its real service, on the wide screen where groups can be closed. */
    async function start(url: string, pins: string[] = []): Promise<void> {
      TestBed.resetTestingModule();
      setLargeScreen(true);
      localStorage.clear();
      TestBed.configureTestingModule({
        imports: [Sidebar],
        providers: [
          { provide: AuthService, useValue: mockAuthService },
          { provide: TasksService, useValue: mockTasksSvc },
          provideRouter([{ path: '**', component: Blank }]),
        ],
      });
      harnessRouter = TestBed.inject(Router);
      TestBed.inject(SidebarService).setItems(structuredClone(SidebarItems));
      for (const pin of pins) TestBed.inject(SidebarService).setFavourite(pin, true);
      page = TestBed.createComponent(Sidebar);
      page.detectChanges();
      await open(url);
    }

    function currentEntries(): string[] {
      const links = (page.nativeElement as HTMLElement).querySelectorAll('a[aria-current="page"]');
      return Array.from(links).map(
        (link) =>
          link
            .querySelector('span')
            ?.textContent?.trim()
            .split(/\s{2,}/)[0] ?? '',
      );
    }

    const shows = (name: string): boolean =>
      Array.from((page.nativeElement as HTMLElement).querySelectorAll('nav a')).some((link) =>
        link.textContent?.includes(name),
      );

    const toggle = (name: string): void => {
      page.componentInstance['toggleCollapse'](name);
      page.changeDetectorRef.markForCheck();
      page.detectChanges();
    };

    it.each(['/people', '/people/5', '/households', '/households/5', '/companies', '/companies/5?tab=people'])(
      'marks People as current on %s',
      async (url) => {
        await start(url);
        expect(currentEntries()).toEqual(['People']);
      },
    );

    it('marks only the pinned Households entry on a household page', async () => {
      await start('/households/5', ['/households']);
      expect(currentEntries()).toEqual(['Households']);
      await open('/companies');
      expect(currentEntries()).toEqual(['People']);
    });

    it.each(['/users', '/activity', '/workspace/billing'])('opens the Admin group on %s', async (url) => {
      await start('/people');
      expect(shows('Users')).toBe(false);
      await open(url);
      expect(shows('Users')).toBe(true);
    });

    it('closes the Admin group again on other pages when the user never opened it', async () => {
      await start('/users');
      await open('/people');
      expect(shows('Users')).toBe(false);
    });

    it('keeps the Admin group open on other pages when the user opened it there', async () => {
      await start('/people');
      toggle('Admin');
      await open('/users');
      await open('/people');
      expect(shows('Users')).toBe(true);
    });

    it('lets the user close the group of the current page, until another entry is opened', async () => {
      await start('/users');
      toggle('Admin');
      expect(shows('Users')).toBe(false);
      await open('/users/5');
      expect(shows('Users')).toBe(false);
      toggle('Admin');
      expect(shows('Users')).toBe(true);
      toggle('Admin');
      await open('/activity');
      expect(shows('Users')).toBe(true);
    });
  });
});
