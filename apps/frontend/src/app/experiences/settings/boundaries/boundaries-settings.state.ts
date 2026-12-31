import { DestroyRef, Injectable, type Signal, computed, inject, signal } from '@angular/core';
import {
  BOUNDARY_MAX_SETS_PER_TENANT,
  BOUNDARY_ROLES,
  BOUNDARY_ROLE_LABELS,
  CHAMBERS,
  CHAMBER_LABELS,
  JURISDICTIONS,
  JURISDICTION_IDS,
  PUBLISHED_BOUNDARY_ENTRIES,
  isJurisdictionId,
  regionsForCountry,
} from '@common';
import type {
  BoundaryFeatureRowType,
  BoundaryGeometryType,
  BoundaryHouseholdClusterType,
  BoundaryRole,
  BoundarySetRowType,
  BoundaryValidationType,
  BoundaryViewportType,
  JurisdictionId,
  Region,
} from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import type { PcMap } from '@uxcommon/components/map/map';
import type { PcLatLng, PcMapPolygonEdit, PcMapViewport } from '@uxcommon/components/map/map-types';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { formatNumber } from '@uxcommon/number-text';
import { createRequestGuard } from '@uxcommon/request-guard';

import { AuthService } from '../../../auth/auth-service';
import { workspaceHasFeature } from '../../../auth/workspace-access';
import { getUserErrorMessage, loadFailureReason } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { emptySetForm, isBoundaryRole } from './boundaries-settings.helpers';
import type { BoundariesMode, CatalogSearchValue, SetFormValue, UploadFormValue } from './boundaries-settings.model';
import {
  type GeoJsonInspection,
  countRawGeometryVertices,
  geometryTooLargeToSave,
  readPartPolygonId,
  replaceOuterRing,
} from './boundary-geojson';
import { BoundariesService, type BoundaryHouseholdPin } from './services/boundaries-service';

/**
 * How long the map has to sit still after a pan or zoom before its households are re-read.
 *
 * A drag reports a rest position once, but a reader repositioning themselves does several drags in
 * a row, and each would otherwise be its own round trip. Short enough that following the map feels
 * immediate, long enough that crossing a city costs one request rather than six.
 */
const VIEWPORT_SETTLE_MS = 350;

/**
 * How long a reshaped area sits still before it is saved.
 *
 * Dragging a vertex reports the new shape more than once, and saving redraws the map. Redrawing
 * mid-drag would rebuild the shape under the user's own cursor, so the save waits for the hand to
 * stop. It is not a spinner delay: the panel says "Saving shape" for the whole window.
 */
const SHAPE_SAVE_IDLE_MS = 600;

/**
 * The state of one open boundary map settings page that more than one of its views reads or
 * writes, and the actions that move the page from one view to another.
 *
 * Provided by `BoundariesSettingsComponent` (not at the root), so each open page gets its own
 * instance and the view components under it (`parts/`) inject that same one.
 *
 * Everything about the open map is held here rather than in the map view, for one reason: it is
 * loaded, cleared and saved while the map view is not on screen. `openMap` loads a map's areas and
 * households before the map view exists; `showList` saves reshapes that are still waiting, then
 * clears the map's data, on the way out; the page's destroy handler does the same save. The
 * buffered reshapes and the timer for the map's rest position are held here for the same reason,
 * so the one place that changes view is also the place that flushes, drops or cancels them.
 *
 * The signal forms that wrap `setPayload`, `uploadPayload` and `catalogSearchPayload` are built
 * once by `BoundariesSettingsComponent` and handed to the views that bind their fields.
 */
@Injectable()
export class BoundariesPageState {
  private readonly alerts = inject(AlertService);
  private readonly auth = inject(AuthService);
  private readonly boundaries = inject(BoundariesService);
  private readonly dialogs = inject(ConfirmDialogService);

  private readonly _loading = createLoadingGate();
  public readonly loading = this._loading.visible;

