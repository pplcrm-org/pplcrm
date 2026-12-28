import { Component, DestroyRef, type OnInit, computed, inject, input, output, signal } from '@angular/core';

import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { Notice } from '@uxcommon/components/notice/notice';
import { countOf } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { SegmentedChoice, type SegmentedOption } from '@uxcommon/components/segmented-choice/segmented-choice';
import { HelpLink } from '@uxcommon/directives/help-link.directive';

import type {
  CanvassUniversePreset,
  TurfDeliveryPurpose,
  TurfMode,
  TurfTravel,
} from '../../../../../../../libs/common/src';
import {
  CANVASS_UNIVERSE_DESCRIPTIONS,
  CANVASS_UNIVERSE_LABELS,
  DEFAULT_NOT_RECENT_DAYS,
  DOORS_PER_TURF_PRESETS,
  MAX_PAGE_SIZE,
  TURF_DELIVERY_PURPOSES,
  TURF_DELIVERY_PURPOSE_LABELS,
  TURF_TRAVEL_LABELS,
  TURF_TRAVEL_MODES,
} from '../../../../../../../libs/common/src';
import { ListsService } from '../../lists/services/lists-service';
import { CanvassingService, type CutPreview, type CutResult } from '../services/canvassing-service';
import { getUserErrorMessage } from '../../../services/api/user-message';

interface UniverseOption {
  id: string;
  name: string;
  count: number;
  is_dynamic: boolean;
}

/** The universe pickers the wizard offers: the named presets, plus "an existing list". */
type UniverseChoice = CanvassUniversePreset | 'list';

/** The mode cards — the three jobs a turf can send volunteers out to do. */
const MODE_CARDS: { mode: TurfMode; label: string; description: string; icon: PcIconNameType }[] = [
  {
    mode: 'canvass',
    label: 'Every door',
    description: 'Knock every door you choose: survey, issues, follow-ups.',
    icon: 'map',
  },
  {
    mode: 'gotv',
    label: 'Get out the vote',
    description: 'Remind identified supporters to vote. Quick taps, not a survey.',
    icon: 'megaphone',
  },
  {
    mode: 'delivery',
    label: 'Sign & flyer delivery',
    description: 'Deliver approved yard-sign and flyer requests. Doors come from the request pool.',
    icon: 'map-pin',
  },
];

/** What a delivery outing carries — decides which pool requests its doors come from. */
const PURPOSE_DESCRIPTIONS: Record<TurfDeliveryPurpose, string> = {
  yard_sign: 'Only doors with an approved yard-sign request.',
  flyer: 'Only doors with an approved flyer request.',
  both: 'Every door with any approved request, so one trip serves both kinds.',
};

// Assumed door-knocking pace for the time estimate helper.
const DOORS_PER_HOUR = 25;
const MIN_PER_HOUR = 60;

@Component({
  selector: 'pc-cut-turfs-dialog',
  imports: [Icon, ModalShell, Notice, PcNumberPipe, HelpLink, SegmentedChoice],
  templateUrl: './cut-turfs-dialog.html',
})
export class CutTurfsDialog implements OnInit {
  private readonly svc = inject(CanvassingService);
  private readonly listsSvc = inject(ListsService);
  private readonly alerts = inject(AlertService);

  /** What was cut, or null when the dialog was closed without cutting. */
  public readonly done = output<CutResult | null>();

  /**
   * Pre-chosen mode card: the wizard opens on step 2 with this mode already picked.
   * The Requests tab's "Cut into outings" passes 'delivery' — the user already said
   * what kind of outing they want, so the wizard starts on the next question.
   */
  public readonly initialMode = input<TurfMode | null>(null);

  private readonly _loading = createLoadingGate();
  protected readonly loading = this._loading.visible;
  protected readonly saving = signal(false);
  protected readonly resolving = signal(false);
  /** The preview on screen is not the one for the size chosen last, so there is nothing to agree to yet. */
  protected readonly previewing = signal(false);
  /** Closed while the turfs were being cut: the page still has to hear how that ended. */
  private closedWhileSaving = false;

  private readonly destroyRef = inject(DestroyRef);
  private readonly previewGuard = createRequestGuard(this.destroyRef);
  private readonly universeGuard = createRequestGuard(this.destroyRef);
  /** A dialog that is gone cannot tell the page anything: emitting then throws. */
  private readonly cutGuard = createRequestGuard(this.destroyRef);

  protected readonly countOf = countOf;
  protected readonly step = signal<1 | 2 | 3>(1);
  protected readonly modeCards = MODE_CARDS;
  protected readonly mode = signal<TurfMode>('canvass');

  /** Step 2 — the named presets shown as cards, in this order. */
  protected readonly presetChoices: readonly CanvassUniversePreset[] = [
    'everyone',
    'supporters',
    'untouched',
    'not_recent',
  ];
  protected readonly presetLabels = CANVASS_UNIVERSE_LABELS;
  protected readonly presetDescriptions = CANVASS_UNIVERSE_DESCRIPTIONS;

