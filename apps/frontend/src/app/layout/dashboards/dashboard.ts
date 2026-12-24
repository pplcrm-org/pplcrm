import { Component, OnInit, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
  RouterModule,
} from '@angular/router';
import { isPrivilegedRole } from '@common';
import { Alerts } from '@uxcommon/components/alerts/alerts';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { Icon } from '@icons/icon';
import { CAN_WRITE } from '@uxcommon/write-access';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AuthService } from '../../auth/auth-service';

import { Navbar } from '../navbar/navbar';
import { Sidebar } from '../sidebar/sidebar';
import { SidebarService } from 'apps/frontend/src/app/layout/sidebar/sidebar-service';
import { CommandPalette } from '../command-palette/command-palette';
import { KeyboardShortcutsHelp } from '../keyboard-shortcuts/keyboard-shortcuts-help';
import { ReportBugDialog } from '../report-bug/report-bug-dialog';
import { SetupReturnBar } from '../setup-return-bar';
import { ModuleOffBar } from '../module-off-bar';
import { Tour } from '../tour/tour';
import { TourService } from '../tour/tour.service';
import { KeyboardShortcutsService } from '../../services/keyboard-shortcuts.service';
import { BreadcrumbDefaultsService } from '../../services/breadcrumb-defaults.service';
import { ConnectivityService } from '../../services/connectivity.service';

@Component({
  selector: 'pc-dashboard',
  imports: [
    Navbar,
    Sidebar,
    RouterModule,
    Alerts,
    Icon,
    KeyboardShortcutsHelp,
    CommandPalette,
    ReportBugDialog,
    SetupReturnBar,
    ModuleOffBar,
    Tour,
  ],
  templateUrl: './dashboard.html',
  host: {
    '(window:keydown)': 'onKeydown($event)',
  },
})
export class Dashboard implements OnInit {
  private readonly connectivity = inject(ConnectivityService);
  private readonly sidebarSvc = inject(SidebarService);
  private readonly auth = inject(AuthService);
  private readonly canWrite = inject(CAN_WRITE);
  private readonly shortcuts = inject(KeyboardShortcutsService);
  private readonly tour = inject(TourService);
  private readonly settings = inject(SettingsService);
  private readonly router = inject(Router);

  protected readonly userSignal = this.auth.getUserSignal();
  /** Drives the offline banner — see the template. */
  protected readonly online = this.connectivity.online;
  protected readonly isViewer = computed(() => !!this.userSignal() && !this.canWrite());
  /** Setting up the workspace is for admins and owners; the page turns everyone else away. */
  protected readonly canSetUp = computed(() => isPrivilegedRole(this.userSignal()?.role));
  protected readonly isDemo = computed(() => !!this.userSignal()?.tenant_demo_mode_at);

  // Narrates slow route transitions (lazy-chunk download on a cold connection):
  // gated so sub-300ms navigations show nothing at all.
  private readonly _navGate = createLoadingGate();
  private _endNav: (() => void) | undefined;
  protected readonly navPending = this._navGate.visible;

  constructor() {
    // Route-driven default breadcrumbs for every page the shell hosts.
    inject(BreadcrumbDefaultsService).start();

    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this._endNav?.();
        this._endNav = this._navGate.begin();
      } else if (
        event instanceof NavigationEnd ||
        event instanceof NavigationCancel ||
        event instanceof NavigationError
      ) {
        this._endNav?.();
        this._endNav = undefined;
      }
      // The tour starts only on the dashboard, which may not be the page the shell opened on.
      if (event instanceof NavigationEnd) void this.tour.maybeAutoStart();
    });
  }

  /** Offer the tour to a demo workspace, here and after each page change (see the constructor). The
   * service owns the "only on the dashboard" and "never twice" rules; these are the trigger points. */
  public ngOnInit(): void {
    // Every page formats money and dates with the workspace settings, so load them once here.
    void this.settings.loadOptional();
    void this.tour.maybeAutoStart();
  }

  protected isMobileOpen() {
    return this.sidebarSvc.isMobileOpen();
  }

  /** The browser would resolve the link's `#` address against `<base href="/">` and leave the page. */
  protected skipToContent(event: Event, content: HTMLElement): void {
    event.preventDefault();
    content.focus();
  }

  protected onKeydown(event: KeyboardEvent): void {
    this.shortcuts.handleKeydown(event);
  }
}
