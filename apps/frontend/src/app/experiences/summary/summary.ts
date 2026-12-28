import type { RouterOutputs } from '../../services/api/trpc-types';
import { Component, DestroyRef, inject, signal, OnInit, computed, effect, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DashboardService, DashboardStats, DashboardUserLiveRow } from './services/dashboard.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Notice } from '@uxcommon/components/notice/notice';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { createRequestGuard } from '@uxcommon/request-guard';
import { SpinOnClickDirective } from '@uxcommon/directives/spin-on-click.directive';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';
import { SlaDetails, type SlaListState } from './sla-details';
import { GettingStartedCard } from './getting-started-card';
import { DemoModeCard } from './demo-mode-card';
import { YourTasksCard } from './your-tasks-card';
import { AuthService } from '../../auth/auth-service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { getUserErrorMessage } from '../../services/api/user-message';
import { OrgModeService } from '../../services/org-mode.service';
import { WorkspaceCurrencyService } from '../../shared/services/currency.service';
import { DateFormatService } from '../../shared/services/date-format.service';
import { DeliveriesRequestsService } from '../deliveries/services/deliveries-requests-service';
import { VolunteerAccessService } from '../volunteer-access/services/volunteer-access-service';
import {
  DASHBOARD_STATS_WINDOW_KEYS,
  DashboardStatsWindowKey,
  DashboardWindowStatsType,
  effectivePlanKey,
  isPrivilegedRole,
  planAllowsFeature,
  type GatedFeature,
} from '@common';
import { localDateKey } from '../tasks/services/task-due-date';

interface UpcomingEvent {
  id: string;
  name: string;
  start_time: string;
  capacity: number | null;
  location_address: string | null;
}

interface DraftNewsletter {
  id: string;
  name: string;
  total_recipients: number;
}

/** Row shape the representative-performance table renders: live open/breach counts joined to the selected window's closed/response numbers. */
interface UserStatsRow {
  user_id: string;
  first_name: string;
  last_name: string;
  openCount: number;
  closedCount: number;
  resolutionRate: number;
  avgFirstResponse: string;
  emailSlaBreaches: number;
  taskSlaBreaches: number;
}

/** Snapshot older than this reads in a warning tone: the nightly job likely failed. */
const SNAPSHOT_STALE_MS = 24 * 60 * 60 * 1000;
/** How often to poll `getStats` while a snapshot refresh is pending. */
const REFRESH_POLL_INTERVAL_MS = 4000;
/** Stop polling after this long even if the snapshot never lands, so a stuck job doesn't spin forever. */
const REFRESH_POLL_TIMEOUT_MS = 60_000;

const WINDOW_LABELS: Record<DashboardStatsWindowKey, string> = {
  d7: 'Last 7 days',
  d30: 'Last 30 days',
  d60: 'Last 60 days',
  d90: 'Last 90 days',
};

const WINDOW_TAB_OPTIONS: PcTabOption[] = [
  { id: 'd7', label: '7d' },
  { id: 'd30', label: '30d' },
  { id: 'd60', label: '60d' },
  { id: 'd90', label: '90d' },
];

/** The two lists of the SLA drill-down. */
type SlaTab = 'emails' | 'tasks';

function isDashboardStatsWindowKey(value: string): value is DashboardStatsWindowKey {
  return (DASHBOARD_STATS_WINDOW_KEYS as readonly string[]).includes(value);
}

@Component({
  imports: [
    CanWriteDirective,
    DemoModeCard,
    EmptyState,
    GettingStartedCard,
    Icon,
    LoadFailed,
    Notice,
    PcNumberPipe,
    RouterLink,
    SlaDetails,
    SpinOnClickDirective,
    StatCard,
    TabBar,
    YourTasksCard,
  ],
  selector: 'pc-summary',
  templateUrl: './summary.html',
})
export class Summary implements OnInit {
  protected readonly canWrite = inject(CAN_WRITE);
  private readonly dashboardSvc = inject(DashboardService);
  private readonly alertSvc = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly orgMode = inject(OrgModeService);
  private readonly money = inject(WorkspaceCurrencyService);
  private readonly dates = inject(DateFormatService);
  private readonly deliveriesSvc = inject(DeliveriesRequestsService);
  private readonly volunteerAccessSvc = inject(VolunteerAccessService);

