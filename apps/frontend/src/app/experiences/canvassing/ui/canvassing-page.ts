import {
  Component,
  DestroyRef,
  type OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { GridHeaderComponent } from '@uxcommon/components/grid-header/grid-header';
import { Icon } from '@icons/icon';
import { PcMap } from '@uxcommon/components/map/map';
import type {
  PcLatLng,
  PcMapMarker,
  PcMapPolygon,
  PcMapVariant,
  PcMapViewport,
} from '@uxcommon/components/map/map-types';
import { RowActions } from '@uxcommon/components/row-actions/row-actions';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';

import { isPrivilegedRole } from '@common';

import type { FieldReportRangeType, MapViewportType, TurfMode } from '../../../../../../../libs/common/src';
import { TURF_MODE_LABELS } from '../../../../../../../libs/common/src';
import { DeliveriesRequests } from '../../deliveries/ui/deliveries-requests';
import { DeliveriesRequestsService } from '../../deliveries/services/deliveries-requests-service';
import {
  CanvassingService,
  type Coverage,
  type CutResult,
  type FieldReport,
  type FieldSummary,
  type InFieldToday,
  type TurfListItem,
} from '../services/canvassing-service';
import { AuthService } from '../../../auth/auth-service';
import { saveCsvText } from '../../../shared/csv-download';
import { pollWhileVisible } from './poll-while-visible';
import { AssignTurfDialog } from './assign-turf-dialog';
import { CanvassLiveTab } from './live-tab';
import { CompanionSettingsDialog } from './companion-settings-dialog';
import { CutTurfsDialog } from './cut-turfs-dialog';
import {
  EVERYONE,
  TURF_MODE_TONE,
  TURF_STATUS_HINT,
  TURF_STATUS_LABEL,
  TURF_STATUS_MAP_VARIANT,
  TURF_STATUS_TONE,
  TURF_WALKED_LEGEND,
  TURF_WALKED_VARIANT,
  canRefreshTurf,
  cutResultMessage,
  turfUniverseLine,
  turfWalkedBucket,
  turfWalkedPct,
  poolRefreshResultMessage,
  refreshFromListExplainer,
  refreshFromPoolExplainer,
  refreshResultMessage,
  renameResultMessage,
  renameTurfPrompt,
  retireTurfQuestion,
  turfRenameIntent,
} from './turf-vocabulary';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { JoinCodePanel } from '../../volunteer-access/ui/join-code-panel';
import { OrgModeService } from '../../../services/org-mode.service';
import { injectTabInAddress } from '../../../shared/tab-in-address';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';

type TurfStatus = TurfListItem['status'];
type Tab = 'turfs' | 'requests' | 'live' | 'report';
type ReportRange = FieldReportRangeType['range'];
type CoverageStatus = Coverage['doors'][number]['status'];
type CoverageView = 'map' | 'boundary';
type ReportHour = FieldReport['byHour'][number];

/**
 * The whole coverage picture — the doors plus the turf outlines, the area roll-up, the workspace
 * door total and the area word. This is what the page holds. The other answer the server can send
 * carries the doors of one rectangle alone (a pan cannot change anything else), and those are
 * folded into the picture already held rather than replacing it.
 */
type CoverageFull = Extract<Coverage, { doors_only: false }>;

/** The evening shift that the field report recommends, 4–8 pm on the workspace's clock. */
const EVENING_START_HOUR = 16;
const EVENING_END_HOUR = 20;

/** An hour with fewer knocks says too little to recommend a shift by. */
const MIN_KNOCKS_TO_COMPARE_HOURS = 20;

/** Names shown inline on a turf row before the rest collapse into a "+N" count. */
const MAX_CANVASSER_CHIPS = 2;

/**
 * Door-dot colours on the coverage map, the same three the turf page uses so one door
 * never changes colour between two screens: still to walk carries the attention colour,
 * visited without a conversation is information, talked is done. The map shows canvassing and
 * delivery turfs together, so the middle one does not say that nobody answered.
 */
const COVERAGE_VARIANT: Record<CoverageStatus, PcMapVariant> = {
  conversation: 'success',
  attempted: 'info',
  not_yet: 'warning',
};

const COVERAGE_LEGEND: { status: CoverageStatus; label: string; dot: string }[] = [
  { status: 'not_yet', label: 'To walk', dot: 'bg-warning' },
  { status: 'attempted', label: 'Visited, no conversation', dot: 'bg-info' },
  { status: 'conversation', label: 'Talked', dot: 'bg-success' },
];

/**
 * How long the coverage map sits still after a pan or zoom before its doors are re-read. Long
 * enough that crossing a city costs one request rather than six, short enough to feel immediate.
 */
const COVERAGE_SETTLE_MS = 350;

/** The three steps of the whole feature, shown until the first turfs exist. */
const GETTING_STARTED: { title: string; detail: string }[] = [
  {
    title: 'Cut new turfs',
    detail:
      'Say what the outing is for (every door, or GOTV), pick whose doors — Everyone, All supporters, All untouched, Not canvassed in X days, or any list you built — and their addresses are split into batches of roughly 40 doors that sit next to each other, never crossing a boundary line on the map your campaign uses.',
  },
  {
    title: 'Add canvassers',
    detail:
      'Each volunteer gets their own link to the Canvass Companion, a web app on their phone. Nothing to install, and the link works only for them.',
  },
  {
    title: 'Watch the answers arrive',
    detail: 'Every door they log updates the person, the household and this page while they walk.',
  },
];

/**
 * Lower-case only the first letter. Boundary labels arrive sentence-case ("Polling division",
 * "Election district"), which is right at the start of a heading and wrong mid-sentence.
 */
function lowerFirst(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/** The turfs are plain rows from the server, so equal text means nothing changed. */
function sameTurfs(a: TurfListItem[], b: TurfListItem[]): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

const RANGES: { key: ReportRange; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'campaign', label: 'Campaign' },
];

@Component({
  selector: 'pc-canvassing-page',
  imports: [
    StatCard,
    LoadFailed,
    LoadingBlock,
    ProgressBar,
    CanWriteDirective,
    EmptyState,
    GridHeaderComponent,
    Icon,
    PcMap,
    RouterLink,
    RowActions,
    StatusBadge,
    TabBar,
    CanvassLiveTab,
    CutTurfsDialog,
    AssignTurfDialog,
    CompanionSettingsDialog,
    JoinCodePanel,
    ModalShell,
    DeliveriesRequests,
    PcDateTimePipe,
  ],
  templateUrl: './canvassing-page.html',
})
export class CanvassingPage implements OnInit {
  private readonly dates = inject(DateFormatService);
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  private readonly svc = inject(CanvassingService);
  private readonly alerts = inject(AlertService);
  private readonly dialog = inject(ConfirmDialogService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly orgMode = inject(OrgModeService);
  private readonly requestsSvc = inject(DeliveriesRequestsService);
  private readonly destroyRef = inject(DestroyRef);

  /** The embedded Requests tab, so a delivery cut can tell it to re-read its grid. */
  protected readonly requestsTab = viewChild(DeliveriesRequests);

  /** Which mode card the cut wizard opens on; null = the normal first step. */
  protected readonly cutInitialMode = signal<TurfMode | null>(null);

  /** Reading the turfs, and the actions on them. */
  protected readonly _loading = createLoadingGate();
  /** Only the newest read of the turfs may land, whether a person or the timer asked for it. */
  private readonly turfsGuard = createRequestGuard(this.destroyRef);
  protected readonly reportGate = createLoadingGate();
  protected readonly loading = this._loading.visible;

  /**
   * Worded by the tenant's organization mode, so the page header matches the sidebar
   * entry the user clicked to get here ("Door knocking" in an office, "Visitation" in
   * a church). Prose below it stays fixed — see ORG_MODE_TERMS' doctrine on why only
   * fixed labels are translated.
   */
  protected readonly pageTitle = computed<string>(() => this.orgMode.term('nav.canvassing'));

  private readonly tabInAddress = injectTabInAddress<Tab>(['turfs', 'requests', 'report', 'live']);

  /**
   * The Live tab is admin/owner only (volunteer positions are the most sensitive read in
   * the module; the server refuses editors regardless). Its dot + count pill render only
   * while somebody is actually out — a plain "Live" label otherwise.
   */
  protected readonly canSeeLive = computed<boolean>(() => this.isAdmin());
  /** An admin or the owner. The server refuses the live board and the survey settings to everyone else. */
  protected readonly isAdmin = computed<boolean>(() => isPrivilegedRole(this.auth.getUserSignal()()?.role));

  /** The open tab. An address can name a tab this person or workspace does not have. */
  protected readonly tab = computed<Tab>(() => {
    const tab = this.tabInAddress.tab();
    if (tab === 'live' && !this.canSeeLive()) return 'turfs';
    if (tab === 'requests' && !this.orgMode.isEnabled('deliveries')) return 'turfs';
    return tab;
  });

  protected readonly pageTabs = computed<PcTabOption[]>(() => {
    const tabs: PcTabOption[] = [{ id: 'turfs', label: 'Turfs & assignments' }];
    // The old Deliveries module lives here now (turfs-absorb-deliveries Phase 4): one
    // page, so nobody has to know which of two sidebar entries their yard signs live
    // under. The tab follows the same module toggle the sidebar entry used to.
    if (this.orgMode.isEnabled('deliveries')) {
      const ready = this.requestsReadyCount();
      tabs.push({
        id: 'requests',
        label: 'Requests',
        ...(ready != null && ready > 0
          ? { badge: ready, tooltip: `${ready} approved request${ready === 1 ? '' : 's'} ready to go out` }
          : {}),
      });
    }
    if (this.canSeeLive()) {
      const outNow = this.summary()?.outNowCount ?? 0;
      tabs.push({ id: 'live', label: 'Live', live: true, badge: outNow > 0 ? outNow : undefined });
    }
    tabs.push({ id: 'report', label: 'Field report' });
    return tabs;
  });

  /** Approved-and-located request count for the Requests tab badge; null until it loads. */
  protected readonly requestsReadyCount = signal<number | null>(null);
  /** An automatic refresh that found nothing new must not redraw the table and the map. */
  protected readonly turfs = signal<TurfListItem[]>([], { equal: sameTurfs });
  protected readonly summary = signal<FieldSummary | null>(null);
  protected readonly today = signal<InFieldToday | null>(null);

  protected readonly reportRange = signal<ReportRange>('week');
  protected readonly report = signal<FieldReport | null>(null);
  /** The range's GOTV knocks, or null when there are none — gates the GOTV report card. */
  protected readonly gotvReport = computed(
    () => this.report()?.byMode.find((m) => m.mode === 'gotv' && m.doors > 0) ?? null,
  );
  protected readonly coverage = signal<CoverageFull | null>(null);
  protected readonly coverageView = signal<CoverageView>('map');
  /** True while a pan or zoom is being answered, so the caption can say the map is catching up. */
  protected readonly coverageRefreshing = signal(false);

  /**
   * The coverage map, named in the template because this page holds two maps: the turf strip at the
   * top frames itself and is left alone, while this one is framed here and reports where it ends up.
   */
  private readonly coverageMap = viewChild<PcMap>('coverageMap');

  /** The pan waiting to settle, the guard against an old answer landing last, and the held frame. */
  private coverageTimer: ReturnType<typeof setTimeout> | null = null;
  private coverageSeq = 0;
  private wantedCoverageFrame: PcLatLng[] | null = null;

  protected readonly cutOpen = signal(false);
  /** Turf currently being assigned in the pick-a-volunteer dialog (null = closed). */
  protected readonly assignTarget = signal<TurfListItem | null>(null);
  /** Companion survey settings dialog (issues vocabulary + door script). */
  protected readonly settingsOpen = signal(false);
  /** Turf whose join QR is on screen (null = closed) — the group-canvass entry point. */
  protected readonly qrTarget = signal<TurfListItem | null>(null);

  /** Field-report range row, as pill tabs (ids are the range keys). */
  protected readonly rangeTabs: PcTabOption[] = RANGES.map((r) => ({ id: r.key, label: r.label }));
  /** Coverage card's view switch; the boundary tab uses the campaign's own word for the area. */
  protected readonly coverageTabs = computed<PcTabOption[]>(() => [
    { id: 'map', label: 'Street map' },
    { id: 'boundary', label: this.coverageByLabel() },
  ]);
  protected readonly statusLabel = TURF_STATUS_LABEL;
  protected readonly statusHint = TURF_STATUS_HINT;
  protected readonly statusTone = TURF_STATUS_TONE;
  protected readonly modeLabel = TURF_MODE_LABELS;
  protected readonly modeTone = TURF_MODE_TONE;
  protected readonly universeLine = turfUniverseLine;
  protected readonly coverageLegend = COVERAGE_LEGEND;
  protected readonly turfWalkedLegend = TURF_WALKED_LEGEND;

  /**
   * Whether individual doors are on the map, or the shaded turf outlines are standing in for them.
   *
   * Read off the response rather than guessed from a threshold here: the server owns the decision,
   * and a page that re-derived it could disagree with what it was actually sent.
   */
  protected readonly showingDoors = computed<boolean>(() => (this.coverage()?.doors.length ?? 0) > 0);
  protected readonly doorsInView = computed<number>(() => this.coverage()?.doors_in_view ?? 0);
  protected readonly doorsTotal = computed<number>(() => this.coverage()?.doors_total ?? 0);
  /** True when this campaign has any located door in any cut turf — what the Coverage card needs. */
  protected readonly hasCoverage = computed<boolean>(() => this.doorsTotal() > 0);
  protected readonly gettingStarted = GETTING_STARTED;

  /** First load has answered. Guards the getting-started panel against a false empty flash. */
  protected readonly loaded = this._loading.loaded;
  /** When the figures on screen were read. */
  private readonly readAt = signal<string | null>(null);
  private readonly refreshFailed = signal(false);
  /** The time of the figures on screen when the last automatic refresh failed, else null. */
  protected readonly outOfDateSince = computed<string | null>(() => {
    const at = this.readAt();
    return this.refreshFailed() && at ? this.dates.format(at, 'time') : null;
  });

  constructor() {
    // Also when a link, a reload or Back opened the tab.
    effect(() => {
      if (this.tab() !== 'report') return;
      untracked(() => {
        if (!this.report()) void this.loadReport();
      });
    });

    // The coverage map only exists while the field-report tab is open and coverage has loaded, so
    // it may appear after the page has already worked out how it wants the map framed. Applying the
    // held frame when the map arrives is what stops it opening on the wrong place.
    effect(() => {
      const map = this.coverageMap();
      const wanted = untracked(() => this.wantedCoverageFrame);
      if (map && wanted) map.focusOn(wanted);
    });

    pollWhileVisible(() => this.refreshQuietly(), this.destroyRef);

    this.destroyRef.onDestroy(() => {
      // A pan waiting out its timer is a fetch for a page nobody is on any more, and an answer
      // still in flight has nowhere to land. Dropping the timer and moving the sequence number on
      // discards both, along with any error toast they would otherwise have raised over whatever
      // page the reader has moved to.
      this.cancelCoverageRefresh();
    });
  }

  ngOnInit(): void {
    void this.loadTurfs();
    void this.loadRequestsReadyCount();
  }

  /** Requests-tab badge count; quiet on failure — a badge is orientation, not the page's job. */
  private async loadRequestsReadyCount(): Promise<void> {
    if (!this.orgMode.isEnabled('deliveries')) return;
    try {
      this.requestsReadyCount.set(await this.requestsSvc.getReadyCount());
    } catch {
      this.requestsReadyCount.set(null);
    }
  }

  /** Header sentence: "9 turfs · 3 in the field now · 1,412 of 2,860 doors attempted · 2 waiting for a canvasser". */
  protected readonly headline = computed<string>(() => {
    const s = this.summary();
    if (!s) return '';
    const parts = [
      `${s.turfCount} ${s.turfCount === 1 ? 'turf' : 'turfs'}`,
      // Live count: canvassers with an open shift right now, not the older 6-hour
      // knock-window turf count — one number on all three tabs, matching the Live pill.
      `${s.outNowCount} in the field now`,
      `${s.doorsAttempted.toLocaleString()} of ${s.doorsTotal.toLocaleString()} doors attempted`,
      `${s.waitingCount} waiting for a canvasser`,
    ];
    return parts.join(' · ');
  });

  /** Response-mix stacked bar segments for the "in the field today" card. */
  protected readonly todaySegments = computed(() => {
    const t = this.today();
    if (!t) return [];
    const m = t.responseMix;
    return [
      { key: 'supporter', label: 'Supporters', value: m.supporter, cls: 'bg-success' },
      { key: 'undecided', label: 'Undecided', value: m.undecided, cls: 'bg-warning' },
      { key: 'non_supporter', label: 'Non-supporters', value: m.non_supporter, cls: 'bg-error' },
      { key: 'not_voting', label: 'Not voting', value: m.not_voting, cls: 'bg-base-content/30' },
      { key: 'already_voted', label: 'Already voted', value: m.already_voted, cls: 'bg-info' },
      { key: 'no_answer', label: 'No answer', value: m.no_answer, cls: 'bg-base-300' },
    ].filter((s) => s.value > 0);
  });

  protected readonly todayTotal = computed<number>(() => this.todaySegments().reduce((n, s) => n + s.value, 0));

  /**
   * Tinted turf-centroid markers over the turf map (§13.1 turf map strip).
   * Each turf's stored centroid is pinned and tinted by its live status. (Filled
   * polygons per turf need the door hull — a follow-up; centroids read honestly.)
   */
  protected readonly mapMarkers = computed<PcMapMarker[]>(() => {
    return this.turfs()
      .filter((t) => t.status !== 'retired' && t.centroid_lat != null && t.centroid_lng != null)
      .map((t) => ({
        position: { lat: Number(t.centroid_lat), lng: Number(t.centroid_lng) },
        variant: this.variantFor(t.status),
        tooltip: `${t.name} — ${this.statusLabel[t.status]}`,
        id: t.id,
        payload: t.id,
      }));
  });

  protected readonly hasTurfs = computed<boolean>(() => this.turfs().some((t) => t.status !== 'retired'));

  /** The strip map frames its pins again when the turfs change, not after every automatic refresh. */
  protected readonly mapFitKey = computed<string>(() =>
    this.mapMarkers()
      .map((m) => m.id)
      .join(','),
  );

  protected readonly hasMap = computed<boolean>(() => this.mapMarkers().length > 0);

  /** A pin on the strip map carries its turf id — clicking it opens that turf. */
  protected openTurf(marker: PcMapMarker): void {
    const id = typeof marker.payload === 'string' ? marker.payload : marker.id;
    if (id) void this.router.navigate(['/canvassing', id]);
  }

  protected variantFor(status: TurfStatus): PcMapVariant {
    return TURF_STATUS_MAP_VARIANT[status];
  }

  protected async loadTurfs(): Promise<void> {
    const isCurrent = this.turfsGuard.begin();
    const end = this._loading.begin();
    try {
      await this.readTurfs(isCurrent);
    } catch (err) {
      if (!isCurrent()) return;
      this._loading.fail(loadFailureReason(err));
      // Before the first answer the page itself says it.
      if (this.loaded()) {
        this.refreshFailed.set(true);
        this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh the turfs. Try again.'));
      }
    } finally {
      end();
    }
  }

  /**
   * The automatic refresh. It shows no loading state and no message: the table stays, and the page says
   * how old it is until a later refresh works. It never replaces a read or an action a person started.
   */
  private async refreshQuietly(): Promise<void> {
    if (this._loading.active()) return;
    if (!this.loaded()) return this.loadTurfs();
    const isCurrent = this.turfsGuard.begin();
    try {
      await this.readTurfs(isCurrent);
    } catch {
      if (isCurrent()) this.refreshFailed.set(true);
    }
  }

  private async readTurfs(isCurrent: () => boolean): Promise<void> {
    const [turfs, summary, today] = await Promise.all([
      this.svc.getTurfs(),
      this.svc.getFieldSummary(),
      this.svc.getInFieldToday(),
    ]);
    if (!isCurrent()) return;
    this.turfs.set(turfs);
    this.summary.set(summary);
    this.today.set(today);
    this.readAt.set(new Date().toISOString());
    this.refreshFailed.set(false);
  }

  protected async loadReport(): Promise<void> {
    const end = this.reportGate.begin();
    // Figures of the period being left must not stand under the name of the new one.
    this.report.set(null);
    this.coverage.set(null);
    const range = { range: this.reportRange(), from: null, to: null };
    // A pan still waiting out its timer belongs to the range being replaced, so it is dropped here.
    this.cancelCoverageRefresh();
    const seq = ++this.coverageSeq;
    try {
      // No rectangle on this first read: the map has not framed itself yet, so the answer covers
      // every turf, and comes back as shaded outlines alone when there are too many doors to draw.
      const [report, coverage] = await Promise.all([
        this.svc.getFieldReport(range),
        this.svc.getCoverage({ ...range, viewport: null }),
      ]);
      // One guard for both halves of the answer. They were asked for together, so if this read has
      // been overtaken — the range changed, or the page was left — neither half belongs on screen.
      if (seq !== this.coverageSeq) return;
      this.report.set(report);
      this.applyCoverage(coverage);
      // Frame what was just loaded. After this the map moves only when the reader moves it.
      this.frameCoverageMap();
    } catch (err) {
      if (seq === this.coverageSeq) this.reportGate.fail(loadFailureReason(err));
    } finally {
      end();
    }
  }

  /** Coverage door dots, coloured by whether we talked, knocked, or haven't reached them. */
  protected readonly coverageMarkers = computed<PcMapMarker[]>(() => {
    const cov = this.coverage();
    if (!cov) return [];
    return cov.doors.map((d) => ({
      position: { lat: d.lat, lng: d.lng },
      variant: COVERAGE_VARIANT[d.status],
    }));
  });

  /**
   * The campaign's own word for one of the areas turfs are cut inside — 'Polling division',
   * 'Precinct', 'Ward', 'Riding'. The server resolves it, because the right word depends on the
   * campaign's declared jurisdiction and region. Nothing on this page hard-codes one; 'Area' is
   * only the stand-in shown before the coverage payload has arrived.
   */
  protected readonly boundaryLabel = computed<string>(() => this.coverage()?.boundary_label ?? 'Area');

  protected readonly boundaryLabelPlural = computed<string>(() => this.coverage()?.boundary_label_plural ?? 'Areas');

  /** The roll-up tab's label: "By polling division", "By ward". */
  protected readonly coverageByLabel = computed<string>(() => `By ${lowerFirst(this.boundaryLabel())}`);

  /**
   * The sentence under the roll-up. It names where the areas come from, and explains the row that
   * holds every unbounded turf's doors without claiming those doors are somewhere they are not.
   */
  protected readonly coverageTableNote = computed<string>(
    () =>
      `${this.boundaryLabelPlural()} come from the boundary map this campaign uses. ` +
      'The "Unbounded" row holds doors in turfs with no area of their own: the turf was cut with no map, or its ' +
      'doors fell outside every area of it. Closeness was the only thing that placed those doors.',
  );

  /**
   * One outline per turf (the convex hull of its doors), shaded by how far that turf has been
   * walked in the window on screen.
   *
   * These are always drawn, and they are the whole of the map whenever there are too many doors to
   * draw individually. The shading comes from exact per-turf totals rather than from the doors that
   * happened to be sent, so a turf shaded "half knocked" really is half knocked.
   *
   * Still dashed: the outline is the convex hull of the turf's own doors, not a real boundary, and
   * the dashes are what say so.
   */
  protected readonly coveragePolygons = computed<PcMapPolygon[]>(() => {
    const cov = this.coverage();
    if (!cov) return [];
    return cov.turfs.map((t) => {
      const pct = turfWalkedPct(t.doors, t.not_yet);
      return {
        path: t.path,
        variant: TURF_WALKED_VARIANT[turfWalkedBucket(pct)],
        dashed: true,
        label: `${t.name} — ${pct}% knocked`,
        id: t.id,
        payload: t.id,
      };
    });
  });

  /** A turf outline carries its turf id — clicking it opens that turf, like a pin on the strip map. */
  protected openTurfPolygon(polygon: PcMapPolygon): void {
    const id = typeof polygon.payload === 'string' ? polygon.payload : polygon.id;
    if (id) void this.router.navigate(['/canvassing', id]);
  }

  /**
   * The coverage map came to rest somewhere new: re-read its doors for the rectangle now on screen,
   * once the panning has stopped.
   *
   * One direction only. The map reports where it is; nothing here moves the map in reply, or the
   * two would chase each other. That is also why this map has auto-fit turned off and is framed
   * explicitly in `loadReport`.
   */
  protected onCoverageViewport(viewport: PcMapViewport): void {
    if (this.coverageTimer) clearTimeout(this.coverageTimer);
    this.coverageTimer = setTimeout(() => {
      this.coverageTimer = null;
      void this.loadCoverage({
        north: viewport.north,
        south: viewport.south,
        east: viewport.east,
        west: viewport.west,
      });
    }, COVERAGE_SETTLE_MS);
  }

  /**
   * Re-read coverage for one rectangle, or for everything when given none.
   *
   * The sequence number matters here for the same reason it does anywhere a map drives a fetch:
   * panning twice quickly starts two requests and the first can answer last, which would leave the
   * map showing the doors of a place the reader has already left.
   */
  private async loadCoverage(viewport: MapViewportType | null): Promise<void> {
    const seq = ++this.coverageSeq;
    this.coverageRefreshing.set(true);
    try {
      const coverage = await this.svc.getCoverage({
        range: this.reportRange(),
        from: null,
        to: null,
        viewport,
      });
      if (seq !== this.coverageSeq) return;
      this.applyCoverage(coverage);
    } catch (err) {
      if (seq === this.coverageSeq) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t load the coverage figures. Refresh the page to try again.'),
        );
      }
    } finally {
      if (seq === this.coverageSeq) this.coverageRefreshing.set(false);
    }
  }

  /**
   * Take one coverage answer.
   *
   * A request that named a rectangle comes back with the doors inside it and nothing else, because
   * nothing else the screen shows — the turf outlines and their walked percentages, the by-area
   * roll-up, the workspace door total, the campaign's word for an area — can have changed because
   * the map was panned. Those doors replace the doors of the picture already held; the rest of it
   * stands. The upshot is that the outlines and roll-up are re-read when the report is opened or
   * the date range changes, and not on every pan.
   */
  private applyCoverage(res: Coverage): void {
    if (!res.doors_only) {
      this.coverage.set(res);
      return;
    }
    const held = this.coverage();
    // Nothing to fold the doors into. Unreachable in practice — the map that asks for a rectangle
    // is only on screen once a whole picture has arrived — so the doors are dropped rather than
    // shown as a picture with no outlines, no totals and no area word.
    if (!held) return;
    this.coverage.set({ ...held, doors: res.doors, doors_in_view: res.doors_in_view });
  }

  /** Stop a pending coverage re-read and ignore whatever is already in flight for it. */
  private cancelCoverageRefresh(): void {
    if (this.coverageTimer) {
      clearTimeout(this.coverageTimer);
      this.coverageTimer = null;
    }
    this.coverageSeq += 1;
    this.coverageRefreshing.set(false);
  }

  /**
   * Frame the coverage map on every turf it holds.
   *
   * Framed from the turf outlines rather than from the doors, because the outlines always describe
   * the whole workspace while the doors describe only what is currently in view — framing the doors
   * would slowly zoom the map into whatever corner the last fetch returned.
   */
  private frameCoverageMap(): void {
    const cov = this.coverage();
    if (!cov) return;
    const points = cov.turfs.flatMap((t) => t.path);
    this.wantedCoverageFrame = points.length > 0 ? points : null;
    if (points.length > 0) this.coverageMap()?.focusOn(points);
  }

  protected selectTab(tab: string): void {
    this.tabInAddress.open(tab);
  }

  /** Maps a range tab id back to its typed range key. */
  protected selectRangeTab(id: string): void {
    const range = RANGES.find((r) => r.key === id);
    if (range) this.setRange(range.key);
  }

  protected selectCoverageTab(id: string): void {
    if (id === 'map' || id === 'boundary') this.coverageView.set(id);
  }

  protected setRange(range: ReportRange): void {
    this.reportRange.set(range);
    void this.loadReport();
  }

  protected openCut(): void {
    this.cutInitialMode.set(null);
    this.cutOpen.set(true);
  }

  /**
   * "Cut into outings" on the Requests tab: same wizard, opened with the delivery card
   * already chosen — the user asked for a delivery cut, so the wizard starts on the
   * question that is actually theirs (what the volunteers carry).
   */
  protected openCutForDelivery(): void {
    this.cutInitialMode.set('delivery');
    this.cutOpen.set(true);
  }

  protected onCutDone(result: CutResult | null): void {
    this.cutOpen.set(false);
    if (result) {
      this.alerts.showSuccess(cutResultMessage(result));
      void this.loadTurfs();
      // A delivery cut claims requests, so the Requests tab's grid and badge are stale.
      this.requestsTab()?.refresh();
      void this.loadRequestsReadyCount();
      // New turfs have nobody on them, so the next thing to do is choose people for them. A cut from
      // the Requests tab stays there: more requests may be waiting to be approved and cut.
      if (result.created > 0 && this.tab() === 'turfs') void this.router.navigate(['/canvassing/assign']);
    }
  }

  /** Open the canvasser roster for this turf (plan §5 B1). */
  protected assign(t: TurfListItem): void {
    this.assignTarget.set(t);
  }

  protected visibleCanvassers(t: TurfListItem): TurfListItem['canvassers'] {
    return t.canvassers.slice(0, MAX_CANVASSER_CHIPS);
  }

  protected extraCanvassers(t: TurfListItem): number {
    return Math.max(0, t.canvassers.length - MAX_CANVASSER_CHIPS);
  }

  protected async onRosterClosed(): Promise<void> {
    this.assignTarget.set(null);
    await this.loadTurfs();
  }

  protected canRefresh(t: TurfListItem): boolean {
    return canRefreshTurf(t);
  }

  protected async refresh(t: TurfListItem): Promise<void> {
    if (!this.canRefresh(t)) return;
    // A delivery turf re-reads the request pool; every other turf re-reads its list
    // (the Everyone universe has no list row; the explainer names it the way the wizard did).
    const isDelivery = t.mode === 'delivery';
    const universeName = t.list_name ?? EVERYONE;
    const mapMissing = t.boundary_name != null && t.boundary_set_id == null;
    const ok = await this.dialog.confirm({
      title: isDelivery ? 'Re-check the request pool?' : `Re-read "${universeName}"?`,
      message: isDelivery ? refreshFromPoolExplainer(mapMissing) : refreshFromListExplainer(universeName, mapMissing),
      confirmText: 'Refresh doors',
    });
    if (!ok) return;

    const end = this._loading.begin();
    try {
      const res = await this.svc.refreshFromList(t.id);
      this.alerts.showSuccess(isDelivery ? poolRefreshResultMessage(res) : refreshResultMessage(universeName, res));
      await this.loadTurfs();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh the turf. Try again.'));
    } finally {
      end();
    }
  }

  protected async rename(t: TurfListItem): Promise<void> {
    const intent = turfRenameIntent(await this.dialog.prompt(renameTurfPrompt(t.name)), t.name);
    if (intent.kind === 'none') return;
    if (intent.kind === 'invalid') {
      this.alerts.showError(intent.reason);
      return;
    }

    const end = this._loading.begin();
    try {
      await this.svc.updateTurf(t.id, { name: intent.name });
      this.alerts.showSuccess(renameResultMessage(t.name, intent.name));
      await this.loadTurfs();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t rename the turf. Try again.'));
    } finally {
      end();
    }
  }

  protected async retire(t: TurfListItem): Promise<void> {
    const ok = await this.dialog.confirm(retireTurfQuestion(t.name));
    if (!ok) return;
    const end = this._loading.begin();
    try {
      await this.svc.retire(t.id);
      this.alerts.showSuccess('Turf retired.');
      await this.loadTurfs();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t retire the turf. Try again.'));
    } finally {
      end();
    }
  }

  protected async exportReport(): Promise<void> {
    try {
      const { filename, content } = await this.svc.exportFieldReport({
        range: this.reportRange(),
        from: null,
        to: null,
      });
      saveCsvText(filename, content);
      this.alerts.showSuccess('Report exported: doors, conversations and responses by team and by day (CSV).');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t export the report. Try again.'));
    }
  }

  /** "2026-08-01" as "Aug 1", the same day in every time zone. */
  protected dayLabel(day: string): string {
    return this.dates.formatDay(day, 'short');
  }

  protected hourLabel(h: number): string {
    const am = h < 12;
    const base = h % 12 === 0 ? 12 : h % 12;
    return `${base}${am ? 'am' : 'pm'}`;
  }

  protected barPct(value: number, max: number): number {
    if (max <= 0) return 0;
    return Math.round((value / max) * 100);
  }

  /** The results of coming to talk. A sign or flyer left at a door asked nobody anything. */
  protected canvassedResults(r: FieldReport): number {
    return r.results - r.deliveries;
  }

  protected maxPerDay(): number {
    const r = this.report();
    if (!r) return 0;
    return Math.max(1, ...r.perDay.map((d) => d.conversations + d.no_answer + d.deliveries));
  }

  /** The share of an hour's knocks that led to a conversation, in percent. */
  protected answeredPct(h: ReportHour): number {
    return this.barPct(h.conversations, h.attempts);
  }

  protected maxAnsweredPct(): number {
    const r = this.report();
    if (!r) return 0;
    return Math.max(1, ...r.byHour.map((h) => this.answeredPct(h)));
  }

  protected hourTitle(h: ReportHour): string {
    const knocks = `${h.attempts} ${h.attempts === 1 ? 'knock' : 'knocks'}`;
    return `${this.hourLabel(h.hour)}: ${h.conversations} of ${knocks} led to a conversation (${this.answeredPct(h)}%)`;
  }

  /**
   * True when the report shows that evenings answer best: of the hours with enough knocks to compare, the
   * one with the largest share of conversations is an evening hour, and there is another hour to compare it to.
   */
  protected eveningsAnswerBest(r: FieldReport): boolean {
    const isEvening = (h: ReportHour) => h.hour >= EVENING_START_HOUR && h.hour < EVENING_END_HOUR;
    const share = (h: ReportHour) => h.conversations / h.attempts;
    const best = (hours: ReportHour[]) => Math.max(0, ...hours.map(share));
    const comparable = r.byHour.filter((h) => h.attempts >= MIN_KNOCKS_TO_COMPARE_HOURS);
    const others = comparable.filter((h) => !isEvening(h));
    return others.length > 0 && best(comparable.filter(isEvening)) > best(others);
  }
}
