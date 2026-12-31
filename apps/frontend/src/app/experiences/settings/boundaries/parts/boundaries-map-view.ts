import { Component, DestroyRef, computed, inject, signal, viewChild } from '@angular/core';
import { form, required } from '@angular/forms/signals';
import type { BoundaryFeatureRowType } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { Input } from '@uxcommon/components/input/input';
import { PC_MAP_DEFAULT_ZOOM, PcMap } from '@uxcommon/components/map/map';
import type {
  PcLatLng,
  PcMapCluster,
  PcMapMarker,
  PcMapPolygon,
  PcMapPolygonEdit,
  PcMapViewport,
} from '@uxcommon/components/map/map-types';
import { Notice } from '@uxcommon/components/notice/notice';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';
import { HelpLink } from '@uxcommon/directives/help-link.directive';

import { getUserErrorMessage } from '../../../../services/api/user-message';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { coversLabel, scopeLabel, sourceLabel } from '../boundaries-settings.helpers';
import type { AreaFormValue } from '../boundaries-settings.model';
import { BoundariesPageState } from '../boundaries-settings.state';
import {
  countRawGeometryVertices,
  geometryOuterRings,
  isTooDetailedToReshape,
  partPolygonId,
  readPartPolygonId,
  ringToPolygonGeometry,
} from '../boundary-geojson';
import { BoundariesService } from '../services/boundaries-service';
import { BoundariesFitCardComponent } from './boundaries-fit-card';

/**
 * Where the map opens when the workspace has nothing on it to frame: no household pins, no areas,
 * no traced shape. The map component's own fallback is latitude 0, longitude 0 (open ocean off
 * West Africa) with wheel zoom off, which strands a first-time drawer. The set's jurisdiction
 * names the country, so the map opens country-wide instead: any city is then a few zooms away.
 */
const EMPTY_MAP_VIEW_CANADA = { center: { lat: 56.1, lng: -106.3 }, zoom: 4 } as const;
const EMPTY_MAP_VIEW_UNITED_STATES = { center: { lat: 39.8, lng: -98.6 }, zoom: 4 } as const;
const EMPTY_MAP_VIEW_WORLD = { center: { lat: 30, lng: 0 }, zoom: 2 } as const;

/**
 * The map view of the boundary map settings page, for one open map: the map itself with the
 * household pins under the areas, the drawing controls, the side panel (name a shape just drawn,
 * rename or delete the selected area, or pick an area from the list), and the card of fit numbers
 * (`BoundariesFitCardComponent`).
 *
 * This view owns the `<pc-map>` element and hands its query to `BoundariesPageState`, so the page
 * can frame the map and answer the keyboard while this view is on screen. It also owns the form
 * that names one area, which nothing else reads.
 *
 * Everything else about the open map (its areas, the households under it, the shape being named,
 * the selection, drawing mode, and the reshapes waiting to be saved) is in `BoundariesPageState`:
 * the page loads it before this view exists and saves or clears it on the way out.
 *
 * The host element carries `space-y-5`, the same class the page's own container has, so the blocks
 * of this view keep the vertical spacing they had as direct children of that container.
 */