  /**
   * Field-operations card. Knock counts ride `dashboard.getStats`; the two
   * readiness counts reuse the same endpoints the sidebar badges call. Each row
   * gates on ITS OWN feature key — gating the deliveries row on the canvassing
   * feature was only correct while both sat on the same tier (REVIEW7 A6) — and
   * the volunteers row additionally needs a privileged role, because its link
   * target (/volunteer-access) is role-guarded and a Viewer's click would bounce
   * silently (REVIEW7 D5).
   */
  protected readonly fieldStats = signal<DashboardStats['field'] | null>(null);
  protected readonly signsReady = signal<number | null>(null);
  /** These two counts have their own requests, so each can fail while the rest of the page loads. */
  protected readonly signsReadyFailed = signal(false);
  protected readonly volunteersFailed = signal(false);
  protected readonly volunteersWaiting = this.volunteerAccessSvc.pendingApprovals;
  private readonly planAllows = (feature: GatedFeature): boolean => {
    const user = this.auth.getUserSignal()();
    return planAllowsFeature(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at), feature);
  };
  protected readonly showCanvassingRows = computed(
    () => this.orgMode.moduleVisibilities().get('canvassing') === 'on' && this.planAllows('canvassing'),
  );
  protected readonly showDeliveriesRow = computed(
    () => this.orgMode.moduleVisibilities().get('deliveries') === 'on' && this.planAllows('deliveries'),
  );
  protected readonly showVolunteersRow = computed(
    () => isPrivilegedRole(this.auth.getUserSignal()()?.role) && this.planAllows('companions'),
  );
  protected readonly showFieldOps = computed(
    () => this.showCanvassingRows() || this.showDeliveriesRow() || this.showVolunteersRow(),
  );
  /** Rows filled by `getStats` are left out when it failed; the card needs at least one other row to show. */
  protected readonly showFieldCard = computed(
    () =>
      this.showFieldOps() && (this.statsState() !== 'failed' || this.showDeliveriesRow() || this.showVolunteersRow()),
  );
  /** The money tile gates like the sidebar's Donations entry: module on + plan allows. */
  protected readonly showDonationsTile = computed(
    () => this.orgMode.moduleVisibilities().get('donations') === 'on' && this.planAllows('donations'),
  );
  protected readonly donationsMonth = signal<DashboardStats['donations'] | null>(null);
  /** Doors reached at least once vs total doors on live turfs, as a whole percent. */
  protected readonly turfCoveragePct = computed(() => {
    const f = this.fieldStats();
    const total = f?.turfDoorsTotal ?? 0;
    if (!f || total <= 0) return null;
    return Math.round((100 * (f.turfDoorsKnocked ?? 0)) / total);
  });

  /** The same per-currency figures, in the same format, as the tile on the Donations page. */
  protected readonly doorsCovered = computed(() => {
    const field = this.fieldStats();
    return field ? `${formatNumber(field.turfDoorsKnocked)} of ${formatNumber(field.turfDoorsTotal)}` : '—';
  });
  protected readonly countOf = countOf;

  protected readonly donatedThisMonth = computed(() => {
    const donations = this.donationsMonth();
    return donations ? this.money.formatTotals(donations.thisMonthByCurrency) : '—';
  });

  private signsReadyRequested = false;
  private volunteersRequested = false;

  /**
   * Which drill-down lists have had their first page requested. Plain fields, not signals, so
   * reading them subscribes nothing. Set when a tab is opened; cleared only by the two events
   * that must cause a reload: fresh stats (`applyStats`) and a failed first-page request (so
   * that re-opening the tab tries again). An empty result leaves the flag set — "no rows" is a
   * final answer, not a reason to ask again (ADM-2).
   */
  private readonly firstPageRequested: Record<SlaTab, boolean> = { emails: false, tasks: false };
  private readonly emailsGuard = createRequestGuard(this.destroyRef);
  private readonly tasksGuard = createRequestGuard(this.destroyRef);

  constructor() {
    // The readiness counts load once the gate opens. On a cold load the user signal (which
    // carries the plan) can arrive after ngOnInit, so a plain init-time call skipped them for
    // the rest of the visit (REVIEW7 A7). Once-guarded — gate signal churn must not refetch.
    // Each count follows its own row's gate, so a count the person may not read is never requested.
    effect(() => {
      if (this.showDeliveriesRow() && !this.signsReadyRequested) {
        this.signsReadyRequested = true;
        void this.loadSignsReady();
      }
      if (this.showVolunteersRow() && !this.volunteersRequested) {
        this.volunteersRequested = true;
        void this.loadVolunteersWaiting();
      }
    });
    // Load a drill-down list's first page when its tab is opened. This effect must depend on
    // exactly two signals — is the drill-down open, and which tab is showing — so the load runs
    // untracked. It used to run tracked and to test the list for emptiness: the loaders read
    // their own loading flag and page number, so every finished request re-ran the effect, and
    // while the list stayed empty (zero rows, or a failed request) each re-run sent another
    // request, without end (ADM-2).
    effect(() => {
      const tab = this.defaultSlaTab();
      if (!this.showSlaDetails()) return;
      untracked(() => this.loadFirstPageOnce(tab));
    });

    // Poll while a snapshot refresh is pending (queued on load or by the Refresh control) and stop
    // as soon as it clears — either because the snapshot landed or the poll timed out.
    effect(() => {
      if (this.snapshotRefreshPending()) {
        this.startPolling();
      } else {
        this.stopPolling();
      }
    });
    this.destroyRef.onDestroy(() => this.stopPolling());
  }

  private readonly _loading = createLoadingGate();
  protected readonly isRefreshing = signal(false);

  /** When the numbers on screen were loaded; null until the first successful load. */
  private readonly statsLoadedAt = signal<string | null>(null);
  /** The most recent load failed. With older numbers on screen, they stay and are labelled with their time. */
  protected readonly statsFailed = signal(false);
  /** 'failed' means there is nothing to show: no number may be displayed, not even zero. */
  protected readonly statsState = computed<'loading' | 'failed' | 'ready'>(() => {
    if (this.statsLoadedAt()) return 'ready';
    return this.statsFailed() ? 'failed' : 'loading';
  });
  protected readonly statsLoadedLabel = computed(() => {
    const iso = this.statsLoadedAt();
    return iso ? this.formatAsOf(iso) : '';
  });

  // Greeting + date line (§1 "where am I": name the person and the day)
  private readonly currentUser = this.auth.getUserSignal();
  protected readonly todayLabel = computed(() => {
    const today = localDateKey();
    return `${this.dates.formatDay(today, 'weekday')}, ${this.dates.formatDay(today, 'short')}`;
  });
  protected readonly greeting = computed(() => {
    const hour = new Date().getHours();
    const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
    const name = this.currentUser()?.first_name?.trim();
    return name ? `Good ${part}, ${name}` : `Good ${part}`;
  });

  // LIVE KPIs (always fresh, every load)
  protected readonly unassignedOpenCount = signal(0);
  protected readonly totalOpenCount = signal(0);
  /** Open emails of every campaign the user may see, which is what the closed counts of a window cover. */
  private readonly statisticsOpenCount = signal(0);
  protected readonly activeContactsCount = signal(0);
  /** Raw per-user live rows (open counts + SLA breach counts); joined with the snapshot window below. */
  protected readonly userLive = signal<DashboardUserLiveRow[]>([]);

  // Next-action context (real data from the backend; null when nothing applies)
  protected readonly oldestUnassignedAgeHours = signal<number | null>(null);
  protected readonly firstResponseDueHours = signal<number | null>(null);
  protected readonly draftNewsletter = signal<DraftNewsletter | null>(null);
  protected readonly upcomingEvents = signal<UpcomingEvent[]>([]);

  // SLA Signals (LIVE)
  protected readonly unassignedEmailSlaBreaches = signal(0);
  protected readonly unassignedTaskSlaBreaches = signal(0);
  protected readonly totalEmailSlaBreaches = computed(
    () => this.unassignedEmailSlaBreaches() + this.userLive().reduce((acc, u) => acc + u.emailSlaBreaches, 0),
  );
  protected readonly totalTaskSlaBreaches = computed(
    () => this.unassignedTaskSlaBreaches() + this.userLive().reduce((acc, u) => acc + u.taskSlaBreaches, 0),
  );

  protected readonly breachedEmails = signal<RouterOutputs['dashboard']['getBreachedEmails']['items']>([]);
  protected readonly breachedTasks = signal<RouterOutputs['dashboard']['getBreachedTasks']['items']>([]);
  /** Whether each list's first page is still coming, arrived, or failed. */
  protected readonly emailsState = signal<SlaListState>('loading');
  protected readonly tasksState = signal<SlaListState>('loading');
  protected readonly emailPage = signal(1);
  protected readonly taskPage = signal(1);
  protected readonly hasMoreEmails = signal(false);
  protected readonly hasMoreTasks = signal(false);
  protected readonly isLoadingEmails = signal(false);
  protected readonly isLoadingTasks = signal(false);

  protected readonly emailSlaHours = signal(24);
  protected readonly taskSlaHours = signal(24);
  protected readonly emailSlaWarningThreshold = signal(1);
  protected readonly emailSlaCriticalThreshold = signal(4);
  protected readonly taskSlaWarningThreshold = signal(1);
  protected readonly taskSlaCriticalThreshold = signal(4);
  protected readonly showSlaDetails = signal(false);
  protected readonly defaultSlaTab = signal<'emails' | 'tasks'>('emails');

  protected readonly emailSlaStatus = computed(() => {
    const breaches = this.totalEmailSlaBreaches();
    const warning = this.emailSlaWarningThreshold();
    const critical = this.emailSlaCriticalThreshold();
    if (breaches === 0) return 'healthy';
    if (breaches >= critical) return 'critical';
    if (breaches >= warning) return 'warning';
    return 'healthy';
  });

  /** When the oldest conversation without an owner should be answered. The server sends 0 once that time has passed. */
  protected readonly firstResponseText = computed(() => {
    const hours = this.firstResponseDueHours();
    return hours != null && hours > 0
      ? `first response due in ${this.roundedHours(hours)} of working time`
      : 'first response overdue';
  });

  // SVG line chart data (contacts growth) — LIVE, fixed 30-day window, unrelated to the snapshot selector.
  protected readonly linePath = signal('');
  protected readonly areaPath = signal('');
  protected readonly linePoints = signal<Array<{ x: number; y: number; date: string; count: number }>>([]);
  /** True only on the very first load (no data yet) — drives stat-tile skeletons over a spinner. */
  protected readonly isInitialLoading = computed(() => this.statsState() === 'loading');
  protected readonly yAxisLabels = signal<{ y: number; value: number }[]>([]);
  protected readonly xAxisLabels = signal<{ x: number; date: string }[]>([]);
  protected readonly hoveredPoint = signal<{ x: number; y: number; date: string; count: number } | null>(null);

  // Retrospective statistics — a per-tenant snapshot computed by a background job (REVIEW6 T1-3).
  protected readonly windowKey = signal<DashboardStatsWindowKey>('d30');
  protected readonly windowOptions = WINDOW_TAB_OPTIONS;
  protected readonly windowLabel = computed(() => WINDOW_LABELS[this.windowKey()]);

  protected readonly snapshotComputedAt = signal<string | null>(null);
  protected readonly snapshotRefreshPending = signal(false);
  protected readonly snapshotWindows = signal<Record<DashboardStatsWindowKey, DashboardWindowStatsType> | null>(null);
  protected readonly hasSnapshot = computed(() => this.snapshotWindows() != null);

  protected readonly selectedWindow = computed<DashboardWindowStatsType | null>(
    () => this.snapshotWindows()?.[this.windowKey()] ?? null,
  );
  protected readonly avgFirstResponse = computed(() =>
    this.formatHoursOrDash(this.selectedWindow()?.avgFirstResponseHours ?? null),
  );
  protected readonly avgTimeToClose = computed(() =>
    this.formatHoursOrDash(this.selectedWindow()?.avgTimeToCloseHours ?? null),
  );
  /** Global resolution rate for the window: closed / (closed + currently open), 0 with no denominator. */
  protected readonly resolutionRate = computed(() => {
    const win = this.selectedWindow();
    if (!win) return 0;
    const denom = win.closedCount + this.statisticsOpenCount();
    return denom > 0 ? Math.round((win.closedCount / denom) * 100) : 0;
  });

  protected readonly userStats = computed<UserStatsRow[]>(() => {
    const win = this.selectedWindow();
    const perUser = new Map((win?.perUser ?? []).map((u) => [u.user_id, u]));
    return this.userLive().map((u) => {
      const w = perUser.get(u.user_id);
      const closedCount = w?.closedCount ?? 0;
      const denom = closedCount + u.openCount;
      return {
        user_id: u.user_id,
        first_name: u.first_name,
        last_name: u.last_name,
        openCount: u.openCount,
        closedCount,
        resolutionRate: denom > 0 ? Math.round((closedCount / denom) * 100) : 0,
        avgFirstResponse: this.formatHoursOrDash(w?.avgFirstResponseHours ?? null),
        emailSlaBreaches: u.emailSlaBreaches,
        taskSlaBreaches: u.taskSlaBreaches,
      };
    });
  });

  /** Warning tone once the snapshot is more than 24h old — the nightly job likely failed. */
  protected readonly isStale = computed(() => {
    const iso = this.snapshotComputedAt();
    if (!iso) return false;
    return Date.now() - new Date(iso).getTime() > SNAPSHOT_STALE_MS;
  });
  protected readonly asOfLabel = computed(() => {
    const iso = this.snapshotComputedAt();
    return iso ? this.formatAsOf(iso) : '';
  });

  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private pollStartedAt = 0;

  public ngOnInit() {
    void this.loadStats();
  }

  /** The two counts the sidebar badges also use. A failure leaves a dash in the row and a Try again under the card. */
  private async loadSignsReady(): Promise<void> {
    this.signsReadyFailed.set(false);
    try {
      this.signsReady.set(await this.deliveriesSvc.getReadyCount());
    } catch {
      this.signsReadyFailed.set(true);
    }
  }

  private async loadVolunteersWaiting(): Promise<void> {
    this.volunteersFailed.set(false);
    try {
      await this.volunteerAccessSvc.refreshPendingCount();
    } catch {
      this.volunteersFailed.set(true);
    }
  }

  protected retryFieldCounts(): void {
    if (this.signsReadyFailed()) void this.loadSignsReady();
    if (this.volunteersFailed()) void this.loadVolunteersWaiting();
  }

  protected async loadStats(announce = false) {
    if (this.isRefreshing()) return;
    this.isRefreshing.set(true);
    this.statsFailed.set(false);
    const start = Date.now();
    const end = this._loading.begin();
    try {
      const stats = await this.dashboardSvc.getStats();
      this.applyStats(stats);

      if (announce) {
        this.alertSvc.showSuccess('Dashboard updated.');
      }
    } catch {
      // The page itself reports this and offers Try again (see the alerts in summary.html).
      this.statsFailed.set(true);
    } finally {
      end();
      const elapsed = Date.now() - start;
      const minSpin = 1000; // spin at least once (1 second minimum)
      // After a failure, Try again must work at once.
      if (elapsed < minSpin && !this.statsFailed()) {
        await new Promise((resolve) => setTimeout(resolve, minSpin - elapsed));
      }
      this.isRefreshing.set(false);
    }
  }

  /** Queue a background snapshot refresh (REVIEW6 T1-3). Rate-limited server-side to 3 per 5 minutes. */
  protected async refreshStats(): Promise<void> {
    if (this.snapshotRefreshPending()) return;
    try {
      await this.dashboardSvc.refreshStats();
      this.snapshotRefreshPending.set(true);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t start refreshing the statistics. Try again.'));
    }
  }

  protected setWindow(id: string): void {
    if (!isDashboardStatsWindowKey(id)) return;
    this.windowKey.set(id);
  }

  /** Applies one `getStats` response to every live + snapshot signal. Shared by loadStats and the refresh poll. */
  private applyStats(stats: DashboardStats): void {
    this.statsLoadedAt.set(new Date().toISOString());
    this.statsFailed.set(false);
    this.unassignedOpenCount.set(stats.unassignedCount || 0);
    this.totalOpenCount.set(stats.totalOpenCount || 0);
    this.statisticsOpenCount.set(stats.statisticsOpenCount || 0);
    this.userLive.set(stats.userLive ?? []);
    this.fieldStats.set(stats.field ?? null);
    this.donationsMonth.set(stats.donations ?? null);

    const totalNewContacts = (stats.contactsGrowth || []).reduce(
      (acc: number, cur: { count?: number }) => acc + Number(cur.count || 0),
      0,
    );
    this.activeContactsCount.set(totalNewContacts);

    // Next-action context
    this.oldestUnassignedAgeHours.set(stats.oldestUnassignedAgeHours ?? null);
    this.firstResponseDueHours.set(stats.firstResponseDueHours ?? null);
    this.draftNewsletter.set(stats.draftNewsletter ?? null);
    this.upcomingEvents.set(stats.upcomingEvents ?? []);

    // Live SLA breaches
    this.unassignedEmailSlaBreaches.set(stats.unassignedEmailSlaBreaches || 0);
    this.unassignedTaskSlaBreaches.set(stats.unassignedTaskSlaBreaches || 0);

    // Fresh stats make both breached lists out of date: empty them and forget that their first
    // pages were requested. An open drill-down reloads the tab it is showing now; the other tab
    // reloads when it is next opened. This call is the reload — the opening effect no longer
    // watches the lists, so emptying them does not start a request by itself.
    // A page requested before belongs to the old lists, so its answer is ignored.
    this.emailsGuard.begin();
    this.isLoadingEmails.set(false);
    this.breachedEmails.set([]);
    this.emailPage.set(1);
    this.hasMoreEmails.set(false);
    this.firstPageRequested.emails = false;
    this.emailsState.set('loading');

    this.tasksGuard.begin();
    this.isLoadingTasks.set(false);
    this.breachedTasks.set([]);
    this.taskPage.set(1);
    this.hasMoreTasks.set(false);
    this.firstPageRequested.tasks = false;
    this.tasksState.set('loading');

    if (this.showSlaDetails()) {
      this.loadFirstPageOnce(this.defaultSlaTab());
    }

    this.emailSlaHours.set(stats.emailSlaHours ?? 24);
    this.taskSlaHours.set(stats.taskSlaHours ?? 24);
    this.emailSlaWarningThreshold.set(stats.emailSlaWarningThreshold ?? 1);
    this.emailSlaCriticalThreshold.set(stats.emailSlaCriticalThreshold ?? 4);
    this.taskSlaWarningThreshold.set(stats.taskSlaWarningThreshold ?? 1);
    this.taskSlaCriticalThreshold.set(stats.taskSlaCriticalThreshold ?? 4);

    // Retrospective snapshot (background job; may not exist yet)
    this.snapshotComputedAt.set(stats.snapshot.computedAt);
    this.snapshotRefreshPending.set(stats.snapshot.refreshPending);
    this.snapshotWindows.set(stats.snapshot.windows);

    // Line chart: contacts growth (last 30 days, always live)
    const growth = stats.contactsGrowth || [];
    const maxCount = Math.max(...growth.map((g: { count: number }) => g.count), 1);
    const width = 700;
    const height = 200;
    const padding = 20;

    const points: Array<{ x: number; y: number; date: string; count: number }> = growth.map(
      (g: { date: string; count: number }, i: number) => {
        const x = padding + (i / Math.max(growth.length - 1, 1)) * (width - padding * 2);
        const y = height - padding - (g.count / maxCount) * (height - padding * 2);
        return { x, y, date: g.date, count: g.count };
      },
    );
    this.linePoints.set(points);

    const firstPoint = points[0];
    const lastPoint = points.at(-1);
    if (firstPoint && lastPoint) {
      const lPath = points.map((p, i: number) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
      this.linePath.set(lPath);
      this.areaPath.set(`${lPath} L ${lastPoint.x} ${height - padding} L ${firstPoint.x} ${height - padding} Z`);
    } else {
      this.linePath.set('');
      this.areaPath.set('');
    }

    const yLabels = [
      { y: 20, value: maxCount },
      { y: 60, value: Math.round(maxCount * 0.75) },
      { y: 100, value: Math.round(maxCount * 0.5) },
      { y: 140, value: Math.round(maxCount * 0.25) },
      { y: 180, value: 0 },
    ];
    this.yAxisLabels.set(yLabels);

    const xLabels: { x: number; date: string }[] = [];
    if (points.length > 0) {
      const indices = [
        0,
        Math.floor(points.length * 0.25),
        Math.floor(points.length * 0.5),
        Math.floor(points.length * 0.75),
        points.length - 1,
      ];
      const uniqueIndices = Array.from(new Set(indices)).sort((a, b) => a - b);
      for (const idx of uniqueIndices) {
        const pt = points[idx];
        if (!pt) continue;
        xLabels.push({ x: pt.x, date: pt.date });
      }
    }
    this.xAxisLabels.set(xLabels);
  }

  private formatHours(hours: number): string {
    // Rounded before it is split, so that 59.7 minutes is not "60m" and 47.6 hours is not "1d 24h".
    const minutes = Math.round(hours * 60);
    if (minutes < 60) return `${minutes}m`;
    if (Number(hours.toFixed(1)) < 24) return `${hours.toFixed(1)}h`;
    const wholeHours = Math.round(hours);
    return `${Math.floor(wholeHours / 24)}d ${wholeHours % 24}h`;
  }

  /** "—" when the window holds no samples (backend sends null, never a fabricated 0). */
  private formatHoursOrDash(hours: number | null): string {
    return hours == null ? '—' : this.formatHours(hours);
  }

  /** "2:45 PM" today, "yesterday 2:45 PM", or "Jul 12, 2:45 PM" further back. */
  private formatAsOf(iso: string): string {
    const date = new Date(iso);
    const now = new Date();
    const time = this.dates.formatTime(date);
    if (date.toDateString() === now.toDateString()) return time;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
    return this.dates.formatDateTime(date, 'short');
  }

  private startPolling(): void {
    if (this.pollTimer) return;
    this.pollStartedAt = Date.now();
    this.pollTimer = setInterval(() => void this.pollSnapshot(), REFRESH_POLL_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  private async pollSnapshot(): Promise<void> {
    if (Date.now() - this.pollStartedAt >= REFRESH_POLL_TIMEOUT_MS) {
      this.stopPolling();
      this.snapshotRefreshPending.set(false);
      return;
    }
    try {
      // Poll the single-row status, not the full stats — the old shape re-ran every live
      // dashboard query each tick just to see whether computedAt moved (REVIEW7 A8). The full
      // read happens exactly once, after the snapshot lands.
      const status = await this.dashboardSvc.getSnapshotStatus();
      const changed = status.computedAt !== this.snapshotComputedAt();
      if (changed) {
        this.applyStats(await this.dashboardSvc.getStats());
        // Another refresh can be queued already. Then the asking goes on, with a new time limit.
        if (this.snapshotRefreshPending()) this.pollStartedAt = Date.now();
        else this.stopPolling();
      } else if (!status.refreshPending) {
        this.stopPolling();
        this.snapshotRefreshPending.set(false);
      }
    } catch {
      // Transient — the next tick retries; the effect stops the interval once refreshPending clears.
    }
  }

  /** Short "2h" / "3d" relative label for the next-action cards. */
  protected roundedHours(hours: number | null): string {
    if (hours == null) return '—';
    if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
    if (hours >= 24) return `${Math.round(hours / 24)}d`;
    return `${Math.round(hours)}h`;
  }

  protected formatEventTime(dateStr: string): string {
    return this.dates.formatDateTime(dateStr, 'shortWeekday');
  }

  /** A day of the chart, such as "Jan 5". */
  protected formatChartDay(date: string): string {
    return this.dates.formatDay(date, 'short');
  }

  protected formatDate(dateStr: string): string {
    return this.dates.formatDay(dateStr, 'compact');
  }

  protected toggleSlaDetails(tab: 'emails' | 'tasks') {
    if (this.showSlaDetails() && this.defaultSlaTab() === tab) {
      this.showSlaDetails.set(false);
    } else {
      this.defaultSlaTab.set(tab);
      this.showSlaDetails.set(true);
    }
  }

  /**
   * Requests the first page of one drill-down list unless it has already been requested since
   * the last reset of `firstPageRequested`. Called when a tab is opened, after fresh stats, and by
   * the failed list's Try again.
   */
  protected loadFirstPageOnce(tab: SlaTab): void {
    if (this.firstPageRequested[tab]) return;
    this.firstPageRequested[tab] = true;
    if (tab === 'emails') {
      this.emailPage.set(1);
      this.emailsState.set('loading');
      void this.loadMoreEmails();
    } else {
      this.taskPage.set(1);
      this.tasksState.set('loading');
      void this.loadMoreTasks();
    }
  }

  protected async loadMoreEmails() {
    if (this.isLoadingEmails()) return;
    this.isLoadingEmails.set(true);
    const isCurrent = this.emailsGuard.begin();
    try {
      const res = await this.dashboardSvc.getBreachedEmails(this.emailPage(), 10);
      if (!isCurrent()) return;
      if (this.emailPage() === 1) {
        this.breachedEmails.set(res.items);
      } else {
        this.breachedEmails.update((prev) => [...prev, ...res.items]);
      }
      this.hasMoreEmails.set(res.hasMore);
      this.emailsState.set('loaded');
      this.emailPage.update((p) => p + 1);
    } catch {
      if (!isCurrent()) return;
      // The first page is still missing: let Try again or the next opening of the tab request it.
      // Nothing re-requests it automatically. A failed later page keeps its "Load more" button.
      if (this.emailPage() === 1) {
        this.firstPageRequested.emails = false;
        this.emailsState.set('failed');
      }
      this.alertSvc.showError('We couldn’t load overdue conversations.');
    } finally {
      if (isCurrent()) this.isLoadingEmails.set(false);
    }
  }

  protected async loadMoreTasks() {
    if (this.isLoadingTasks()) return;
    this.isLoadingTasks.set(true);
    const isCurrent = this.tasksGuard.begin();
    try {
      const res = await this.dashboardSvc.getBreachedTasks(this.taskPage(), 10);
      if (!isCurrent()) return;
      if (this.taskPage() === 1) {
        this.breachedTasks.set(res.items);
      } else {
        this.breachedTasks.update((prev) => [...prev, ...res.items]);
      }
      this.hasMoreTasks.set(res.hasMore);
      this.tasksState.set('loaded');
      this.taskPage.update((p) => p + 1);
    } catch {
      if (!isCurrent()) return;
      // Same rule as the emails list: only Try again or the next opening of the tab retries a failed first page.
      if (this.taskPage() === 1) {
        this.firstPageRequested.tasks = false;
        this.tasksState.set('failed');
      }
      this.alertSvc.showError('We couldn’t load the tasks past their target.');
    } finally {
      if (isCurrent()) this.isLoadingTasks.set(false);
    }
  }
}
