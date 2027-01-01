import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { SidebarService } from 'apps/frontend/src/app/layout/sidebar/sidebar-service';
import { ThemeService } from 'apps/frontend/src/app/layout/theme/theme-service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailActionsStore } from '../../experiences/emails/services/store/email-actions.store';
import { NotificationsService } from '../../services/api/notifications-service';
import { SearchService } from '../../services/api/search-service';
import { CommandPaletteService } from '../../services/command-palette.service';
import { FullScreenService } from '../../services/fullscreen.service';
import { UrgentNotificationsService } from '../../services/urgent-notifications.service';
import { Navbar } from './navbar';

const POLL_MS = 60_000;

describe('Navbar unread-count poll', () => {
  let fixture: ComponentFixture<Navbar>;
  let getUnreadCount: ReturnType<typeof vi.fn>;
  let getLatest: ReturnType<typeof vi.fn>;
  let checkUrgent: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    // Faked before the component exists: the interval is started in its constructor.
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    getUnreadCount = vi.fn().mockResolvedValue(0);
    getLatest = vi.fn().mockResolvedValue([]);
    checkUrgent = vi.fn().mockResolvedValue(undefined);

    await TestBed.configureTestingModule({
      imports: [Navbar],
      providers: [
        provideRouter([]),
        {
          provide: AuthService,
          useValue: {
            signOut: vi.fn(),
            getUserSignal: vi.fn().mockReturnValue(signal({ name: 'T', role: 'admin', tenant_org_mode: 'church' })),
            resolveAvatarUrl: vi.fn((url: string) => url),
          },
        },
        { provide: FullScreenService, useValue: { isFullScreenMode: vi.fn().mockReturnValue(false) } },
        {
          provide: SearchService,
          useValue: {
            typedText: signal(''),
            clearSearch: vi.fn(),
            doSearchImmediate: vi.fn(),
            doSearch: vi.fn(),
            hasGridConsumer: vi.fn().mockReturnValue(true),
            registerGridConsumer: vi.fn(),
            unregisterGridConsumer: vi.fn(),
          },
        },
        { provide: CommandPaletteService, useValue: { open: vi.fn() } },
        {
          provide: SidebarService,
          useValue: {
            isMobileOpen: vi.fn().mockReturnValue(false),
            openMobile: vi.fn(),
            findItemForUrl: vi.fn().mockReturnValue(undefined),
            toggleFavourite: vi.fn().mockReturnValue(false),
          },
        },
        { provide: ThemeService, useValue: { theme: vi.fn().mockReturnValue('light'), getTheme: vi.fn() } },
        { provide: NotificationsService, useValue: { getLatest, getUnreadCount } },
        { provide: UrgentNotificationsService, useValue: { check: checkUrgent } },
        { provide: EmailActionsStore, useValue: { sendingCount: vi.fn().mockReturnValue(0) } },
        { provide: SettingsService, useValue: { snapshotSignal: signal({}), upsert: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(Navbar);
    fixture.detectChanges();
    // Let the boot-time count request finish, then forget it: the poll is what is under test.
    await vi.advanceTimersByTimeAsync(0);
    getUnreadCount.mockClear();
    getLatest.mockClear();
    checkUrgent.mockClear();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('requests the unread count once after 60 s and not before', async () => {
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(getUnreadCount).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(getUnreadCount).toHaveBeenCalledTimes(1);
  });

  it('requests the unread count three times after 180 s', async () => {
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);

    expect(getUnreadCount).toHaveBeenCalledTimes(3);
  });

  it('keeps polling after a failed request and shows no error', async () => {
    getUnreadCount.mockRejectedValueOnce(new Error('offline'));

    await vi.advanceTimersByTimeAsync(2 * POLL_MS);

    expect(getUnreadCount).toHaveBeenCalledTimes(2);
  });

  it('loads the latest notifications only when the polled count has grown', async () => {
    getUnreadCount.mockResolvedValueOnce(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(getLatest).toHaveBeenCalledTimes(1);

    getUnreadCount.mockResolvedValueOnce(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(getLatest).toHaveBeenCalledTimes(1);
  });

  it('looks for urgent notifications with every poll, also when the count stayed the same', async () => {
    getUnreadCount.mockResolvedValue(2);
    await vi.advanceTimersByTimeAsync(2 * POLL_MS);

    expect(checkUrgent).toHaveBeenCalledTimes(2);
    expect(checkUrgent).toHaveBeenLastCalledWith(2, expect.any(Function));
  });

  it('sends nothing while the tab is hidden, then one request at once when it is shown, then every 60 s', async () => {
    setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(getUnreadCount).not.toHaveBeenCalled();

    setHidden(false);
    expect(getUnreadCount).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(getUnreadCount).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getUnreadCount).toHaveBeenCalledTimes(2);
  });

  it('does not react to the tab being shown once the navbar is destroyed', async () => {
    fixture.destroy();

    setHidden(false);
    await vi.advanceTimersByTimeAsync(POLL_MS);

    expect(getUnreadCount).not.toHaveBeenCalled();
  });

  // UX-61: the dot on the bell was the only sign of unread notifications.
  it('says the number of unread notifications in the name of the bell', async () => {
    const bell = (): string | null =>
      fixture.nativeElement.querySelector('[aria-label^="Notifications"]').getAttribute('aria-label');
    fixture.detectChanges();
    expect(bell()).toBe('Notifications');

    getUnreadCount.mockResolvedValue(3);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    fixture.detectChanges();
    expect(bell()).toBe('Notifications, 3 unread');
  });

  it('stops polling when the navbar is destroyed', async () => {
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(getUnreadCount).toHaveBeenCalledTimes(1);

    fixture.destroy();
    getUnreadCount.mockClear();
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);

    expect(getUnreadCount).not.toHaveBeenCalled();
  });
});

/** Undone by vi.restoreAllMocks(). */
function setHidden(hidden: boolean): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  document.dispatchEvent(new Event('visibilitychange'));
}
