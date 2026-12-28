import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { PcBreadcrumb } from '@uxcommon/components/breadcrumbs/breadcrumbs';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { Icon } from '@icons/icon';
import { PcMap } from '@uxcommon/components/map/map';
import type { PcMapMarker, PcMapPolygon, PcMapPolyline, PcMapVariant } from '@uxcommon/components/map/map-types';
import { StatusBadge, type PcStatusType } from '@uxcommon/components/status-badge/status-badge';
import { TabBar, type PcTabOption } from '@uxcommon/components/tabs/tabs';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { RecordActivities } from '@experiences/activity/ui/record-activities/record-activities';

import {
  KNOCK_OUTCOME_LABELS,
  KNOCK_RESPONSE_LABELS,
  TURF_MODE_LABELS,
  formatWalkDistance,
  groupForWalk,
  isKnockOutcome,
  isPrivilegedRole,
  orderForWalk,
  pickJoinLink,
  simplifyPath,
  type KnockResponse,
} from '../../../../../../../libs/common/src';
import { AuthService } from '../../../auth/auth-service';
import { PcDatePipe } from '../../../shared/pipes/pc-date.pipe';
import { DateFormatService } from '../../../shared/services/date-format.service';
import { CanvassingService, type TurfDetail, type TurfDoor, type TurfLive } from '../services/canvassing-service';
import { pollWhileVisible } from './poll-while-visible';
import { AssignTurfDialog } from './assign-turf-dialog';
import {
  DOOR_RESULTS,
  DOOR_RESULT_LABEL,
  EVERYONE,
  TURF_MODE_TONE,
  TURF_STATUS_HINT,
  TURF_STATUS_LABEL,
  TURF_STATUS_TONE,
  canRefreshTurf,
  doorResult,
  doorResultLabel,
  poolRefreshResultMessage,
  refreshFromListExplainer,
  refreshFromPoolExplainer,
  refreshResultMessage,
  renameResultMessage,
  renameTurfPrompt,
  retireTurfQuestion,
  turfRenameIntent,
  type DoorResult,
} from './turf-vocabulary';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import { JoinCodePanel } from '../../volunteer-access/ui/join-code-panel';
import { JoinCodesService } from '../../volunteer-access/services/join-codes-service';
import { getServerErrorCode, getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { OrgModeService } from '../../../services/org-mode.service';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { RecordColumns } from '@uxcommon/components/record-columns/record-columns';
import { Section } from '@uxcommon/components/section/section';
import { DetailHeader } from '@uxcommon/components/detail-header/detail-header';
import { StatCard } from '@uxcommon/components/stat-card/stat-card';
import { Notice } from '@uxcommon/components/notice/notice';
import { initialsOf } from '@uxcommon/components/user-avatar/user-avatar';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { HelpLink } from '@uxcommon/directives/help-link.directive';

type TurfStatus = TurfDetail['status'];
type DoorStatus = TurfDoor['status'];
type DoorFilter = 'all' | DoorResult;

function liveAgoLabel(iso: string | null): string {
  if (!iso) return 'no position yet';
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return `${Math.floor(min / 60)} h ${min % 60} min ago`;
}

/**
 * Door dots read the same here as on the field report's coverage map.
 *
 * The doors still to walk are the ones the reader is looking for, so they carry the
 * attention colour (warning) rather than a grey that reads as "nothing here"; a door
 * already visited without a talk is information, not a job, so it drops to info.
 */
const DOOR_VARIANT: Record<DoorStatus, PcMapVariant> = {
  conversation: 'success',
  attempted: 'info',
  not_yet: 'warning',
};

const DOOR_TONE: Record<DoorStatus, PcStatusType> = {
  conversation: 'success',
  attempted: 'info',
  not_yet: 'warning',
};

/** Always offered in the door filter. The other results appear once a door has them. */
const ALWAYS_LISTED: readonly DoorResult[] = ['conversation', 'not_yet'];

/** A numbered pin fits two characters, so past 99 the number stays in the table only. */
const MAX_PIN_LABEL = 99;

/**
 * One turf, opened (§13.1): where it is, who is walking it, and what happened at
 * every door. Everything shown is derived server-side from `turf_knocks` — this
 * page reads, and hands the roster/lifecycle actions back to the same dialogs the
 * turf list uses so there is one way to do each of them.
 */
@Component({
  selector: 'pc-turf-detail-page',
  imports: [
    EmptyState,
    NgTemplateOutlet,
    Notice,
    PcNumberPipe,
    StatCard,
    DetailHeader,
    Section,
    RecordColumns,
    LoadFailed,
    LoadingBlock,
    ProgressBar,
    CanWriteDirective,
    PcDatePipe,
    Icon,
    PcMap,
    HelpLink,
    RouterLink,
    StatusBadge,
    RecordActivities,
    AssignTurfDialog,
    JoinCodePanel,
    ModalShell,
    TabBar,
    PcDateTimePipe,
  ],
  templateUrl: './turf-detail-page.html',
})
export class TurfDetailPage {
  public readonly id = input.required<string>();
  /** `?join=1` opens the join QR dialog: the "link is full" notification leads to the button there. */
  public readonly join = input<string>();

  private readonly svc = inject(CanvassingService);
  private readonly joinCodes = inject(JoinCodesService);
  private readonly alerts = inject(AlertService);
  private readonly dates = inject(DateFormatService);
  private readonly confirm = inject(ConfirmDialogService);
  private readonly router = inject(Router);
  private readonly orgMode = inject(OrgModeService);
  private readonly auth = inject(AuthService);

  /** The campaign page lives under role-guarded /workspace — for Editors/Viewers the link would
   *  silently bounce to the dashboard, so they get plain text instead (REVIEW7 D5). */
  protected readonly canOpenCampaign = computed(() => isPrivilegedRole(this.auth.getUserSignal()()?.role));

  private readonly destroyRef = inject(DestroyRef);

  protected readonly _loading = createLoadingGate();
  /** Only the turf and the live block asked for last may land: the reader can open another turf meanwhile. */
  private readonly loadGuard = createRequestGuard(this.destroyRef);
  private readonly liveGuard = createRequestGuard(this.destroyRef);
  protected readonly loading = this._loading.visible;

  protected readonly detail = signal<TurfDetail | null>(null);
  /** The server answered that there is no such turf for this person. Trying again would not help. */
  protected readonly missing = signal(false);
  /** "On this turf now" — open shifts + today's earlier canvassers. Admin/owner only. */
  protected readonly liveData = signal<TurfLive | null>(null);
  protected readonly doorFilter = signal<DoorFilter>('all');
  protected readonly rosterOpen = signal(false);
  protected readonly qrOpen = signal(false);
  /** Guards the header button while the code is fetched or created — a double click must not mint two codes. */
  protected readonly copyingJoinLink = signal(false);

  protected readonly canWrite = inject(CAN_WRITE);
  protected readonly countOf = countOf;
  protected readonly formatNumber = formatNumber;
  protected readonly canRefresh = canRefreshTurf;
  protected readonly everyone = EVERYONE;
  protected readonly statusLabel = TURF_STATUS_LABEL;
  protected readonly statusHint = TURF_STATUS_HINT;
  protected readonly modeLabel = TURF_MODE_LABELS;
  protected readonly modeTone = TURF_MODE_TONE;
  protected readonly isDelivery = computed(() => this.detail()?.mode === 'delivery');
  protected readonly doorResultLabel = doorResultLabel;
  /** A retired turf takes no canvassers and no knocks, so nothing here may invite either. */
  protected readonly isRetired = computed(() => this.detail()?.status === 'retired');

  constructor() {
    effect(() => {
      // Once the turf is there: a retired one has no join link to show.
      const status = this.detail()?.status;
      if (this.join() === '1' && status && status !== 'retired') untracked(() => this.openJoinFromAddress());
    });

    // Load once the router has bound the required `id` input — reading it in the
    // constructor throws NG0950. Re-runs when the id changes.
    effect(() => {
      this.id();
      this.liveData.set(null);
      untracked(() => void this.load());
      untracked(() => void this.loadLive());
    });

    // Keeps the live block current, like the Live tab. Never touches the rest of the page.
    pollWhileVisible(() => this.loadLive(), this.destroyRef);
  }

  /** The parent is worded by the workspace's kind of organization, like the entry in the side menu. */
  protected readonly crumbs = computed<PcBreadcrumb[]>(() => [
    { label: this.orgMode.term('nav.canvassing'), route: '/canvassing' },
    { label: this.detail()?.name ?? 'Turf' },
  ]);

  /** Conversations per door attempted. The field report's rate counts results instead: a door can have several. */
  protected readonly contactRatePct = computed<number>(() => {
    const d = this.detail();
    if (!d || d.attempted <= 0) return 0;
    return Math.round((d.conversations / d.attempted) * 100);
  });

  /**
   * The suggested walking order, shared with the Companion and the printed sheet so no
   * two surfaces can disagree about which door is "3". Stored `walk_order` decides which
   * street comes first; within a street the doors walk up one side and back down the other.
   */
  protected readonly walkDoors = computed<TurfDoor[]>(() => orderForWalk(this.detail()?.doors ?? []));

  /** Household id → its place in the walking order, so pin, table row and sheet agree. */
  protected readonly walkSeq = computed<Map<string, number>>(() => {
    const seq = new Map<string, number>();
    this.walkDoors().forEach((d, i) => seq.set(d.household_id, i + 1));
    return seq;
  });

  protected readonly doors = computed<TurfDoor[]>(() => {
    const all = this.walkDoors();
    const filter = this.activeDoorFilter();
    return filter === 'all' ? all : all.filter((x) => doorResult(x) === filter);
  });

  private readonly doorCounts = computed<Map<DoorResult, number>>(() => {
    const counts = new Map<DoorResult, number>();
    for (const d of this.detail()?.doors ?? []) counts.set(doorResult(d), (counts.get(doorResult(d)) ?? 0) + 1);
    return counts;
  });

  /** The results the filter offers now, in one fixed order. */
  private readonly listedResults = computed<DoorResult[]>(() =>
    DOOR_RESULTS.filter((r) => ALWAYS_LISTED.includes(r) || this.doorCounts().has(r)),
  );

  /** The chosen filter, or all doors when no door has that result any more. */
  protected readonly activeDoorFilter = computed<DoorFilter>(() => {
    const chosen = this.doorFilter();
    return chosen === 'all' || this.listedResults().includes(chosen) ? chosen : 'all';
  });

  /** The door filter row as pill tabs, each badged with its door count. */
  protected readonly doorFilterTabs = computed<PcTabOption[]>(() => [
    { id: 'all', label: 'All doors', badge: this.detail()?.doors.length ?? 0 },
    ...this.listedResults().map((r) => ({
      id: r,
      label: DOOR_RESULT_LABEL[r],
      badge: this.doorCounts().get(r) ?? 0,
    })),
  ]);

  /** Maps a door filter tab id back to its typed filter key. */
  protected selectDoorFilter(id: string): void {
    this.doorFilter.set(DOOR_RESULTS.find((r) => r === id) ?? 'all');
  }

  /**
   * A pin per geocoded door. Doors still to walk carry their walking number so the map
   * and the table can be read together; a walked door has no number to give, and past
   * door 99 the number no longer fits inside a pin.
   */
  protected readonly markers = computed<PcMapMarker[]>(() => {
    const seq = this.walkSeq();
    return (this.detail()?.doors ?? [])
      .filter((d) => d.lat != null && d.lng != null)
      .map((d) => {
        const n = seq.get(d.household_id);
        const label = d.status === 'not_yet' && n != null && n <= MAX_PIN_LABEL ? String(n) : undefined;
        return {
          position: { lat: Number(d.lat), lng: Number(d.lng) },
          variant: DOOR_VARIANT[d.status],
          tooltip: `${n == null ? '' : `${n} · `}${d.address} · ${doorResultLabel(d)}`,
          ...(label === undefined ? {} : { label }),
          id: d.household_id,
        };
      });
  });

  /**
   * One dashed line per street, through the doors still to walk on it.
   *
   * Streets are drawn separately on purpose: the line between two streets would be a
   * road we did not route, and a straight hop across a block is a claim we cannot make.
   * The path is simplified first, so a long straight street is two points rather than forty.
   */
  protected readonly polylines = computed<PcMapPolyline[]>(() => {
    const toWalk = (this.detail()?.doors ?? []).filter((d) => d.status === 'not_yet');
    const lines: PcMapPolyline[] = [];
    for (const group of groupForWalk(toWalk)) {
      const points = group.doors
        .filter((d) => d.lat != null && d.lng != null)
        .map((d) => ({ lat: Number(d.lat), lng: Number(d.lng) }));
      const path = simplifyPath(points);
      if (path.length >= 2) lines.push({ path, variant: 'primary', dashed: true, id: group.key });
    }
    return lines;
  });

  protected readonly polygons = computed<PcMapPolygon[]>(() => {
    const d = this.detail();
    if (!d || d.boundary.length === 0) return [];
    return [{ path: d.boundary, variant: 'neutral', dashed: true, label: d.name, id: d.id }];
  });

  // ---- "On this turf now" (Live) -------------------------------------------

  protected readonly liveNow = computed(() => this.liveData()?.now ?? []);
  protected readonly liveEarlier = computed(() => this.liveData()?.earlier ?? []);

  /** Canvasser dots over the door map — only while somebody is out, only with coordinates. */
  protected readonly liveMarkers = computed<PcMapMarker[]>(() =>
    this.liveNow().flatMap((c) => {
      if (!c.position) return [];
      return [
        {
          position: c.position,
          variant: 'live' as const,
          size: 22,
          label: initialsOf(c.name),
          tooltip: `${c.name} · last position ${liveAgoLabel(c.last_ping_at)}`,
        },
      ];
    }),
  );

  protected readonly livePolylines = computed<PcMapPolyline[]>(() =>
    this.liveNow().flatMap((c) =>
      c.path && c.path.length >= 2 ? [{ path: c.path, variant: 'live' as const, dashed: false }] : [],
    ),
  );

  /** What the door map draws: the doors as always, plus the live layer on top. */
  protected readonly allMarkers = computed<PcMapMarker[]>(() => [...this.markers(), ...this.liveMarkers()]);
  protected readonly allPolylines = computed<PcMapPolyline[]>(() => [...this.polylines(), ...this.livePolylines()]);

  protected liveAgo(iso: string | null): string {
    return liveAgoLabel(iso);
  }

  protected liveTime(iso: string): string {
    return this.dates.format(iso, 'time');
  }

  protected liveDistance(meters: number): string {
    return formatWalkDistance(meters);
  }

  private async loadLive(): Promise<void> {
    // Same admin/owner predicate the campaign link uses; the server refuses editors too.
    if (!this.canOpenCampaign()) return;
    const isCurrent = this.liveGuard.begin();
    try {
      const live = await this.svc.getTurfLive(this.id());
      if (isCurrent()) this.liveData.set(live);
    } catch {
      // Plan-gated or transient — the page simply shows no live block.
      if (isCurrent()) this.liveData.set(null);
    }
  }

  /** Doors that can't be pinned yet — honest about why the map is short of dots. */
  protected readonly ungeocoded = computed<number>(() => {
    const all = this.detail()?.doors ?? [];
    return all.filter((d) => d.lat == null || d.lng == null).length;
  });

  protected tone(status: TurfStatus): PcStatusType {
    return TURF_STATUS_TONE[status];
  }

  protected doorTone(status: DoorStatus): PcStatusType {
    return DOOR_TONE[status];
  }

  /** "Talked · Supporter" — what the last visit to this door recorded. */
  protected lastVisitLabel(door: TurfDoor): string {
    if (!door.last_outcome) return '—';
    const outcome = isKnockOutcome(door.last_outcome) ? KNOCK_OUTCOME_LABELS[door.last_outcome] : door.last_outcome;
    const response = door.last_response ? KNOCK_RESPONSE_LABELS[door.last_response as KnockResponse] : null;
    return response ? `${outcome} · ${response}` : outcome;
  }

  /** `?join=1` opens the dialog once for each turf, not again after the reader closed it. */
  private openJoinFromAddress(): void {
    const id = this.id();
    if (this.joinOpenedFor === id || this.detail()?.id !== id) return;
    this.joinOpenedFor = id;
    this.qrOpen.set(true);
  }
  private joinOpenedFor: string | null = null;

  protected async load(): Promise<void> {
    const isCurrent = this.loadGuard.begin();
    const id = this.id();
    using _ = this._loading.begin();
    this.missing.set(false);
    try {
      const detail = await this.svc.getTurfDetail(id);
      if (!isCurrent()) return;
      this.detail.set(detail);
    } catch (err) {
      if (!isCurrent()) return;
      // A failed reload keeps this turf on screen; another turf must not stand under this address.
      if (this.detail()?.id !== id) this.detail.set(null);
      this.missing.set(getServerErrorCode(err) === 'NOT_FOUND');
      if (!this.missing()) this._loading.fail(loadFailureReason(err));
      // With nothing on screen the page itself says it.
      if (this.detail()) this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh this turf. Try again.'));
    }
  }

  protected async onRosterClosed(): Promise<void> {
    this.rosterOpen.set(false);
    await this.load();
  }

  /**
   * The join link is the same URL the QR encodes (/j/:code, scoped to this turf).
   * Copying it from the header covers the ask that arrives by text or email without
   * opening the QR dialog; when the turf has no live code yet, one is created first,
   * exactly as the QR panel would.
   */
  protected async copyJoinLink(): Promise<void> {
    const d = this.detail();
    if (!d) return;
    this.copyingJoinLink.set(true);
    try {
      const rows = await this.joinCodes.getForCampaign(undefined, d.campaign_id);
      const code =
        pickJoinLink(rows, d.id) ??
        (await this.joinCodes.create({ turf_id: d.id, label: d.name }, undefined, d.campaign_id));
      try {
        await navigator.clipboard.writeText(code.url);
      } catch {
        this.alerts.showError('We couldn’t copy the link. Choose Show join QR to share the code.');
        return;
      }
      this.alerts.showSuccess(
        'Join link copied. Anyone who opens it can sign up for this turf. An admin or owner still has to approve them.',
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t get the join link. Try again.'));
    } finally {
      this.copyingJoinLink.set(false);
    }
  }

  protected cutFromEveryone(d: TurfDetail): boolean {
    return d.mode !== 'delivery' && d.list_name == null && d.target_doors != null;
  }

  protected async refreshFromList(): Promise<void> {
    const detail = this.detail();
    if (!detail) return;
    if (!canRefreshTurf(detail)) return;
    // A delivery turf re-reads the request pool; any other turf its list, or everyone when it has none.
    const isDelivery = detail.mode === 'delivery';
    const listName = detail.list_name ?? EVERYONE;
    const mapMissing = detail.boundary_name != null && detail.boundary_set_id == null;
    const ok = await this.confirm.confirm({
      title: isDelivery ? 'Re-check the request pool?' : `Re-read "${listName}"?`,
      message: isDelivery ? refreshFromPoolExplainer(mapMissing) : refreshFromListExplainer(listName, mapMissing),
      confirmText: 'Refresh doors',
    });
    if (!ok) return;

    using _ = this._loading.begin();
    try {
      const res = await this.svc.refreshFromList(detail.id);
      this.alerts.showSuccess(isDelivery ? poolRefreshResultMessage(res) : refreshResultMessage(listName, res));
      await this.load();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t refresh the turf. Try again.'));
    }
  }

  /**
   * Reloading rather than patching the name in place is deliberate: the breadcrumb trail
   * and the map polygon's label are both driven off `detail()`, so one reload keeps every
   * place the name appears in step with the server's copy of it.
   */
  protected async rename(): Promise<void> {
    const d = this.detail();
    if (!d) return;
    const intent = turfRenameIntent(await this.confirm.prompt(renameTurfPrompt(d.name)), d.name);
    if (intent.kind === 'none') return;
    if (intent.kind === 'invalid') {
      this.alerts.showError(intent.reason);
      return;
    }

    using _ = this._loading.begin();
    try {
      await this.svc.updateTurf(d.id, { name: intent.name });
      this.alerts.showSuccess(renameResultMessage(d.name, intent.name));
      await this.load();
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t rename the turf. Try again.'));
    }
  }

  protected async retire(): Promise<void> {
    const d = this.detail();
    if (!d) return;
    const ok = await this.confirm.confirm(retireTurfQuestion(d.name));
    if (!ok) return;
    try {
      await this.svc.retire(d.id);
      this.alerts.showSuccess('Turf retired.');
      await this.router.navigate(['/canvassing']);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t retire the turf. Try again.'));
    }
  }
}