  /** The read of the workspace's maps, apart from the reads about one open map. */
  private readonly setsLoad = createLoadingGate();
  public readonly loaded = this.setsLoad.loaded;
  public readonly setsFailed = this.setsLoad.failed;
  public readonly setsFailedReason = this.setsLoad.failedReason;
  public readonly loadingSets = this.setsLoad.active;

  /**
   * The map component on screen, or undefined when the map view is not showing.
   *
   * The `<pc-map>` element is in the map view's template, so only that view can query it. The map
   * view hands its query over when it is created and takes it back when it is destroyed. Reading
   * `map()` reads that query directly, so it has a value at the same moment a query on the page
   * itself would.
   */
  private readonly mapQuery = signal<Signal<PcMap | undefined> | null>(null);
  public readonly map = computed<PcMap | undefined>(() => this.mapQuery()?.());

  // ── Shared reference data the templates read ──────────────────────────────────────────────────

  public readonly jurisdictionOptions = JURISDICTION_IDS.map((id) => ({
    id,
    label: JURISDICTIONS[id].label,
    description: JURISDICTIONS[id].description,
  }));
  public readonly roleOptions = BOUNDARY_ROLES.map((role) => ({ role, label: BOUNDARY_ROLE_LABELS[role] }));
  public readonly chamberOptions = CHAMBERS.map((chamber) => ({ chamber, label: CHAMBER_LABELS[chamber] }));

  // ── Page state ────────────────────────────────────────────────────────────────────────────────

  public readonly mode = signal<BoundariesMode>('list');
  public readonly sets = signal<BoundarySetRowType[]>([]);
  public readonly activeSetId = signal<string | null>(null);
  public readonly features = signal<BoundaryFeatureRowType[]>([]);
  public readonly featuresLoaded = signal(false);
  /** The areas of the open map could not be read. Cleared whenever they are read again. */
  public readonly featuresFailed = signal(false);
  /** Areas in the open layer, including any the byte budget stopped the server sending. */
  public readonly featuresTotal = signal(0);
  /** True when the map on screen is a prefix of the layer rather than all of it. */
  public readonly featuresTruncated = signal(false);
  public readonly validation = signal<BoundaryValidationType | null>(null);
  public readonly validating = signal(false);
  /**
   * True when an area was added, reshaped or deleted since the numbers below were counted.
   *
   * The check walks every located household against every area of the layer in the API process, so
   * running it after each edit made an editing session pay for that scan over and over. It runs when
   * the map is opened and when the person presses "Check again"; in between, the page says the
   * numbers are out of date rather than silently showing figures for the previous shapes.
   */
  public readonly validationStale = signal(false);
  public readonly saving = signal(false);
  public readonly rematching = signal(false);

  /**
   * What is drawn under the areas right now, for the rectangle the map is showing.
   *
   * Two signals for two different drawings, and only one of them is ever filled: individual doors
   * when few enough are in view, counted groups when too many are. The server decides which, and it
   * decides from the rectangle — see `BoundariesService.listHouseholdPins`. A campaign with
   * thirty-five thousand households gets groups when looking at the whole riding and doors as soon
   * as it zooms into a neighbourhood.
   */
  public readonly pins = signal<BoundaryHouseholdPin[]>([]);
  public readonly clusters = signal<BoundaryHouseholdClusterType[]>([]);
  /** Every located household in the workspace, which is far more than what is drawn. */
  public readonly locatedHouseholds = signal(0);
  /** Located households inside the rectangle on screen. */
  public readonly locatedInView = signal(0);
  /** The extent of every located household — what "fit map to everything" frames. */
  private readonly householdBounds = signal<BoundaryViewportType | null>(null);
  public readonly pinsLoaded = signal(false);
  /** The latest read of the households failed, so a count of 0 means nothing. */
  public readonly pinsFailed = signal(false);
  /** True while a pan or zoom is being answered, so the caption can say the map is catching up. */
  public readonly pinsRefreshing = signal(false);