@Component({
  selector: 'pc-boundaries-map-view',
  imports: [BoundariesFitCardComponent, Icon, Input, LoadFailed, Notice, PcMap, PcNumberPipe, HelpLink],
  templateUrl: './boundaries-map-view.html',
  host: { class: 'block space-y-5' },
})
export class BoundariesMapViewComponent {
  private readonly alerts = inject(AlertService);
  private readonly boundaries = inject(BoundariesService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly state = inject(BoundariesPageState);

  private readonly map = viewChild(PcMap);

  protected readonly activeSet = this.state.activeSet;
  protected readonly canEdit = this.state.canEdit;
  protected readonly mapsIncluded = this.state.mapsIncluded;
  protected readonly saving = this.state.saving;
  protected readonly features = this.state.features;
  protected readonly featuresLoaded = this.state.featuresLoaded;
  protected readonly featuresFailed = this.state.featuresFailed;
  protected readonly featuresTotal = this.state.featuresTotal;
  protected readonly featuresTruncated = this.state.featuresTruncated;
  protected readonly pinsLoaded = this.state.pinsLoaded;
  protected readonly pinsFailed = this.state.pinsFailed;
  protected readonly pinsRefreshing = this.state.pinsRefreshing;
  protected readonly drawing = this.state.drawing;
  protected readonly pendingPath = this.state.pendingPath;
  protected readonly selectedFeatureId = this.state.selectedFeatureId;
  protected readonly savingShape = this.state.savingShape;

  protected readonly areaPayload = signal<AreaFormValue>({ name: '', code: '' });
  protected readonly areaForm = form(this.areaPayload, (p) => {
    required(p.name, { message: 'Every area needs a name.' });
  });

  constructor() {
    // The page reads the map through the shared state: to apply a frame it asked for before this
    // view existed, and to hand Escape and Enter to the map while a shape is being traced.
    this.state.attachMap(this.map);
    inject(DestroyRef).onDestroy(() => this.state.detachMap(this.map));
  }

  // ── Derived state ─────────────────────────────────────────────────────────────────────────────

  protected readonly selectedFeature = computed<BoundaryFeatureRowType | null>(() => {
    const id = this.selectedFeatureId();
    return this.features().find((feature) => feature.id === id) ?? null;
  });

  protected readonly mapMarkers = computed<PcMapMarker[]>(() =>
    this.state.pins().map((pin) => ({
      position: { lat: pin.lat, lng: pin.lng },
      variant: 'muted' as const,
      tooltip: pin.label,
    })),
  );

  /** The density groups drawn when the view holds too many doors to pin one by one. */
  protected readonly mapClusters = computed<PcMapCluster[]>(() =>
    this.state.clusters().map((cluster) => ({
      position: { lat: cluster.lat, lng: cluster.lng },
      count: cluster.count,
      variant: 'muted' as const,
    })),
  );

  /**
   * The three numbers the caption under the map needs, which are three different things and must
   * never be printed as each other:
   *
   * - `pinsShown` — doors drawn individually right now.
   * - `pinsInView` — located households inside the rectangle on screen, drawn or grouped.
   * - `pinsTotal` — located households in the whole workspace.
   *
   * `showingClusters` is what decides which sentence gets written.
   */
  protected readonly pinsShown = computed(() => this.state.pins().length);
  protected readonly pinsInView = computed(() => this.state.locatedInView());
  protected readonly pinsTotal = computed(() => this.state.locatedHouseholds());
  protected readonly showingClusters = computed(() => this.state.clusters().length > 0);

  /**
   * Every area on the map, one shape per part.
   *
   * A part gets its own id because a feature can have several (an island ward, a ward split by a
   * river) and each is drawn separately. The shape being traced right now is included so it stays
   * visible while it is being named.
   */
  protected readonly mapPolygons = computed<PcMapPolygon[]>(() => {
    const selected = this.selectedFeatureId();
    const polygons: PcMapPolygon[] = [];
    for (const feature of this.features()) {
      // A feature past the reshape threshold renders view-only in edit mode: thousands of handles
      // freeze the tab, and a saved reshape would exceed the server's request-body limit anyway.
      // The side panel says so on the feature itself; see MAX_RESHAPE_VERTICES for the arithmetic.
      const editable = !isTooDetailedToReshape(feature.geometry);
      geometryOuterRings(feature.geometry).forEach((path, partIndex) => {
        polygons.push({
          path,
          id: partPolygonId(feature.id, partIndex),
          label: feature.name,
          variant: feature.id === selected ? 'primary' : 'neutral',
          editable,
        });
      });
    }
    const pending = this.pendingPath();
    // Deliberately id-less: the map grows edit handles only on identified polygons (edits are
    // reported by id), so the not-yet-saved shape renders with no handles rather than with handles
    // whose changes would be silently thrown away on save. Fixing its corners means discarding it
    // and retracing, which the panel's Discard button offers.
    if (pending) polygons.push({ path: pending, variant: 'success', label: 'Not saved yet' });
    return polygons;
  });

  /**
   * The explicit view for a map with nothing on it to frame, read once when the map is built.
   *
   * Null as soon as any content exists, because then `focusEverything` frames it properly. The map
   * component reads `center` only while building, so this decides where a workspace with no
   * coordinates and no areas opens: its own country, rather than the component's latitude 0,
   * longitude 0 fallback in the ocean.
   */
  private readonly emptyMapView = computed(() => {
    if (
      this.state.pins().length > 0 ||
      this.state.clusters().length > 0 ||
      this.features().length > 0 ||
      this.pendingPath()
    ) {
      return null;
    }
    const jurisdiction = this.activeSet()?.jurisdiction ?? '';
    if (jurisdiction.startsWith('ca_')) return EMPTY_MAP_VIEW_CANADA;
    if (jurisdiction.startsWith('us_')) return EMPTY_MAP_VIEW_UNITED_STATES;
    return EMPTY_MAP_VIEW_WORLD;
  });

  protected readonly emptyMapCenter = computed<PcLatLng | null>(() => this.emptyMapView()?.center ?? null);
  protected readonly emptyMapZoom = computed<number>(() => this.emptyMapView()?.zoom ?? PC_MAP_DEFAULT_ZOOM);

  /** The part id the map should highlight. Only the first part of a multi-part area is marked. */
  protected readonly selectedPolygonId = computed<string | null>(() => {
    const id = this.selectedFeatureId();
    return id === null ? null : partPolygonId(id, 0);
  });

  protected readonly draftVertexCount = computed(() => this.map()?.draftVertexCount() ?? 0);
  protected readonly canFinishShape = computed(() => this.map()?.canFinishDrawing() ?? false);

  // ── Labels ────────────────────────────────────────────────────────────────────────────────────

  protected readonly coversLabel = coversLabel;
  protected readonly scopeLabel = scopeLabel;
  protected readonly sourceLabel = sourceLabel;

  /**
   * True when an area is drawn in more than one piece (an island ward, a ward split by a river).
   * Each piece is drawn as its own shape on the map, and each piece can be reshaped on its own;
   * the flag only changes the wording of the side panel's editing hint.
   */
  protected isMultiPart(feature: BoundaryFeatureRowType): boolean {
    return geometryOuterRings(feature.geometry).length > 1;
  }

  /** True when this area holds too many points to reshape on the map. See MAX_RESHAPE_VERTICES. */
  protected tooDetailedToReshape(feature: BoundaryFeatureRowType): boolean {
    return isTooDetailedToReshape(feature.geometry);
  }

  /** How many points an area holds, for the too-detailed-to-reshape note. */
  protected featurePointCount(feature: BoundaryFeatureRowType): number {
    return countRawGeometryVertices(feature.geometry) ?? 0;
  }

  // ── What the shared state does for this view ──────────────────────────────────────────────────

  protected showList(): Promise<void> {
    return this.state.showList();
  }

  protected reloadFeatures(): Promise<void> {
    return this.state.reloadFeatures();
  }

  protected onViewportChanged(viewport: PcMapViewport): void {
    this.state.onViewportChanged(viewport);
  }

  protected onPolygonEdited(edit: PcMapPolygonEdit): void {
    this.state.onPolygonEdited(edit);
  }

  // ── Drawing ───────────────────────────────────────────────────────────────────────────────────

  /**
   * The discard rule, stated once: a FINISHED unsaved shape (traced, closed, waiting for a name)
   * is guarded by a confirm wherever it would be lost, which is here ("Done editing") and in
   * `showList` ("All maps"). A shape still in progress is a few clicks to retrace, so it is
   * discarded without ceremony — by Escape, and by these same actions.
   */
  protected async toggleDrawing(): Promise<void> {
    const next = !this.drawing();
    if (!next && !(await this.state.confirmDiscardPendingShape())) return;
    this.drawing.set(next);
    if (!next) {
      // Leaving edit mode redraws saved shapes from stored geometry, so a reshape still waiting
      // out its idle timer is saved now rather than visually reverting and saving later.
      void this.state.flushShapeEdits();
      this.pendingPath.set(null);
      this.map()?.cancelDrawing();
    }
  }

  protected finishShape(): void {
    this.map()?.finishDrawing();
  }

  protected undoVertex(): void {
    this.map()?.undoLastVertex();
  }

  protected cancelShape(): void {
    this.map()?.cancelDrawing();
    this.pendingPath.set(null);
  }

  protected onPolygonDrawn(path: PcLatLng[]): void {
    this.selectedFeatureId.set(null);
    this.pendingPath.set(path);
    this.areaPayload.set({ name: '', code: '' });
    this.areaForm().reset();
  }

  protected discardPendingShape(): void {
    this.pendingPath.set(null);
  }

  protected async savePendingShape(): Promise<void> {
    this.areaForm().markAsTouched();
    const path = this.pendingPath();
    const setId = this.state.activeSetId();
    if (!path || !setId || this.areaForm().invalid() || this.saving()) return;

    const geometry = ringToPolygonGeometry(path);
    if (!geometry) {
      this.alerts.showError('That shape has fewer than three corners, so it does not enclose an area.');
      return;
    }

    this.saving.set(true);
    try {
      const created = await this.boundaries.addFeature({
        set_id: setId,
        name: this.areaPayload().name.trim(),
        code: this.areaPayload().code.trim() || null,
        geometry,
      });
      // Another map can be open by now, with a shape of its own being traced.
      if (this.pendingPath() === path) this.pendingPath.set(null);
      this.state.addSavedFeature(setId, created);
      this.state.bumpSetFeatureCount(setId, 1);
      this.alerts.showSuccess(`${created.name} saved.`);
      // The fit numbers now describe the map as it was before this area existed. Re-counting them
      // scans every located household against every area, so it waits to be asked; see
      // `validationStale`.
      this.state.markValidationStale(setId);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save that area. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  // ── Selecting, renaming and deleting a saved area ─────────────────────────────────────────────

  /**
   * Pick one area: highlight it, load its name into the panel, and — when the pick came from the
   * list rather than from the map — move the map to it.
   *
   * Moving the map is the whole point of picking from the list. The list is the only way to reach
   * an area on a national map of hundreds of ridings, and highlighting a shape that is a province
   * away from the current view told the reader nothing. Clicking a shape *on* the map does not
   * move it: that area is already in front of them, and re-framing under their own cursor would
   * throw away the view they had chosen.
   */
  protected async selectFeature(featureId: string, focus = true): Promise<void> {
    // Selecting redraws the map, which would throw away a reshape still waiting to be saved. Saving
    // it first is what makes the click do exactly what it looks like it does.
    await this.state.flushShapeEdits();
    this.selectedFeatureId.set(featureId);
    const feature = this.features().find((existing) => existing.id === featureId);
    this.areaPayload.set({ name: feature?.name ?? '', code: feature?.code ?? '' });
    this.areaForm().reset();
    if (focus && feature) this.focusFeature(feature);
  }

  /**
   * Move the map to one area, using the extent the server already computed for it rather than
   * walking its outline: a published riding can hold tens of thousands of points and the two corners
   * frame it exactly as well.
   *
   * Both corners of a multi-part area's extent are included, so an area drawn in several pieces (an
   * island ward, a ward split by a river) frames all of its pieces rather than one of them.
   */
  private focusFeature(feature: BoundaryFeatureRowType): void {
    const [minLng, minLat, maxLng, maxLat] = feature.bbox;
    this.state.frameMapOn([
      { lat: minLat, lng: minLng },
      { lat: maxLat, lng: maxLng },
    ]);
  }

  protected onPolygonSelected(partId: string): void {
    const parsed = readPartPolygonId(partId);
    if (!parsed) return;
    // Picked by clicking the shape itself, so the map stays exactly where the reader put it.
    void this.selectFeature(parsed.featureId, false);
  }

  protected clearSelection(): void {
    this.selectedFeatureId.set(null);
  }

  protected async renameSelected(): Promise<void> {
    this.areaForm().markAsTouched();
    const feature = this.selectedFeature();
    const setId = this.state.activeSetId();
    if (!feature || !setId || this.areaForm().invalid() || this.saving()) return;

    const name = this.areaPayload().name.trim();
    const code = this.areaPayload().code.trim() || null;
    if (name === feature.name && code === feature.code) return;

    this.saving.set(true);
    try {
      const updated = await this.boundaries.updateFeature(feature.id, { name, code });
      this.state.replaceFeature(updated);
      this.alerts.showSuccess(`Renamed to ${updated.name}.`);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t rename that area. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  protected async deleteSelected(): Promise<void> {
    const feature = this.selectedFeature();
    const setId = this.state.activeSetId();
    if (!feature || !setId) return;

    const confirmed = await this.dialogs.confirm({
      title: `Delete ${feature.name}?`,
      message:
        'The area and every household placed in it are removed from this map. Households themselves are untouched. This cannot be undone.',
      variant: 'danger',
      confirmText: 'Delete area',
    });
    if (!confirmed) return;

    try {
      await this.boundaries.deleteFeature(feature.id);
      this.features.update((features) => features.filter((existing) => existing.id !== feature.id));
      if (this.selectedFeatureId() === feature.id) this.selectedFeatureId.set(null);
      this.state.bumpSetFeatureCount(setId, -1);
      this.alerts.showSuccess(`${feature.name} deleted.`);
      this.state.markValidationStale(setId);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t delete that area. Try again.'));
    }
  }

  protected onPolygonDeleted(partId: string): void {
    const parsed = readPartPolygonId(partId);
    if (!parsed) return;
    // Right-clicked on the map, so the area is already in view; moving the map before asking
    // "delete this?" would pull the shape out from under the question.
    void this.selectFeature(parsed.featureId, false).then(() => this.deleteSelected());
  }

  /** "Fit map to everything": frame the whole layer and the workspace's households again. */
  protected fitMap(): void {
    this.state.focusEverything();
  }
}