  /** Step 2 on a delivery cut — what the volunteers are carrying, not whose doors. */
  protected readonly purposeChoices = TURF_DELIVERY_PURPOSES;
  protected readonly purposeLabels = TURF_DELIVERY_PURPOSE_LABELS;
  protected readonly purposeDescriptions = PURPOSE_DESCRIPTIONS;
  protected readonly deliveryPurpose = signal<TurfDeliveryPurpose>('both');
  protected readonly universeChoice = signal<UniverseChoice | null>(null);
  protected readonly notRecentDays = signal<number>(DEFAULT_NOT_RECENT_DAYS);
  protected readonly universes = signal<UniverseOption[]>([]);
  protected readonly selectedListId = signal<string>('');

  /**
   * What step 2 resolved to: the smart list behind the chosen preset (created
   * or found by the server), the picked existing list, or null for "Everyone"
   * — which is deliberately not a list at all.
   */
  protected readonly resolvedListId = signal<string | null>(null);
  protected readonly resolvedListName = signal<string | null>(null);

  protected readonly presets: SegmentedOption<number>[] = DOORS_PER_TURF_PRESETS.map((n) => ({ id: n, label: `${n}` }));
  protected readonly doorsPerTurf = signal<number>(40);
  protected readonly travelModes: SegmentedOption<TurfTravel>[] = TURF_TRAVEL_MODES.map((id) => ({
    id,
    label: TURF_TRAVEL_LABELS[id],
  }));
  protected readonly travel = signal<TurfTravel>('walk');
  protected readonly preview = signal<CutPreview | null>(null);

  /**
   * Whether the workspace holds any boundary map. `null` means the question has not been answered
   * yet, or the read failed.
   *
   * This flag never decides whether a cut will be bounded — the preview's own `bounded` field,
   * resolved by the server for this cut, decides that. It plays two smaller parts: `false` shows
   * the up-front "no map yet" note (provable: with no boundary set on file, these turfs will
   * certainly be unbounded), and `true` lets an unbounded preview give the reasons why the map the
   * workspace holds is not followed: another office, no area at these doors, or not matched yet.
   */
  protected readonly hasBoundaryMap = signal<boolean | null>(null);

  ngOnInit(): void {
    void this.loadUniverses();
    void this.loadBoundaryState();
    const preset = this.initialMode();
    if (preset != null) this.chooseMode(preset);
  }

  private async loadBoundaryState(): Promise<void> {
    try {
      this.hasBoundaryMap.set(await this.svc.workspaceHasBoundaryMap());
    } catch {
      // A failed read must not put a claim about the workspace on screen. It stays unknown, the
      // note simply does not appear, and nothing about cutting is blocked.
      this.hasBoundaryMap.set(null);
    }
  }

  protected readonly selectedUniverse = computed<UniverseOption | null>(
    () => this.universes().find((u) => u.id === this.selectedListId()) ?? null,
  );

  /** The sentence naming what step 2 chose, shown at the top of step 3. */
  protected readonly universeSummary = computed<string>(() => {
    if (this.mode() === 'delivery') {
      return `${this.purposeLabels[this.deliveryPurpose()]}: doors with an approved request`;
    }
    const choice = this.universeChoice();
    if (choice === 'everyone') return 'Everyone: every located household in the workspace';
    const name = this.resolvedListName();
    return name ? `List: ${name}` : '';
  });

  /** "About 96 minutes per turf at 25 doors an hour." Walking pace — a drive is faster. */
  protected readonly timeHelper = computed<string>(() => {
    const mins = Math.round((this.doorsPerTurf() / DOORS_PER_HOUR) * MIN_PER_HOUR);
    return `About ${mins} minutes per turf at ${DOORS_PER_HOUR} doors an hour on foot.`;
  });

  protected async loadUniverses(): Promise<void> {
    using _ = this._loading.begin();
    try {
      const res = await this.listsSvc.getAllWithCounts({ startRow: 0, endRow: MAX_PAGE_SIZE });
      const rows = Array.isArray(res) ? res : (res.rows ?? []);
      this.universes.set(
        rows.map((r: Record<string, unknown>) => {
          // lists.getAllWithCounts collapses its people_count/household_count
          // aggregates into a single `list_size` before returning (it picks the
          // one matching lists.object) — reading the raw aggregate names here
          // gave every universe a count of 0. Fallbacks cover the raw shape.
          const object = String(r['object'] ?? 'people');
          const rawCount = object === 'people' ? r['people_count'] : r['household_count'];
          const count = Number(r['list_size'] ?? rawCount ?? 0);
          return {
            id: String(r['id']),
            name: String(r['name'] ?? 'List'),
            count,
            is_dynamic: Boolean(r['is_dynamic']),
          };
        }),
      );
    } catch (err) {
      this.alerts.showError(
        getUserErrorMessage(err, 'We couldn’t load your lists. Close this window and open it again.'),
      );
    }
  }