  /**
   * The rectangle the map last reported, the timer waiting for it to settle, and the sequence number
   * that makes a slow answer for an old rectangle harmless. Without the sequence number, panning
   * twice quickly can land the first response after the second and draw the wrong place.
   */
  private viewportTimer: ReturnType<typeof setTimeout> | null = null;
  private pinRequestSeq = 0;

  /**
   * The last frame this page asked for, held for a map that did not exist yet. See `frameMapOn`.
   * Public because the page component applies it when the map element appears.
   */
  public wantedFrame: PcLatLng[] | null = null;

  /** Requests about the open map. When another map is open by the time one answers, the answer is ignored. */
  private readonly openGuard = createRequestGuard(inject(DestroyRef));
  private readonly featuresGuard = createRequestGuard(inject(DestroyRef));
  private readonly validationGuard = createRequestGuard(inject(DestroyRef));

  /** Drawing mode: map clicks place vertices and saved areas grow draggable handles. */
  public readonly drawing = signal(false);
  /** A shape traced but not yet named. It stays drawn on the map until it is saved or discarded. */
  public readonly pendingPath = signal<PcLatLng[] | null>(null);
  public readonly selectedFeatureId = signal<string | null>(null);
  public readonly savingShape = signal(false);

  /** Reshaped areas waiting for the hand to stop moving. Keyed by the map's own part id. */
  private readonly pendingShapes = new Map<string, PcLatLng[]>();
  private shapeSaveTimer: ReturnType<typeof setTimeout> | null = null;

  // ── The upload draft ──────────────────────────────────────────────────────────────────────────
  //
  // Held here, not in the upload view, because the action that opens the upload view clears it
  // from another view, and a file still being read writes its result here even if the upload view
  // has been left in the meantime.

  public readonly chosenFile = signal<File | null>(null);
  public readonly inspection = signal<GeoJsonInspection | null>(null);
  public readonly fileError = signal<string | null>(null);
  public readonly reading = signal(false);

  // ── Form payloads ─────────────────────────────────────────────────────────────────────────────

  public readonly setPayload = signal<SetFormValue>(emptySetForm());

  /**
   * The jurisdiction chosen right now, so the form shows only the questions that apply to it. A
   * Canadian federal map never sees a chamber selector; an Ohio one never sees a province list.
   */
  public readonly setSpec = computed(() => {
    const chosen = this.setPayload().jurisdiction;
    return JURISDICTIONS[isJurisdictionId(chosen) ? chosen : 'other'];
  });

  public readonly uploadPayload = signal<UploadFormValue>({ nameProperty: '', codeProperty: '' });

  public readonly catalogSearchPayload = signal<CatalogSearchValue>({ search: '' });
  public readonly catalogHasEntries = PUBLISHED_BOUNDARY_ENTRIES.length > 0;

  // ── Derived state ─────────────────────────────────────────────────────────────────────────────

  /** Mutations are admin-or-owner server-side; say so here rather than letting a click fail. */
  public readonly canEdit = computed(() => {
    const role = this.auth.getUserSignal()()?.role;
    return role === 'admin' || role === 'owner';
  });

  /**
   * Whether the plan or the Campaign add-on includes boundary maps. Without them the page shows no way to
   * add, change or match a map. Looking at the maps there are, checking and deleting them stays.
   */
  public readonly mapsIncluded = computed(() => workspaceHasFeature(this.auth.getUserSignal()(), 'boundaryMaps'));

  public readonly atSetLimit = computed(() => this.sets().length >= BOUNDARY_MAX_SETS_PER_TENANT);

  public readonly activeSet = computed<BoundarySetRowType | null>(() => {
    const id = this.activeSetId();
    return this.sets().find((set) => set.id === id) ?? null;
  });

