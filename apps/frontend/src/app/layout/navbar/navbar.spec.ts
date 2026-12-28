import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Navbar } from './navbar';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { FullScreenService } from '../../services/fullscreen.service';
import { SearchService } from '../../services/api/search-service';
import { CommandPaletteService } from '../../services/command-palette.service';
import { SidebarService } from 'apps/frontend/src/app/layout/sidebar/sidebar-service';
import { ThemeService } from 'apps/frontend/src/app/layout/theme/theme-service';
import { NotificationsService } from '../../services/api/notifications-service';
import { EmailActionsStore } from '../../experiences/emails/services/store/email-actions.store';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { provideRouter } from '@angular/router';

describe('Navbar Component', () => {
  let component: Navbar;
  let fixture: ComponentFixture<Navbar>;

  let mockAuthSvc: any;
  let mockFullScreenSvc: any;
  let mockSearchSvc: any;
  let mockPaletteSvc: any;
  let mockSidebarSvc: any;
  let mockThemeSvc: any;
  let mockNotificationsSvc: any;
  let initNotificationsSpy: any;
  let user: any;

  beforeEach(async () => {
    initNotificationsSpy = vi.spyOn(Navbar.prototype as any, 'initNotifications').mockReturnValue(Promise.resolve());

    user = signal<any>({ name: 'Test User', role: 'admin', tenant_org_mode: 'church' });

    mockAuthSvc = {
      signOut: vi.fn(),
      currentUser: vi.fn().mockReturnValue(user()),
      getUserSignal: vi.fn().mockReturnValue(user),
      resolveAvatarUrl: vi.fn().mockImplementation((url) => url),
    };

    mockFullScreenSvc = {
      isFullScreenMode: vi.fn().mockReturnValue(false),
      toggleFullScreen: vi.fn(),
    };

    mockSearchSvc = {
      typedText: signal(''),
      clearSearch: vi.fn(),
      doSearchImmediate: vi.fn(),
      doSearch: vi.fn(),
      // A grid is "present" in these specs, so ⌘K keeps its filter-the-page behavior.
      hasGridConsumer: vi.fn().mockReturnValue(true),
      registerGridConsumer: vi.fn(),
      unregisterGridConsumer: vi.fn(),
    };

    mockPaletteSvc = { open: vi.fn() };

    mockSidebarSvc = {
      isMobileOpen: vi.fn().mockReturnValue(false),
      openMobile: vi.fn(),
      // Used by the pc-favourite-toggle rendered inside the navbar
      findItemForUrl: vi.fn().mockReturnValue(undefined),
      toggleFavourite: vi.fn().mockReturnValue(false),
    };

    mockThemeSvc = {
      theme: vi.fn().mockReturnValue('light'),
      getTheme: vi.fn().mockReturnValue('light'),
      toggleTheme: vi.fn(),
    };

    mockNotificationsSvc = {
      getLatest: vi.fn().mockResolvedValue([]),
      getUnreadCount: vi.fn().mockResolvedValue(0),
      markRead: vi.fn().mockResolvedValue(undefined),
      markAllRead: vi.fn().mockResolvedValue(undefined),
    };

    const mockEmailActionsStore = {
      sendingCount: vi.fn().mockReturnValue(0),
    };

    await TestBed.configureTestingModule({
      imports: [Navbar],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: mockAuthSvc },
        { provide: FullScreenService, useValue: mockFullScreenSvc },
        { provide: SearchService, useValue: mockSearchSvc },
        { provide: CommandPaletteService, useValue: mockPaletteSvc },
        { provide: SidebarService, useValue: mockSidebarSvc },
        { provide: ThemeService, useValue: mockThemeSvc },
        { provide: NotificationsService, useValue: mockNotificationsSvc },
        { provide: EmailActionsStore, useValue: mockEmailActionsStore },
        // OrgModeService (behind the avatar-menu workspace header) reads the settings snapshot.
        { provide: SettingsService, useValue: { snapshotSignal: signal({}), upsert: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(Navbar);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('switches the theme from the top bar', () => {
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      'button[aria-label="Dark theme"]',
    );
    // Both icons stay in the page, so the change from one to the other can be animated.
    expect(button?.querySelectorAll('pc-swap pc-icon')).toHaveLength(2);
    button?.click();
    expect(mockThemeSvc.toggleTheme).toHaveBeenCalledTimes(1);
  });

  it('signs out from a real, focusable button, once per press', () => {
    const host = fixture.nativeElement as HTMLElement;
    const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign out');
    expect(button).toBeDefined();
    expect(button?.tabIndex).toBe(0);

    // jsdom has no popover support, and any click inside this menu closes it.
    const hidePopover = vi.fn();
    const menu = button?.closest('ul');
    if (menu) Object.assign(menu, { hidePopover });

    button?.click();

    expect(hidePopover).toHaveBeenCalledTimes(1);
    expect(mockAuthSvc.signOut).toHaveBeenCalledTimes(1);
  });

  it('has no button inside another button', () => {
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('button button')).toHaveLength(0);
  });

  it('should show search bar and set focus', async () => {
    component['showSearchBar']();
    expect(component['searchBarVisible']()).toBe(true);

    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 1 + 20)); // wait for queueMicrotask to execute
    // Checking focus is difficult without mounting to real DOM, but we can verify the signal.
  });

  it('should hide search bar', () => {
    component['showSearchBar']();
    component['hideSearchBar']();
    expect(component['searchBarVisible']()).toBe(false);
  });

  it('opens the command palette instead of the search bar when no grid is listening', () => {
    mockSearchSvc.hasGridConsumer.mockReturnValue(false);
    component['showSearchBar']();
    expect(mockPaletteSvc.open).toHaveBeenCalled();
    expect(component['searchBarVisible']()).toBe(false);
  });

  it('should toggle search bar visibility', () => {
    component['toggleSearch']();
    expect(component['searchBarVisible']()).toBe(true);
    component['toggleSearch']();
    expect(component['searchBarVisible']()).toBe(false);
  });

  it('should clear search and call search service', () => {
    component['searchStr'].set('test');
    component['clearSearch']();
    expect(component['searchStr']()).toBe('');
    expect(mockSearchSvc.clearSearch).toHaveBeenCalled();
  });

  it('should update search string and call search on input', () => {
    const mockEvent = { target: { value: 'query' } } as unknown as Event;
    component['onSearchInput'](mockEvent);

    expect(component['searchStr']()).toBe('query');
    expect(mockSearchSvc.doSearch).toHaveBeenCalledWith('query');
  });

  it('should perform immediate search on enter', () => {
    component['searchStr'].set('urgent');
    component['onSearchEnter']();
    expect(mockSearchSvc.doSearchImmediate).toHaveBeenCalledWith('urgent');
  });

  it('should hide search bar on blur if empty', () => {
    component['showSearchBar']();
    component['searchStr'].set('');
    component['onBlurSearchBar']();
    expect(component['searchBarVisible']()).toBe(false);
  });

  it('should NOT hide search bar on blur if not empty', () => {
    component['showSearchBar']();
    component['searchStr'].set('test');
    component['onBlurSearchBar']();
    expect(component['searchBarVisible']()).toBe(true);
  });

  it('should handle Ctrl+K to open search bar', () => {
    const event = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true });
    vi.spyOn(event, 'preventDefault');

    component.handleKeyDown(event);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(component['searchBarVisible']()).toBe(true);
  });

  it.each([
    ['a typed "k"', { key: 'k' }],
    ['the keys of the command palette', { key: 'k', ctrlKey: true, shiftKey: true }],
    ['another browser shortcut', { key: 'j', ctrlKey: true }],
  ])('leaves %s alone', (_what, init) => {
    const event = new KeyboardEvent('keydown', { ...init, cancelable: true });
    component.handleKeyDown(event);
    expect(event.defaultPrevented).toBe(false);
    expect(component['searchBarVisible']()).toBe(false);
  });

  it('should handle Escape to close search bar', () => {
    component['showSearchBar']();
    component['searchStr'].set('test');

    const event = new KeyboardEvent('keydown', { key: 'Escape' });
    component.handleKeyDown(event);

    expect(component['searchBarVisible']()).toBe(false);
    expect(component['searchStr']()).toBe('');
  });

  it('should fetch initial notifications and count on creation', async () => {
    initNotificationsSpy.mockRestore();

    mockNotificationsSvc.getUnreadCount.mockResolvedValue(3);
    mockNotificationsSvc.getLatest.mockResolvedValue([{ id: '1', title: 'N1' }]);

    await component['initNotifications']();

    expect(component.unreadCount()).toBe(3);
    expect(component.notifications()).toEqual([{ id: '1', title: 'N1' }]);
    expect(component.hasMore()).toBe(false);
  });

  it('should fetch new notifications if unread count increases during polling', async () => {
    component.unreadCount.set(2);
    component.notifications.set([{ id: 'old', title: 'Old' }]);

    mockNotificationsSvc.getUnreadCount.mockResolvedValue(4);
    mockNotificationsSvc.getLatest.mockResolvedValue([
      { id: '1', title: 'New 1' },
      { id: '2', title: 'New 2' },
    ]);

    await component['refreshCount']();

    expect(component.unreadCount()).toBe(4);
    expect(component.notifications()).toEqual([
      { id: '1', title: 'New 1' },
      { id: '2', title: 'New 2' },
    ]);
  });

  it('should load more notifications and append non-duplicate items', async () => {
    mockNotificationsSvc.getLatest.mockClear();
    component.notifications.set([{ id: '1', title: 'Notif 1' }]);
    component.hasMore.set(true);

    mockNotificationsSvc.getLatest.mockResolvedValue([
      { id: '1', title: 'Notif 1' },
      { id: '2', title: 'Notif 2' },
    ]);

    await component['loadMore']();

    expect(mockNotificationsSvc.getLatest).toHaveBeenCalledWith({ limit: 5, offset: 1 });
    expect(component.notifications()).toEqual([
      { id: '1', title: 'Notif 1' },
      { id: '2', title: 'Notif 2' },
    ]);
    expect(component.hasMore()).toBe(false);
  });

  // F4:SHR-10
  describe('when the first page is loaded again during "load more"', () => {
    const PAGE = 5;
    const ALL = Array.from({ length: 20 }, (_, i) => ({ id: String(i + 1), read: true }));
    let answers: Array<{ offset: number; answer: () => void; fail: () => void }>;

    const ids = () => component.notifications().map((n) => n.id);
    const firstIds = (count: number) => ALL.slice(0, count).map((n) => n.id);

    beforeEach(async () => {
      mockNotificationsSvc.getLatest.mockImplementation(({ offset }: { offset: number }) =>
        Promise.resolve(ALL.slice(offset, offset + PAGE)),
      );
      await component['fetchInitial']();
      await component['loadMore']();
      expect(ids()).toEqual(firstIds(2 * PAGE));
      answers = [];
      mockNotificationsSvc.getLatest.mockImplementation(
        ({ offset }: { offset: number }) =>
          new Promise((resolve, reject) =>
            answers.push({
              offset,
              answer: () => resolve(ALL.slice(offset, offset + PAGE)),
              fail: () => reject(new Error('offline')),
            }),
          ),
      );
    });

    it.each(['before', 'after'])('leaves no gap when the older rows arrive %s the first page', async (order) => {
      const more = component['loadMore']();
      const reload = component['fetchInitial']();
      const [older, first] = answers;
      if (order === 'before') older?.answer();
      else first?.answer();
      await (order === 'before' ? more : reload);
      if (order === 'before') first?.answer();
      else older?.answer();
      await Promise.all([more, reload]);

      expect(ids()).toEqual(firstIds(PAGE));

      const next = component['loadMore']();
      expect(answers[2]?.offset).toBe(PAGE);
      answers[2]?.answer();
      await next;
      expect(ids()).toEqual(firstIds(2 * PAGE));
    });

    it('starts no "load more" until the first page has arrived, though the older one has ended', async () => {
      const more = component['loadMore']();
      const reload = component['fetchInitial']();
      answers[0]?.answer();
      await more;
      await component['loadMore']();
      expect(answers).toHaveLength(2);
      answers[1]?.answer();
      await reload;
    });

    it('shows no error for a "load more" whose answer is no longer wanted', async () => {
      vi.spyOn(console, 'error').mockImplementation((): void => undefined);
      const showError = vi.spyOn(TestBed.inject(AlertService), 'showError');
      const more = component['loadMore']();
      const reload = component['fetchInitial']();
      answers[1]?.answer();
      await reload;
      answers[0]?.fail();
      await more;
      expect(showError).not.toHaveBeenCalled();
    });
  });

  it('should update local state when clickNotification is called and mark notification read', async () => {
    const notif = { id: 'notif-1', read: false, link: '/tasks' };
    component.notifications.set([notif]);
    component.unreadCount.set(1);

    await component['clickNotification'](notif);

    expect(mockNotificationsSvc.markRead).toHaveBeenCalledWith('notif-1');
    expect(component.notifications()[0]?.read).toBe(true);
    expect(component.unreadCount()).toBe(0);
  });

  it('should update local state and mark all as read when markAllAsRead is called', async () => {
    component.notifications.set([
      { id: '1', read: false },
      { id: '2', read: false },
    ]);
    component.unreadCount.set(2);

    const event = new Event('click');
    await component['markAllAsRead'](event);

    expect(mockNotificationsSvc.markAllRead).toHaveBeenCalled();
    expect(component.notifications().every((n) => n.read)).toBe(true);
    expect(component.unreadCount()).toBe(0);
  });

  it('should set the unread count on initNotifications', async () => {
    initNotificationsSpy.mockRestore();
    mockNotificationsSvc.getUnreadCount.mockResolvedValue(3);
    mockNotificationsSvc.getLatest.mockResolvedValue([]);

    await component['initNotifications']();

    expect(component.unreadCount()).toBe(3);
  });

  it('should refetch notifications on refreshCount when the count increases', async () => {
    component.unreadCount.set(2);
    mockNotificationsSvc.getUnreadCount.mockResolvedValue(3);
    mockNotificationsSvc.getLatest.mockResolvedValue([]);

    await component['refreshCount']();

    expect(component.unreadCount()).toBe(3);
    expect(mockNotificationsSvc.getLatest).toHaveBeenCalled();
  });

  // Read in another tab: the badge drops, and the list must drop its stale unread rows too.
  it('should refetch notifications on refreshCount when the count decreases', async () => {
    component.unreadCount.set(3);
    mockNotificationsSvc.getLatest.mockClear();
    mockNotificationsSvc.getUnreadCount.mockResolvedValue(1);
    mockNotificationsSvc.getLatest.mockResolvedValue([]);

    await component['refreshCount']();

    expect(mockNotificationsSvc.getLatest).toHaveBeenCalled();
  });

  describe('opening the notifications panel', () => {
    const panel = (): HTMLElement => {
      const bell = (fixture.nativeElement as HTMLElement).querySelector('button[aria-label^="Notifications"]');
      const target = document.getElementById(bell?.getAttribute('popovertarget') ?? '');
      if (!target) throw new Error('The bell opens nothing');
      return target;
    };
    /** What the browser sends when the panel opens or closes; jsdom has no popovers. */
    const toggle = (newState: 'open' | 'closed'): boolean =>
      panel().dispatchEvent(Object.assign(new Event('toggle'), { newState }));

    // The poll reloads only when the count changes, so a notification that arrives in the same
    // minute another is read leaves the count unchanged. Opening the panel must still show it.
    it('reloads the list on open even when it already has items', async () => {
      component.notifications.set([{ id: 'old', title: 'Old' }]);
      mockNotificationsSvc.getLatest.mockClear();
      mockNotificationsSvc.getLatest.mockResolvedValue([
        { id: 'new', title: 'New' },
        { id: 'old', title: 'Old' },
      ]);

      toggle('open');
      await vi.waitFor(() => expect(component.notifications()).toHaveLength(2));

      expect(mockNotificationsSvc.getLatest).toHaveBeenCalledWith({ limit: 5, offset: 0 });
    });

    it('does not reload when the panel closes', () => {
      mockNotificationsSvc.getLatest.mockClear();
      toggle('closed');
      expect(mockNotificationsSvc.getLatest).not.toHaveBeenCalled();
    });

    it('closes for a chosen notification, but stays open for "Mark all read"', async () => {
      component.notifications.set([{ id: '1', title: 'New task', read: false, link: null }]);
      component.unreadCount.set(1);
      await fixture.whenStable();
      const hidePopover = vi.fn();
      Object.assign(panel(), { hidePopover });
      const press = (text: string): void =>
        Array.from(panel().querySelectorAll('button'))
          .find((b) => b.textContent?.includes(text))
          ?.click();

      press('Mark all read');
      expect(mockNotificationsSvc.markAllRead).toHaveBeenCalledTimes(1);
      expect(hidePopover).not.toHaveBeenCalled();
      press('New task');
      expect(hidePopover).toHaveBeenCalledTimes(1);
    });
  });

  it('should label the workspace with the tenant organization mode', () => {
    expect(component['orgModeLabel']()).toBe('Church');
  });

  it('should fall back to the default mode label when the session carries none', () => {
    user.set({ name: 'Test User', role: 'admin' });
    expect(component['orgModeLabel']()).toBe('Constituency office');
  });

  it('should offer the mode switch to admins and only state it for plain members', () => {
    expect(component['canChangeOrgMode']()).toBe(true);

    user.set({ name: 'Test User', role: 'user' });
    expect(component['canChangeOrgMode']()).toBe(false);
  });
});