  protected chooseMode(mode: TurfMode): void {
    this.mode.set(mode);
    // Get out the vote is by definition a supporters walk — pre-select the matching universe,
    // still changeable on the next step.
    if (mode === 'gotv' && this.universeChoice() == null) this.universeChoice.set('supporters');
    // Deliveries are usually driven; still changeable on the last step.
    if (mode === 'delivery') this.travel.set('drive');
    this.step.set(2);
  }

  protected choosePurpose(purpose: TurfDeliveryPurpose): void {
    this.deliveryPurpose.set(purpose);
  }

  protected choosePreset(preset: CanvassUniversePreset): void {
    this.dropRunningUniverse();
    this.universeChoice.set(preset);
  }

  protected chooseList(): void {
    this.dropRunningUniverse();
    this.universeChoice.set('list');
  }

  protected onListChange(id: string): void {
    this.dropRunningUniverse();
    this.selectedListId.set(id);
    this.universeChoice.set('list');
  }

  protected setDays(raw: string): void {
    this.dropRunningUniverse();
    const n = Math.floor(Number(raw));
    if (Number.isFinite(n) && n >= 1 && n <= 365) this.notRecentDays.set(n);
  }

  /** Step 2 → 3: turn the chosen universe into a list id (or null for Everyone). */
  protected async continueToSize(): Promise<void> {
    if (this.mode() === 'delivery') {
      // The pool is the universe of a delivery cut — no list to resolve.
      this.resolvedListId.set(null);
      this.resolvedListName.set(null);
      this.step.set(3);
      await this.refreshPreview();
      return;
    }
    const choice = this.universeChoice();
    if (choice == null) return;
    if (choice === 'list' && !this.selectedListId()) return;

    const isCurrent = this.universeGuard.begin();
    this.resolving.set(true);
    try {
      if (choice === 'everyone') {
        this.resolvedListId.set(null);
        this.resolvedListName.set(null);
      } else if (choice === 'list') {
        this.resolvedListId.set(this.selectedListId());
        this.resolvedListName.set(this.selectedUniverse()?.name ?? null);
      } else {
        const res = await this.svc.ensureUniverseList({
          preset: choice,
          days: choice === 'not_recent' ? this.notRecentDays() : undefined,
        });
        if (!isCurrent()) return;
        this.resolvedListId.set(res.list_id);
        this.resolvedListName.set(res.name);
      }
      this.step.set(3);
      await this.refreshPreview();
    } catch (err) {
      if (!isCurrent()) return;
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t find the doors for that choice. Try again.'));
    } finally {
      if (isCurrent()) this.resolving.set(false);
    }
  }

  /** The reader went back or chose other doors: the doors being worked out are not wanted any more. */
  private dropRunningUniverse(): void {
    this.universeGuard.begin();
    this.resolving.set(false);
  }

  protected back(): void {
    if (this.saving()) return;
    this.dropRunningUniverse();
    const s = this.step();
    if (s === 3) {
      this.previewGuard.begin();
      this.previewing.set(false);
      this.preview.set(null);
      this.step.set(2);
    } else if (s === 2) {
      this.step.set(1);
    }
  }

  protected setDoors(n: number): void {
    this.doorsPerTurf.set(n);
    void this.refreshPreview();
  }

  protected async refreshPreview(): Promise<void> {
    const isCurrent = this.previewGuard.begin();
    using _ = this._loading.begin();
    this.previewing.set(true);
    try {
      const preview = await this.svc.previewCut({
        list_id: this.resolvedListId(),
        doors_per_turf: this.doorsPerTurf(),
        mode: this.mode(),
        ...(this.mode() === 'delivery' ? { delivery_purpose: this.deliveryPurpose() } : {}),
      });
      if (isCurrent()) this.preview.set(preview);
    } catch (err) {
      if (!isCurrent()) return;
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t preview the turfs. Try again.'));
      this.preview.set(null);
    } finally {
      if (isCurrent()) this.previewing.set(false);
    }
  }

  protected async cut(): Promise<void> {
    const isOnPage = this.cutGuard.begin();
    this.saving.set(true);
    try {
      const res = await this.svc.cutTurfs({
        list_id: this.resolvedListId(),
        doors_per_turf: this.doorsPerTurf(),
        mode: this.mode(),
        travel: this.travel(),
        ...(this.mode() === 'delivery' ? { delivery_purpose: this.deliveryPurpose() } : {}),
      });
      if (isOnPage()) this.done.emit(res);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t cut the turfs. Try again.'));
      if (this.closedWhileSaving && isOnPage()) this.done.emit(null);
    } finally {
      this.saving.set(false);
    }
  }

  protected cancel(): void {
    // The server goes on cutting. `cut` tells the page the result, so the new turfs show up there.
    if (this.saving()) {
      this.closedWhileSaving = true;
      return;
    }
    this.done.emit(null);
  }
}