  public readonly setRegionOptions = computed<readonly Region[]>(() => regionsForCountry(this.setSpec().country));

  // ── The map element ───────────────────────────────────────────────────────────────────────────

  /** Called by the map view when it is created: from now on `map()` reads this query. */
  public attachMap(query: Signal<PcMap | undefined>): void {
    this.mapQuery.set(query);
  }

  /** Called by the map view when it is destroyed. A query that is no longer the current one is left alone. */
  public detachMap(query: Signal<PcMap | undefined>): void {
    if (this.mapQuery() === query) this.mapQuery.set(null);
  }

  // ── Loading ───────────────────────────────────────────────────────────────────────────────────

  /** Start one operation on the page's loading gate. The caller must call the returned function when it ends. */
  public beginLoading(): () => void {
    return this._loading.begin();
  }

  public async loadSets(): Promise<void> {
    using _ = this.setsLoad.begin();
    try {
      this.sets.set(await this.boundaries.listSets({ skipErrorHandler: true }));
    } catch (err) {
      this.setsLoad.fail(loadFailureReason(err));
      // Before the first answer the page says so itself, in place of the list.
      if (this.loaded()) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t load your boundary maps. Refresh the page to try again.'),
        );
      }
    }
  }

  private async loadFeatures(setId: string): Promise<void> {
    const isCurrent = this.featuresGuard.begin();
    using _ = this._loading.begin();
    this.featuresFailed.set(false);
    try {
      const result = await this.boundaries.listFeatures(setId, { skipErrorHandler: true });
      if (!isCurrent()) return;
      this.features.set(result.features);
      this.featuresTotal.set(result.total);
      this.featuresTruncated.set(result.truncated);
    } catch (err) {
      if (!isCurrent()) return;
      // With areas on screen a message is enough. Without any, the list of areas says so itself.
      if (this.features().length > 0) {
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t load the areas in this map. Refresh the page to try again.'),
        );
      } else {
        this.featuresFailed.set(true);
      }
    } finally {
      if (isCurrent()) this.featuresLoaded.set(true);
    }
  }

  /** Try again to read the areas of the open map, and frame them once they are there. */
  public async reloadFeatures(): Promise<void> {
    const setId = this.activeSetId();
    if (setId === null) return;
    this.featuresLoaded.set(false);
    await this.loadFeatures(setId);
    if (this.activeSetId() === setId && !this.featuresFailed()) this.focusEverything();
  }

  /**
   * Re-read what belongs under the areas for one rectangle of the world — or, with no rectangle,
   * for the whole workspace, which is how the first load works before the map has framed itself.
   *
   * The sequence number is the point of the bookkeeping here. Panning twice in quick succession
   * starts two requests, and the first can answer last; without the guard the map would settle
   * showing the households of a place the reader has already left.
   */
  private async loadPins(viewport: BoundaryViewportType | null): Promise<void> {
    const seq = ++this.pinRequestSeq;
    if (this.pinsLoaded()) this.pinsRefreshing.set(true);
    try {
      const loaded = await this.boundaries.listHouseholdPins(viewport);
      if (seq !== this.pinRequestSeq) return;
      this.pinsFailed.set(false);
      this.pins.set(loaded.pins);
      this.clusters.set(loaded.clusters);
      this.locatedHouseholds.set(loaded.totalLocated);
      this.locatedInView.set(loaded.inView);
      this.householdBounds.set(loaded.bounds);
    } catch (err) {
      // Missing households do not stop anyone drawing, so this reports and carries on.
      if (seq === this.pinRequestSeq) {
        this.pinsFailed.set(true);
        this.alerts.showError(
          getUserErrorMessage(err, 'We couldn’t load your households for the map. Refresh the page to try again.'),
        );
      }
    } finally {
      if (seq === this.pinRequestSeq) {
        this.pinsLoaded.set(true);
        this.pinsRefreshing.set(false);
      }
    }
  }

  /**
   * The map came to rest somewhere new: re-read the households for the rectangle now on screen,
   * once the panning has stopped.
   *
   * This is deliberately one-directional. The map tells the page where it is; the page never tells
   * the map where to go in reply, or the two would chase each other. Framing happens only where
   * this page decides it should — opening a layer, picking an area, pressing "Fit map".
   */
  public onViewportChanged(viewport: PcMapViewport): void {
    if (this.viewportTimer) clearTimeout(this.viewportTimer);
    this.viewportTimer = setTimeout(() => {
      this.viewportTimer = null;
      void this.loadPins({
        north: viewport.north,
        south: viewport.south,
        east: viewport.east,
        west: viewport.west,
      });
    }, VIEWPORT_SETTLE_MS);
  }

  /**
   * Frame the map on everything this layer is about: every area it holds, the shape being traced,
   * and the extent of the workspace's located households.
   *
   * The household extent comes from the server as its own number rather than from what is drawn.
   * Framing the drawn sample would frame wherever that sample happened to land, which for a
   * workspace past the pin cap is not the workspace.
   */
  public focusEverything(): void {
    const points: PcLatLng[] = [];
    for (const feature of this.features()) {
      const [minLng, minLat, maxLng, maxLat] = feature.bbox;
      points.push({ lat: minLat, lng: minLng }, { lat: maxLat, lng: maxLng });
    }
    const bounds = this.householdBounds();
    if (bounds) {
      points.push({ lat: bounds.south, lng: bounds.west }, { lat: bounds.north, lng: bounds.east });
    }
    const pending = this.pendingPath();
    if (pending) points.push(...pending);
    this.frameMapOn(points);
  }

  /**
   * Ask the map to frame these points, now or as soon as there is a map to ask.
   *
   * The map element is created when the page switches to map mode, but the page asks for a frame
   * the moment its data arrives, and those are two different moments. Holding the request means the
   * frame is applied either way, rather than the map being left wherever it happened to open on
   * whichever load order won the race.
   */
  public frameMapOn(points: PcLatLng[]): void {
    this.wantedFrame = points;
    this.map()?.focusOn(points);
  }

  public async refreshValidation(setId: string): Promise<void> {
    const isCurrent = this.validationGuard.begin();
    this.validating.set(true);
    try {
      const validation = await this.boundaries.validate(setId);
      if (!isCurrent()) return;
      this.validation.set(validation);
      this.validationStale.set(false);
    } catch (err) {
      if (!isCurrent()) return;
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t check this map against your households. Try again.'));
    } finally {
      if (isCurrent()) this.validating.set(false);
    }
  }

  // ── Navigation between modes ──────────────────────────────────────────────────────────────────

  public async showList(): Promise<void> {
    if (!(await this.confirmDiscardPendingShape())) return;
    // A reshape still waiting out its idle timer must be saved before the state it needs
    // (the feature list, the active set id) is cleared, or the visible edit would vanish silently.
    await this.flushShapeEdits();
    this.dropOpenMapRequests();
    this.mode.set('list');
    this.activeSetId.set(null);
    this.features.set([]);
    this.featuresLoaded.set(false);
    this.featuresFailed.set(false);
    this.featuresTotal.set(0);
    this.featuresTruncated.set(false);
    this.validation.set(null);
    this.validationStale.set(false);
    this.drawing.set(false);
    this.pendingPath.set(null);
    this.selectedFeatureId.set(null);
    // A pan the reader made on the way out must not fetch households for a map that is now closed,
    // and the frame it was showing must not be re-applied to whichever layer is opened next.
    this.cancelViewportRefresh();
    this.wantedFrame = null;
  }

  /** Ignore the answers still to come about the map that was open until now. */
  private dropOpenMapRequests(): void {
    this.openGuard.begin();
    this.featuresGuard.begin();
    this.validationGuard.begin();
    this.validating.set(false);
  }

  /** The map on screen changed: the numbers counted for it are out of date. Another map keeps its own. */
  public markValidationStale(setId: string): void {
    if (this.activeSetId() === setId) this.validationStale.set(true);
  }

  /** Forget a pending pan and ignore whatever is already in flight for it. */
  public cancelViewportRefresh(): void {
    if (this.viewportTimer) {
      clearTimeout(this.viewportTimer);
      this.viewportTimer = null;
    }
    this.pinRequestSeq += 1;
    this.pinsRefreshing.set(false);
  }

  public async openMap(set: BoundarySetRowType): Promise<void> {
    this.dropOpenMapRequests();
    const isStillOpen = this.openGuard.begin();
    this.activeSetId.set(set.id);
    this.features.set([]);
    this.featuresLoaded.set(false);
    this.validation.set(null);
    this.validationStale.set(false);
    this.selectedFeatureId.set(null);
    this.pendingPath.set(null);
    this.drawing.set(false);
    this.cancelViewportRefresh();
    // Whatever the previous layer was framed on says nothing about this one.
    this.wantedFrame = null;
    this.mode.set('map');
    // No rectangle on this first read: the map has not framed itself yet, so the answer covers the
    // whole workspace and comes back as density groups when there are too many doors to pin.
    await Promise.all([this.loadFeatures(set.id), this.loadPins(null)]);
    if (!isStillOpen()) return;
    // Frame what was just loaded. Everything after this point moves the map only when asked to.
    this.focusEverything();
    await this.refreshValidation(set.id);
  }

  // ── Creating a map ────────────────────────────────────────────────────────────────────────────

  /** The fields both create paths share, with values that do not apply to this jurisdiction dropped. */
  public setInputFromForm(): {
    label: string;
    jurisdiction: JurisdictionId;
    role: BoundaryRole;
    region: string | null;
    chamber: 'upper' | 'lower' | null;
    vintage: string | null;
  } {
    const value = this.setPayload();
    const spec = this.setSpec();
    // The form keeps the region chosen for the level of government before this one, which may be in another country.
    const region = this.setRegionOptions().find((option) => option.code === value.region);
    const chamber = value.chamber === 'upper' || value.chamber === 'lower' ? value.chamber : null;
    return {
      label: value.label.trim(),
      jurisdiction: spec.id,
      role: isBoundaryRole(value.role) ? value.role : 'seat_area',
      region: region?.code ?? null,
      chamber: spec.usesChamber ? chamber : null,
      vintage: value.vintage.trim() || null,
    };
  }

  // ── Re-matching ───────────────────────────────────────────────────────────────────────────────

  /** Throw away buffered reshapes without saving them. Only for a map that no longer exists. */
  public dropBufferedShapeEdits(): void {
    if (this.shapeSaveTimer) {
      clearTimeout(this.shapeSaveTimer);
      this.shapeSaveTimer = null;
    }
    this.pendingShapes.clear();
    this.savingShape.set(false);
  }

  public async rematch(setId: string | null): Promise<void> {
    if (this.rematching()) return;
    this.rematching.set(true);
    try {
      await this.boundaries.rematch(setId);
      this.alerts.showSuccess(
        'Re-matching queued. It reads coordinates already on file, so it uses none of your address lookups.',
      );
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t start matching your households again. Try again.'));
    } finally {
      this.rematching.set(false);
    }
  }

  // ── Drawing ───────────────────────────────────────────────────────────────────────────────────

  /** Ask before an action that would discard a finished, unsaved shape. True means go ahead. */
  public async confirmDiscardPendingShape(): Promise<boolean> {
    if (!this.pendingPath()) return true;
    return this.dialogs.confirm({
      title: 'Discard the unsaved shape?',
      message: 'Your unsaved shape will be discarded. It has no name yet, so it is not part of this map.',
      variant: 'danger',
      confirmText: 'Discard shape',
      cancelText: 'Keep it',
      emphasizeCancel: true,
    });
  }

  // ── Reshaping a saved area ────────────────────────────────────────────────────────────────────

  /**
   * A vertex moved. Remember the new ring and start the idle timer; see {@link SHAPE_SAVE_IDLE_MS}
   * for why the save waits rather than firing on every reported change.
   */
  public onPolygonEdited(edit: PcMapPolygonEdit): void {
    if (!readPartPolygonId(edit.id)) return;
    this.pendingShapes.set(edit.id, edit.path);
    this.savingShape.set(true);
    if (this.shapeSaveTimer) clearTimeout(this.shapeSaveTimer);
    this.shapeSaveTimer = setTimeout(() => void this.flushShapeEdits(), SHAPE_SAVE_IDLE_MS);
  }

  public async flushShapeEdits(): Promise<void> {
    if (this.shapeSaveTimer) {
      clearTimeout(this.shapeSaveTimer);
      this.shapeSaveTimer = null;
    }
    if (this.pendingShapes.size === 0) {
      this.savingShape.set(false);
      return;
    }

    const edits = [...this.pendingShapes.entries()];
    this.pendingShapes.clear();
    const setId = this.activeSetId();
    // True when a change shown on the map was refused, so the screen no longer matches the server.
    let diverged = false;

    try {
      for (const [partId, path] of edits) {
        const parsed = readPartPolygonId(partId);
        if (!parsed) continue;
        const feature = this.features().find((existing) => existing.id === parsed.featureId);
        if (!feature) continue;
        const geometry: BoundaryGeometryType | null = replaceOuterRing(feature.geometry, parsed.partIndex, path);
        if (!geometry) {
          this.alerts.showError(`${feature.name} needs at least three corners, so that change was not saved.`);
          diverged = true;
          continue;
        }
        if (geometryTooLargeToSave(geometry)) {
          // The server refuses request bodies over 1 MiB; refusing here turns what would come back
          // as a bare HTTP 413 (with the edit lost anyway) into a sentence naming the way forward.
          const points = formatNumber(countRawGeometryVertices(geometry) ?? 0);
          this.alerts.showError(
            `${feature.name} has ${points} points, too detailed to reshape here. Replace it by uploading a corrected file.`,
          );
          diverged = true;
          continue;
        }
        this.replaceFeature(await this.boundaries.updateFeature(feature.id, { geometry }));
        // The saved shape moves households between areas, so the fit numbers on screen are now for
        // the old shape. They are re-counted on request rather than after every drag: the count
        // walks every located household against every area. See `validationStale`.
        if (setId) this.markValidationStale(setId);
      }
      // A refused change would otherwise stay drawn, showing a shape the server never accepted.
      if (diverged && setId && setId === this.activeSetId()) await this.loadFeatures(setId);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save the new shape. Try again.'));
      // The screen and the server have diverged, so re-read rather than leave a shape that is a lie.
      if (setId && setId === this.activeSetId()) await this.loadFeatures(setId);
    } finally {
      this.savingShape.set(false);
    }
  }

  // ── Small mutations of local state ────────────────────────────────────────────────────────────

  public replaceFeature(updated: BoundaryFeatureRowType): void {
    this.features.update((features) => features.map((existing) => (existing.id === updated.id ? updated : existing)));
  }

  /** Show a newly saved area, if the map it belongs to is (still) the open one. */
  public addSavedFeature(setId: string, created: BoundaryFeatureRowType): void {
    if (this.activeSetId() !== setId) return;
    this.features.update((features) => [...features.filter((existing) => existing.id !== created.id), created]);
  }

  public bumpSetFeatureCount(setId: string, delta: number): void {
    this.sets.update((sets) =>
      sets.map((set) => (set.id === setId ? { ...set, feature_count: Math.max(0, set.feature_count + delta) } : set)),
    );
  }
}
