import {
  Component,
  ElementRef,
  OnDestroy,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
  computed,
} from '@angular/core';
import { Icon } from '@icons/icon';
import { Breadcrumbs } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { BreadcrumbsService } from '@uxcommon/components/breadcrumbs/breadcrumbs.service';
import { Swap } from '@uxcommon/components/swap/swap';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';

import { ORG_MODE_LABELS, isPrivilegedRole, isUrgentNotification } from '@common';

import { injectHelpDoor } from '../../shared/help-doors';
import { modCombo, modShiftCombo } from '../../shared/platform-keys';
import { CommandPaletteService } from '../../services/command-palette.service';
import { OrgModeService } from '../../services/org-mode.service';
import { FavouriteToggle } from '../favourite-toggle/favourite-toggle';
import { TourService } from '../tour/tour.service';
import { PersonalSettingsDialog } from '../../experiences/settings/personal-settings-dialog/personal-settings-dialog';
import { SearchService } from '../../services/api/search-service';
import { FullScreenService } from '../../services/fullscreen.service';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { SidebarService } from 'apps/frontend/src/app/layout/sidebar/sidebar-service';
import { ThemeService } from 'apps/frontend/src/app/layout/theme/theme-service';
import { UserService } from '@frontend/services/user.service';
import { EmailActionsStore } from '../../experiences/emails/services/store/email-actions.store';
import { NotificationsService } from '../../services/api/notifications-service';
import { UrgentNotificationsService } from '../../services/urgent-notifications.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { createRequestGuard } from '@uxcommon/request-guard';
import { HelpLink } from '@uxcommon/directives/help-link.directive';
import { getUserErrorMessage } from '../../services/api/user-message';
import { PersonalSettingsDialogService } from '../../services/personal-settings-dialog.service';
import { BugReportDialogService } from '../../services/bug-report-dialog.service';
import { DateFormatService } from '../../shared/services/date-format.service';

const NOTIFICATION_POLL_MS = 60_000;

type NotificationItem = {
  id: string;
  title: string;
  message: string;
  type: string;
  read: boolean;
  link: string | null;
  created_at: string | Date;
};

@Component({
  selector: 'pc-navbar',
  imports: [
    Icon,
    Swap,
    Menu,
    MenuTrigger,
    HelpLink,
    RouterLink,
    FavouriteToggle,
    Breadcrumbs,
    PersonalSettingsDialog,
    UserAvatarComponent,
  ],
  templateUrl: './navbar.html',
  host: {
    '(window:keydown)': 'handleKeyDown($event)',
    '(document:visibilitychange)': 'onVisibilityChange()',
  },
})
export class Navbar implements OnDestroy {
  private readonly dates = inject(DateFormatService);
  protected readonly emailActions = inject(EmailActionsStore);
  protected readonly breadcrumbs = inject(BreadcrumbsService);
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly tourSvc = inject(TourService);

  /**
   * The guide for whatever section the user is standing in, offered above the Help
   * Center itself. Empty when the section has no article, so the menu never opens a
   * door onto nothing (§2).
   */
  protected readonly pageHelpArticle = injectHelpDoor();

  /**
   * Key caps for the search shortcuts, worded for the platform the browser reports.
   * The tooltip is bound rather than a translatable static attribute because the caps
   * are only known at runtime.
   */
  protected readonly searchCombo = modCombo('K');
  protected readonly paletteCombo = modShiftCombo('K');
  protected readonly searchTooltip = `Search ${this.searchCombo} · Command palette ${this.paletteCombo}`;

  /** Re-entry point for the tour. Offered only while the demo data it walks through is still
   * present — every stop lands on a seeded record, so the tour is meaningless once they are gone. */
  protected readonly showTourEntry = computed(() => !!this.auth.getUserSignal()()?.tenant_demo_mode_at);

