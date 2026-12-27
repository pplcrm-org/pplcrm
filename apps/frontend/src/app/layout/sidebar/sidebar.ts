import {
  Component,
  DestroyRef,
  ElementRef,
  Signal,
  WritableSignal,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NgTemplateOutlet } from '@angular/common';
import { NavigationCancel, NavigationEnd, NavigationError, NavigationStart, Router, RouterLink } from '@angular/router';
import { filter, map } from 'rxjs';
import { effectivePlanKey, isPrivilegedRole, planAllowsFeature } from '@common';
import { Icon } from '@icons/icon';
import { Swap } from '@uxcommon/components/swap/swap';
import { createModalDialog } from '@uxcommon/components/modal-shell/modal-dialog';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { createRequestGuard } from '@uxcommon/request-guard';

import { SidebarService } from 'apps/frontend/src/app/layout/sidebar/sidebar-service';
import { AuthService } from 'apps/frontend/src/app/auth/auth-service';
import { DuplicatesService } from '@experiences/duplicates/services/duplicates-service';
import { ISidebarItem, isSidebarRouteActive, sidebarLabel } from './sidebar-items';
import { CampaignContextService } from 'apps/frontend/src/app/services/campaign-context.service';
import { OrgModeService } from 'apps/frontend/src/app/services/org-mode.service';
import { AnimateIfDirective } from '@uxcommon/directives/animate-if.directive';
import { TourAnchor } from '../tour/tour-anchor.directive';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { DeliveriesRequestsService } from '@experiences/deliveries/services/deliveries-requests-service';
import { VolunteerAccessService } from '@experiences/volunteer-access/services/volunteer-access-service';
import { EmailsService } from '@experiences/emails/services/emails-service';
import { EmailFoldersStore } from '@experiences/emails/services/store/email-folders.store';

/** Below Tailwind's `sm`: the sidebar is a menu that slides in over the page. */
const PHONE_QUERY = '(width < 40rem)';
/** From Tailwind's `lg` up there is room for the names of the entries. */
const LARGE_SCREEN_QUERY = '(min-width: 1024px)';
/** How far a finger moves to the left before it counts as a swipe that closes the menu. */
const SWIPE_CLOSE_PX = 60;