  private readonly userService = inject(UserService);
  private readonly fullscreen = inject(FullScreenService);
  private readonly palette = inject(CommandPaletteService);
  private readonly searchSvc = inject(SearchService);
  private readonly sideBarSvc = inject(SidebarService);
  private readonly notificationsSvc = inject(NotificationsService);
  private readonly urgent = inject(UrgentNotificationsService);
  protected readonly isUrgent = isUrgentNotification;
  private readonly bugReportDialog = inject(BugReportDialogService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly currentUser = this.auth.getUserSignal();
  protected readonly currentUserAvatar = computed(() => {
    const user = this.currentUser();
    return user ? this.userService.resolveAvatarUrl(user.avatar_url) : null;
  });

  private readonly orgModeSvc = inject(OrgModeService);

  /**
   * What kind of organization this workspace is set up as, shown as the header of the
   * avatar menu.
   *
   * The mode retitles nav entries and decides which optional modules start in the sidebar,
   * yet it was only visible on the settings page that sets it — so the answer to "why does
   * my sidebar say Door knocking" lived nowhere the user would look (design §1/§2).
   */
  protected readonly orgModeLabel = computed(() => ORG_MODE_LABELS[this.orgModeSvc.mode()]);

  /**
   * Whether to make that header a link to the switch. `/workspace` is behind `roleGuard`,
   * which admits only admins and owners — everyone else sees the label as plain text rather
   * than a link that would bounce them to the dashboard (no dead affordances, §2).
   */
  protected readonly canChangeOrgMode = computed(() => isPrivilegedRole(this.currentUser()?.role));

  /** Gives the initials in the avatar circle when the user has no picture. */
  protected readonly userName = computed(() => {
    const user = this.currentUser();
    return [user?.first_name, user?.last_name].filter(Boolean).join(' ').trim() || user?.email || '';
  });

  private pollInterval?: ReturnType<typeof setInterval>;

  public readonly notifications = signal<NotificationItem[]>([]);
  public readonly unreadCount = signal<number>(0);
  /** The bell's name says what its dot shows. */
  protected readonly bellLabel = computed(() =>
    this.unreadCount() > 0 ? `Notifications, ${this.unreadCount()} unread` : 'Notifications',
  );
  public readonly isLoadingMore = signal<boolean>(false);
  public readonly hasMore = signal<boolean>(true);
  /** Loading the first page again starts the list over, so rows of a "load more" under way are dropped. */
  private readonly listGuard = createRequestGuard();

  protected isMobileOpen() {
    return this.sideBarSvc.isMobileOpen();
  }
  protected readonly searchBarVisible = signal(false);

  /** Personal Settings popup (§5a) — opened from the avatar menu and the command palette. */
  private readonly personalSettings = inject(PersonalSettingsDialogService);
  protected readonly settingsOpen = this.personalSettings.isOpen;

  protected openSettings(): void {
    this.settingsOpen.set(true);
  }

  /**
   * `?settings=…` opens the personal dialog. Notification emails and old bookmarks point at
   * /settings/:section, which PersonalSettingsRedirect rewrites to this param — that link has
   * to keep working now that personal settings are a dialog rather than a page.
   */
  private readonly settingsParam = toSignal(this.route.queryParamMap);
  protected readonly openFromQueryParam = effect(() => {
    if (this.settingsParam()?.has('settings')) {
      this.settingsOpen.set(true);
      // Drop the param so a refresh (or a back-navigation) does not reopen the dialog.
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { settings: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    }
  });

  protected startTour(): void {
    void this.tourSvc.start(true);
  }

  protected openBugReport(): void {
    this.bugReportDialog.open();
  }

  /** The text in the search box. It follows the search service, because the list can clear the search too. */
  protected readonly searchStr = linkedSignal(() => this.searchSvc.typedText());
  private readonly themeSvc = inject(ThemeService);
  /** The theme a click switches to, for the button in the top bar and the account menu on a phone. */
  protected readonly themeSwitch = computed(() =>
    this.themeSvc.getTheme() === 'light'
      ? ({ icon: 'moon', label: 'Dark theme' } as const)
      : ({ icon: 'sun', label: 'Light theme' } as const),
  );

  public readonly searchInputRef = viewChild<ElementRef<HTMLInputElement>>('searchInput');

  constructor() {
    // Move focus to the search bar whenever it becomes visible
    effect(() => {
      if (this.searchBarVisible())
        queueMicrotask(() => {
          this.searchInputRef()?.nativeElement?.focus();
        });
    });

    void this.initNotifications();
    if (!document.hidden) this.startPolling();
  }

  public ngOnDestroy() {
    this.stopPolling();
  }

  /** Poll only while the tab is visible, and catch up at once when it becomes visible again. */
  protected onVisibilityChange(): void {
    this.stopPolling();
    if (document.hidden) return;
    void this.refreshCount();
    this.startPolling();
  }

  private startPolling(): void {
    this.pollInterval = setInterval(() => void this.refreshCount(), NOTIFICATION_POLL_MS);
  }

  private stopPolling(): void {
    clearInterval(this.pollInterval);
  }

  private async initNotifications() {
    try {
      const count = await this.notificationsSvc.getUnreadCount();
      this.unreadCount.set(count || 0);
      void this.announceUrgent();
      await this.fetchInitial();
    } catch (err) {
      // Deliberately silent: this runs on every app boot, and a toast on a cold start with a
      // flaky connection would greet the user with an error they did not ask for. The bell
      // simply shows no badge; any user-initiated action below reports its own failure.
      console.error('Failed to initialize notifications', err);
    }
  }

  protected async fetchInitial(notifyOnError = false) {
    const isCurrent = this.listGuard.begin();
    this.isLoadingMore.set(true);
    try {
      const list = await this.notificationsSvc.getLatest({ limit: 5, offset: 0 });
      if (!isCurrent()) return;
      this.notifications.set(list || []);
      this.hasMore.set((list || []).length === 5);
    } catch (err) {
      console.error('Failed to fetch initial notifications', err);
      // Only when the user opened the panel — the same call also runs from init and from the
      // background poll, which must stay quiet (see initNotifications/refreshCount).
      if (notifyOnError && isCurrent()) {
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load your notifications. Try again.'));
      }
    } finally {
      if (isCurrent()) this.isLoadingMore.set(false);
    }
  }

  protected async refreshCount() {
    try {
      const count = await this.notificationsSvc.getUnreadCount();
      const oldCount = this.unreadCount();
      this.unreadCount.set(count || 0);
      void this.announceUrgent();
      if (count !== oldCount) {
        // A new notification arrived, or some were read in another tab: reload the first page so
        // the list matches the badge.
        await this.fetchInitial();
      }
    } catch (err) {
      // Deliberately silent: this is a background poll on an interval. Toasting here would
      // produce one error per tick for as long as the connection is down.
      console.error('Failed to poll notification count', err);
    }
  }

  private announceUrgent(): Promise<void> {
    return this.urgent.check(this.unreadCount(), () => this.refreshCount());
  }

  /**
   * Reload the first page each time the panel is opened. The 60-second poll only reloads when the
   * unread count changes, so a new notification that arrives in the same minute one is read
   * elsewhere leaves the count unchanged, and the list would miss it until a page reload.
   */
  protected onNotificationsToggle(event: ToggleEvent): void {
    if (event.newState !== 'open') return;
    // The user opened the panel, so a failure here IS worth reporting — unlike the boot and
    // poll callers, which pass no flag and stay silent.
    void this.fetchInitial(true);
  }

  protected onScroll(event: Event) {
    const target = event.target as HTMLElement;
    const threshold = 20; // px from bottom
    const isNearBottom = target.scrollHeight - target.scrollTop - target.clientHeight < threshold;
    if (isNearBottom) {
      void this.loadMore();
    }
  }

  protected async loadMore() {
    if (this.isLoadingMore() || !this.hasMore()) return;
    const isCurrent = this.listGuard.begin();
    this.isLoadingMore.set(true);
    try {
      const nextBatch = await this.notificationsSvc.getLatest({
        limit: 5,
        offset: this.notifications().length,
      });
      if (!isCurrent()) return;
      if (!nextBatch || nextBatch.length < 5) {
        this.hasMore.set(false);
      }
      if (nextBatch && nextBatch.length > 0) {
        const existingIds = new Set(this.notifications().map((n) => n.id));
        const uniqueNext = nextBatch.filter((n: NotificationItem) => !existingIds.has(n.id));
        if (uniqueNext.length > 0) {
          this.notifications.set([...this.notifications(), ...uniqueNext]);
        }
      }
    } catch (err) {
      console.error('Failed to load more notifications', err);
      if (isCurrent())
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t load more notifications. Try again.'));
    } finally {
      if (isCurrent()) this.isLoadingMore.set(false);
    }
  }

  protected async clickNotification(notif: NotificationItem) {
    if (!notif.read) {
      try {
        await this.notificationsSvc.markRead(notif.id);
        this.notifications.update((list) => list.map((n) => (n.id === notif.id ? { ...n, read: true } : n)));
        this.unreadCount.update((c) => Math.max(0, c - 1));
      } catch (err) {
        // The row stays visibly unread, which would otherwise look like the click did nothing.
        console.error('Failed to mark notification read', err);
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t mark that notification as read. Try again.'));
      }
    }
    if (notif.link) {
      void this.router.navigateByUrl(notif.link);
    }
  }

  protected async markAllAsRead(event: Event) {
    event.stopPropagation();
    try {
      await this.notificationsSvc.markAllRead();
      this.notifications.update((list) => list.map((n) => ({ ...n, read: true })));
      this.unreadCount.set(0);
    } catch (err) {
      // Without this the dots just stay put and "Mark all read" looks like a dead button.
      console.error('Failed to mark all read', err);
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t mark your notifications as read. Try again.'));
    }
  }

  protected formatTime(dateStr: string | Date | null | undefined): string {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;
    return this.dates.format(date, 'short');
  }

  public clearSearch(): void {
    this.searchStr.set('');
    this.searchSvc.clearSearch();
  }

  public handleKeyDown(event: KeyboardEvent): void {
    const isCtrlOrCmd = event.ctrlKey || event.metaKey;
    const isK = event?.key?.toLowerCase() === 'k';

    // ⌘K opens inline search; ⌘⇧K is reserved for the command palette (handled there).
    if (isCtrlOrCmd && isK && !event.shiftKey) {
      event.preventDefault();

      this.showSearchBar();
    } else if (event.key === 'Escape' && this.searchBarVisible()) {
      this.clearSearch();
      this.hideSearchBar();
    }
  }

  protected hideSearchBar(): void {
    this.searchBarVisible.set(false);
  }

  protected isFullScreenMode(): boolean {
    return this.fullscreen.isFullScreenMode();
  }

  protected onBlurSearchBar() {
    if (!this.searchStr().length) {
      this.hideSearchBar();
    }
  }

  protected onSearchEnter(): void {
    this.searchSvc.doSearchImmediate(this.searchStr());
  }

  protected onSearchInput(event: Event) {
    const input = event.target as HTMLInputElement;
    this.searchStr.set(input.value);
    this.search();
  }

  protected search(): void {
    this.searchSvc.doSearch(this.searchStr());
  }

  /**
   * The inline box only filters the DataGrid on the current page. On a page with
   * no grid it used to open a dead input, so both paths into it (⌘K and the
   * magnifying-glass button) fall through to the command palette there instead.
   */
  protected showSearchBar(): void {
    if (!this.searchSvc.hasGridConsumer()) {
      this.palette.open();
      return;
    }
    this.searchBarVisible.set(true);
  }

  protected signOut(): void {
    void this.auth.signOut();
  }

  protected toggleFullScreen(): void {
    void this.fullscreen.toggleFullScreen();
  }

  protected openMobile(): void {
    this.sideBarSvc.openMobile();
  }

  protected toggleSearch(): void {
    this.searchBarVisible.set(!this.searchBarVisible());
  }

  protected toggleTheme(): void {
    this.themeSvc.toggleTheme();
  }
}