@Component({
  selector: 'pc-sidebar',
  imports: [NgTemplateOutlet, Icon, RouterLink, Swap, AnimateIfDirective, PcNumberPipe, TourAnchor],
  templateUrl: './sidebar.html',
})
export class Sidebar {
  /** Stable anchor id per nav item, so the product tour can spotlight one by route without the
   * sidebar knowing anything about the tour's contents. `/people` → `nav-people`. */
  protected tourAnchorFor(nav: { route?: string | null }): string {
    const first = (nav.route ?? '').replace(/^\//, '').split('/')[0] ?? '';
    return `nav-${first}`;
  }

  private readonly sidebarSvc = inject(SidebarService);
  private readonly auth = inject(AuthService);
  private readonly alertSvc = inject(AlertService);
  private readonly orgMode = inject(OrgModeService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly tasksSvc = inject(TasksService);
  private readonly duplicatesSvc = inject(DuplicatesService);
  private readonly deliveriesSvc = inject(DeliveriesRequestsService);
  private readonly volunteerAccessSvc = inject(VolunteerAccessService);
  private readonly emailsSvc = inject(EmailsService);
  private readonly emailFoldersStore = inject(EmailFoldersStore);

  /** Live SLA-breach count for the Tasks sidebar badge (spec §4). Loads once per session;
   *  a failed fetch just leaves the badge unset rather than showing a stale/fake number. */
  protected readonly taskSlaBreaches = signal<number | null>(null);

  /** Live merge-queue size for the Duplicates sidebar badge (spec §9.3). Same one-shot-per-
   *  session loading shape as `taskSlaBreaches` above. */
  protected readonly duplicatesQueueCount = signal<number | null>(null);

  /** Live approved-and-ready delivery request count for the Deliveries sidebar badge (spec §14),
   *  in the selected campaign. Loaded once, and again when another campaign is selected. */
  protected readonly deliveriesReadyCount = signal<number | null>(null);

  /** Drops a delivery count that was requested for the campaign selected before. */
  private readonly deliveriesCountGuard = createRequestGuard();

  /** Volunteers awaiting companion-access approval, for the Approvals badge. Unlike the
   *  badges above this one is owned by the service, so approving on the Approvals page
   *  drops the badge in the same beat instead of leaving a stale count until the next reload. */
  protected readonly volunteerAccessPending = this.volunteerAccessSvc.pendingApprovals;

  /**
   * Whether the signed-in workspace's plan includes the shared inbox (Grassroots+; demo
   * workspaces gate as the top tier via `effectivePlanKey`). False until the signed-in user is
   * known, because an absent plan resolves to Free — the same fail-closed answer the server
   * gives. The one answer behind both the Inbox entry's plan lock (`applyPlanGates`) and
   * whether the Inbox badge count is requested at all.
   */
  private readonly inboxAllowed = computed(() => {
    const user = this.auth.getUser();
    return planAllowsFeature(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at), 'inbox');
  });

  /** Fetched fallback for the Inbox badge — covers sessions where the Inbox page (and thus its
   *  folders store) never loads. Fetched each time the plan starts to include the inbox, and again
   *  when another campaign is selected. */
  private readonly inboxAssignedOpenFetched = signal<number | null>(null);

  /** Drops an Inbox count response that was requested before the plan stopped including the
   *  inbox, or that a newer request has replaced. */
  private readonly inboxCountGuard = createRequestGuard();

  /** Open Inbox conversations assigned to the current user, for the Inbox badge. Prefers the
   *  live "Mine" count from the email folders store — refreshed on every assign/close/delete —
   *  so reassignments in the Inbox move the badge immediately; falls back to the fetched count
   *  until the store has counts. Always empty on a plan without the inbox: a number on an entry
   *  the workspace cannot open would be a count left over from before a downgrade. */
  protected readonly inboxAssignedOpen = computed(() =>
    this.inboxAllowed() ? (this.emailFoldersStore.assignedOpenCount() ?? this.inboxAssignedOpenFetched()) : null,
  );

  private readonly _isLargeScreen = this.trackMedia(LARGE_SCREEN_QUERY);
  protected readonly isPhone = this.trackMedia(PHONE_QUERY);

  private readonly menuRef = viewChild<ElementRef<HTMLDialogElement>>('menu');
  /** The menu of a phone. Escape, the back gesture and a tap beside the menu close it. */
  protected readonly modal = createModalDialog({
    element: () => this.menuRef()?.nativeElement,
    canDismiss: () => true,
    hasUnsavedWork: () => false,
    close: () => this.closeMobile(),
  });
  private swipeStart: { x: number; y: number } | null = null;

  // True when the sidebar is visually in icon-only mode (either user preference or responsive CSS)
  protected readonly isEffectivelyNarrow = computed(
    () => !this.isPhone() && (!this._isLargeScreen() || this.isDrawerHalf()),
  );

  /** Name of the button at the bottom that switches between the full sidebar and the icon rail. */
  protected readonly widthToggleLabel = computed(() =>
    this.isEffectivelyNarrow() ? 'Expand sidebar' : 'Collapse sidebar',
  );

  /** Target URL of an in-flight navigation, null once it settles (End/Cancel/Error). Lets the
   *  clicked item light up immediately instead of waiting for resolvers/lazy chunks. */
  private readonly pendingRoute = toSignal(
    this.router.events.pipe(
      filter(
        (e) =>
          e instanceof NavigationStart ||
          e instanceof NavigationEnd ||
          e instanceof NavigationCancel ||
          e instanceof NavigationError,
      ),
      map((e) => (e instanceof NavigationStart ? e.url : null)),
    ),
    { initialValue: null },
  );

  /** URL of the last settled navigation. */
  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  private readonly visibilitySignals = new Map<string, WritableSignal<boolean>>();

  protected readonly items = computed(() => {
    const role = this.auth.getUser()?.role;
    const allItems = this.sidebarSvc.getItems()();
    const withBadges = this.applyBadges(allItems);
    const scoped = this.applyPlanGates(this.applyModuleVisibility(withBadges));
    // Admin-marked entries are for admins and owners only. Testing for the Editor role by name
    // left them showing for Viewers, who are then turned away by roleGuard on arrival.
    if (!isPrivilegedRole(role)) {
      return scoped
        .filter((item) => !item.adminOnly)
        .map((item) => {
          if (item.children) {
            return {
              ...item,
              children: item.children.filter((child) => !child.adminOnly),
            };
          }
          return item;
        });
    }
    return scoped;
  });

  /**
   * Apply the tenant's module visibility to the entries.
   *
   * An off module — whether off by the MODE's default or by an EXPLICIT user
   * override — stays in the sidebar, dimmed: clicking it explains and points at
   * Workspace → Modules instead of navigating, so the module stays discoverable
   * and the two off states look the same everywhere. The `g` chord keeps working
   * and the route stays resolvable — off is a default, not a permission. Pinned
   * clones keep their `moduleId` (see `cloneForFavourite`), so PINS entries get
   * the same treatment for free.
   */
  private applyModuleVisibility(items: ISidebarItem[]): ISidebarItem[] {
    const visibilities = this.orgMode.moduleVisibilities();
    const scope = (item: ISidebarItem): ISidebarItem => {
      const state = item.moduleId ? visibilities.get(item.moduleId) : undefined;
      if (state === 'offByMode' || state === 'offByUser') return { ...item, dimmed: true };
      return item;
    };
    return items.map((item) => (item.children ? { ...scope(item), children: item.children.map(scope) } : scope(item)));
  }

  /**
   * Plan-gate the shared inbox (Grassroots+; demo workspaces gate as the top tier via
   * `effectivePlanKey` — their seeded inbox is part of the test drive). Same dimmed rendering
   * as an off module so there is one visual idiom for "present but not available", but the
   * explanation points at Billing.
   */
  private applyPlanGates(items: ISidebarItem[]): ISidebarItem[] {
    if (this.inboxAllowed()) return items;
    const scope = (item: ISidebarItem): ISidebarItem =>
      item.route === '/inbox' ? { ...item, dimmed: true, planLocked: true } : item;
    return items.map((item) => (item.children ? { ...scope(item), children: item.children.map(scope) } : scope(item)));
  }

  /** Workspace pages admit admins and owners only (`roleGuard`), so only they are sent there. */
  private canOpenWorkspace(): boolean {
    return isPrivilegedRole(this.auth.getUser()?.role);
  }

  /** Click on a nav entry. Dimmed = the module is off (or above the plan): explain, don't navigate. */
  protected onNavClick(nav: ISidebarItem, event: Event): void {
    if (nav.planLocked) {
      event.preventDefault();
      this.alertSvc.showInfo(
        this.canOpenWorkspace()
          ? `${this.label(nav)} requires the Grassroots plan or higher. Upgrade in Workspace → Billing.`
          : `${this.label(nav)} requires the Grassroots plan or higher. Ask a workspace admin to upgrade.`,
      );
      return;
    }
    if (nav.dimmed) {
      event.preventDefault();
      this.alertSvc.showInfo(
        this.canOpenWorkspace()
          ? `Turn on ${this.label(nav)} in Workspace → Modules.`
          : `Ask a workspace admin to turn on ${this.label(nav)}.`,
      );
      return;
    }
    this.closeMobile();
  }

  /** Tooltip text: the off reason for a dimmed entry (at every width — on the narrow icon
   *  rail it doubles as the only place the name appears), the label on the narrow rail. */
  protected tooltipFor(nav: ISidebarItem): string | null {
    if (nav.planLocked) return `${this.label(nav)} requires the Grassroots plan or higher`;
    if (nav.dimmed) return `${this.label(nav)} is turned off for this workspace`;
    return this.isEffectivelyNarrow() ? this.label(nav) : null;
  }

  /** Display name under the tenant's organization mode. */
  protected label(item: ISidebarItem): string {
    return sidebarLabel(item, this.orgMode.terms());
  }

  constructor() {
    effect(() => {
      const open = this.isMobileOpen();
      const menu = this.menuRef()?.nativeElement;
      if (menu && open) this.modal.show();
      else if (menu?.open) menu.close();
    });

    // Turning the phone can make room for the sidebar. The menu must not come back open after that.
    effect(() => {
      if (!this.isPhone()) this.closeMobile();
    });

    // A back swipe that the browser handles itself changes the page behind the menu.
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart && event.navigationTrigger === 'popstate') this.closeMobile();
    });

    effect(() => {
      const flatItems = this.flattenItems(this.items());
      for (const item of flatItems) {
        const key = this.getItemKey(item);
        const visible = !item.hidden && !item.hiddenByFavourite;
        const existing = this.visibilitySignals.get(key);
        if (existing) {
          existing.set(visible);
        } else {
          this.visibilitySignals.set(key, signal(visible));
        }
      }
    });

    // The Inbox count is requested only on a plan that includes the shared inbox. The server
    // refuses every `emails.*` call below Grassroots, reads included, so asking on Free was one
    // refused request and one error message on every app load (REVIEW10 NET-7). This is an
    // effect and not a one-shot call so the request waits until the signed-in user is known and
    // runs when the plan starts to include the inbox (the user arriving, or an upgrade in this
    // session). `inboxAllowed` is a boolean computed, so a user update that does not change the
    // answer (avatar, profile) does not request the count again.
    effect(() => {
      const allowed = this.inboxAllowed();
      untracked(() => {
        if (allowed) {
          void this.loadInboxAssignedOpen();
        } else {
          // Supersede a request still in flight, and drop a count fetched before the lock.
          this.inboxCountGuard.begin();
          this.inboxAssignedOpenFetched.set(null);
        }
      });
    });

    // The sidebar stays on screen while the campaign changes, so the counts of one campaign are loaded
    // again. The first campaign to arrive is not a change: the counts already requested wait for it.
    let countedFor: string | null = null;
    effect(() => {
      const selected = this.campaignContext.activeCampaignId();
      const changed = countedFor !== null && selected !== countedFor;
      countedFor = selected;
      if (!changed) return;
      untracked(() => {
        void this.loadDeliveriesReadyCount();
        if (this.inboxAllowed()) void this.loadInboxAssignedOpen();
      });
    });

    void this.loadTaskSlaBreaches();
    void this.loadDuplicatesQueueCount();
    void this.loadDeliveriesReadyCount();
    void this.loadVolunteerAccessPending();
  }

  /** Inbox badge fallback = open conversations assigned to the current user. Superseded by the
   *  folders store's live count once the Inbox loads. Only called while the plan includes the
   *  inbox — see the effects in the constructor. */
  private async loadInboxAssignedOpen(): Promise<void> {
    const isCurrent = this.inboxCountGuard.begin();
    this.inboxAssignedOpenFetched.set(null);
    try {
      const count = await this.emailsSvc.countAssignedOpen();
      if (isCurrent()) this.inboxAssignedOpenFetched.set(count);
    } catch {
      // The badge goes empty: a failed fetch must not leave an earlier count on show, and the
      // service call opts out of the global error message (it is a badge, not a user action).
      if (isCurrent()) this.inboxAssignedOpenFetched.set(null);
    }
  }

  /** Approvals badge = volunteers awaiting approval. One fetch per session; the
   *  Approvals page keeps it current from there on. */
  private async loadVolunteerAccessPending(): Promise<void> {
    try {
      await this.volunteerAccessSvc.refreshPendingCount();
    } catch {
      // Badge just stays unset — never show a stale or fabricated count.
    }
  }

  /** Deliveries badge = live approved-and-ready request count of the selected campaign (spec §14). */
  private async loadDeliveriesReadyCount(): Promise<void> {
    const isCurrent = this.deliveriesCountGuard.begin();
    this.deliveriesReadyCount.set(null);
    try {
      const count = await this.deliveriesSvc.getReadyCount();
      if (isCurrent()) this.deliveriesReadyCount.set(count);
    } catch {
      // Badge just stays unset — never show a stale or fabricated count.
    }
  }

  private async loadTaskSlaBreaches(): Promise<void> {
    try {
      this.taskSlaBreaches.set(await this.tasksSvc.countSlaBreaches());
    } catch {
      // Badge just stays unset — never show a stale or fabricated count.
    }
  }

  /** Duplicates badge = merge-queue size (spec §9.3). One fetch per session — the queue only
   *  meaningfully changes after a nightly sweep or a merge, so it isn't polled. */
  private async loadDuplicatesQueueCount(): Promise<void> {
    try {
      this.duplicatesQueueCount.set(await this.duplicatesSvc.countQueue());
    } catch {
      // Badge just stays unset — never show a stale or fabricated count.
    }
  }

  /** Stamps the live `badgeCount` onto the badge-bearing entries (Inbox, Tasks, Duplicates,
   *  Deliveries, Approvals) — every other item is untouched. */
  private applyBadges(items: ISidebarItem[]): ISidebarItem[] {
    const breaches = this.taskSlaBreaches();
    const duplicatesQueue = this.duplicatesQueueCount();
    const deliveriesReady = this.deliveriesReadyCount();
    const volunteerPending = this.volunteerAccessPending();
    const inboxAssigned = this.inboxAssignedOpen();
    return items.map((item) => {
      const children = item.children ? this.applyBadges(item.children) : undefined;
      if (item.route === '/inbox') {
        return { ...item, ...(children ? { children } : {}), badgeCount: inboxAssigned };
      }
      if (item.route === '/tasks') {
        return { ...item, ...(children ? { children } : {}), badgeCount: breaches };
      }
      if (item.route === '/duplicates') {
        return { ...item, ...(children ? { children } : {}), badgeCount: duplicatesQueue };
      }
      // The delivery-request badge sits on Canvassing (the Requests tab lives there), and
      // only while the deliveries module is on — an off module must not put a number on
      // a page where the tab it counts doesn't render.
      if (item.route === '/canvassing') {
        return {
          ...item,
          ...(children ? { children } : {}),
          badgeCount: this.orgMode.isEnabled('deliveries') ? deliveriesReady : null,
        };
      }
      if (item.route === '/volunteer-access') {
        return { ...item, ...(children ? { children } : {}), badgeCount: volunteerPending };
      }
      return children ? { ...item, children } : item;
    });
  }

  protected closeMobile() {
    this.sidebarSvc.closeMobile();
  }

  protected onSwipeStart(event: PointerEvent): void {
    this.swipeStart = event.pointerType === 'touch' ? { x: event.clientX, y: event.clientY } : null;
  }

  protected onSwipeEnd(event: PointerEvent): void {
    const start = this.swipeStart;
    this.swipeStart = null;
    if (!start) return;
    const left = start.x - event.clientX;
    if (left >= SWIPE_CLOSE_PX && left > Math.abs(event.clientY - start.y)) this.closeMobile();
  }

  /** The browser took the movement over, to scroll the entries. */
  protected onSwipeCancel(): void {
    this.swipeStart = null;
  }

  /** Whether the window matches a media query, kept up to date. */
  private trackMedia(query: string): Signal<boolean> {
    const media = window.matchMedia(query);
    const matches = signal(media.matches);
    const update = (event: MediaQueryListEvent): void => matches.set(event.matches);
    media.addEventListener('change', update);
    this.destroyRef.onDestroy(() => media.removeEventListener('change', update));
    return matches.asReadonly();
  }

  private flattenItems(items: ISidebarItem[]): ISidebarItem[] {
    return items.flatMap((item) => (item.children ? [item, ...this.flattenItems(item.children)] : [item]));
  }

  private getItemKey(item: ISidebarItem): string {
    const prefix = item.parent?.type === 'bookmark' ? 'bookmark:' : '';
    return prefix + item.name + (item.route ?? '');
  }

  protected getVisibilitySignal(item: ISidebarItem): WritableSignal<boolean> {
    const key = this.getItemKey(item);
    return this.visibilitySignals.get(key) ?? signal(!item.hidden && !item.hiddenByFavourite);
  }

  /** The group that contains the current page, with the entry that is highlighted in it. */
  private readonly currentGroup = computed(
    () => {
      for (const group of this.items()) {
        const child = group.children?.find((item) => this.isShown(item) && this.isNavActive(item));
        if (child) return { name: group.name, route: child.route };
      }
      return null;
    },
    { equal: (a, b) => a?.name === b?.name && a?.route === b?.route },
  );

  /** True when the user closed the group of the current page while on it. Opening another entry of
   *  the sidebar starts again from open. */
  private readonly currentGroupClosed = linkedSignal({ source: this.currentGroup, computation: () => false });

  /** The group of the current page is open even when the user keeps it closed for other pages. */
  protected isCollapsed(name: string): boolean {
    if (this.currentGroup()?.name === name) return this.currentGroupClosed();
    return this.sidebarSvc.isCollapsed(name);
  }

  private isShown(item: ISidebarItem): boolean {
    return !item.hidden && !item.hiddenByFavourite;
  }

  /** Collapse is a text-density preference that only applies to the expanded desktop sidebar.
   *  The narrow icon rail always shows every section's icons — a collapsed section there has no
   *  visible header, so its items would be unreachable. The menu of a phone likewise
   *  always shows everything: it has no chevrons, so a collapsed section would be a dead end. */
  protected isVisuallyCollapsed(name: string): boolean {
    return !this.isPhone() && !this.isEffectivelyNarrow() && this.isCollapsed(name);
  }

  protected isDrawerHalf() {
    return this.sidebarSvc.isHalf();
  }

  protected isMobileOpen() {
    return this.sidebarSvc.isMobileOpen();
  }

  /** Single source of truth for the highlighted nav item — the in-flight target while navigating,
   *  the settled URL otherwise. Deliberately not routerLinkActive: its renderer-added classes and
   *  a `[class.x]` binding on the same class fight over ownership, and the binding's stale `false`
   *  wins when navigating deeper (e.g. /people -> /people/:id), un-highlighting the section. */
  protected isNavActive(nav: ISidebarItem): boolean {
    const url = this.pendingRoute() ?? this.currentUrl();
    if (!isSidebarRouteActive(url, nav)) return false;
    if (!nav.alsoActiveFor || isSidebarRouteActive(url, { ...nav, alsoActiveFor: undefined })) return true;
    // Lit only through a sibling route: that route's own entry goes first when it is on screen (pinned).
    return !this.flattenItems(this.items()).some(
      (item) => this.isShown(item) && isSidebarRouteActive(url, { ...item, alsoActiveFor: undefined }),
    );
  }

  protected toggleCollapse(name: string): void {
    const collapse = !this.isCollapsed(name);
    if (this.currentGroup()?.name === name) this.currentGroupClosed.set(collapse);
    // The current group can be open while its saved choice is closed, so save only a real change.
    if (this.sidebarSvc.isCollapsed(name) !== collapse) this.sidebarSvc.toggleCollapsed(name);
  }

  protected toggleDrawer() {
    return this.sidebarSvc.toggleDrawer();
  }
}
