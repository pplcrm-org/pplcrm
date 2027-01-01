import { Component, DestroyRef, OnInit, effect, inject, untracked } from '@angular/core';
import { form, required } from '@angular/forms/signals';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { CAMPAIGN_ADDON } from '@common';

import { CampaignContextService } from '../../../services/campaign-context.service';
import { PlanNotice } from '../../../shared/components/plan-notice';
import { emptySetForm, isInteractiveTarget } from './boundaries-settings.helpers';
import { BoundariesPageState } from './boundaries-settings.state';
import { BoundariesCatalogViewComponent } from './parts/boundaries-catalog-view';
import { BoundariesDrawNewViewComponent } from './parts/boundaries-draw-new-view';
import { BoundariesListViewComponent } from './parts/boundaries-list-view';
import { BoundariesMapViewComponent } from './parts/boundaries-map-view';
import { BoundariesUploadViewComponent } from './parts/boundaries-upload-view';

/**
 * Workspace settings → Boundaries.
 *
 * A boundary map says which electoral areas cover which households. A workspace gets one by picking
 * a published map from the catalog, importing the names it already has, uploading a GeoJSON file,
 * or drawing the areas over its own household pins. Those four ways are the whole of it, and the
 * empty state teaches them rather than reporting that something is missing.
 *
 * The empty state and the button row count the ways from `catalogHasEntries` rather than hard-coding
 * four, because the catalog ships as a generated file that can be empty. Do not replace that with a
 * literal — an empty catalog must show three ways and hide the picker, or the page offers a button
 * that leads to an empty list.
 *
 * THE PLAN. Without Movement or the Campaign add-on (`mapsIncluded`) the page says so at the top, and
 * its views leave out every action the server would refuse.
 *
 * THE COST RULE, said here because the page says it to the user too: nothing on this page calls a
 * paid service. Drawing, uploading, reshaping and re-matching re-read coordinates already stored on
 * the household and run a point-in-polygon test on the server. The paid step is geocoding, which
 * turns an address into coordinates, and it happens elsewhere. Users assume the opposite, so the
 * page states it plainly rather than leaving them to guess.
 *
 * This component is the shell around five view components (`parts/`), one per mode. It keeps what
 * belongs to the page as a whole: the first load, the three signal forms (each built once here and
 * handed to the views that bind their fields), the three actions that open a view by resetting its
 * form, the keyboard listener, and saving a waiting reshape when the page is destroyed. State that
 * more than one view reads or writes, and the actions that change view, are in
 * `BoundariesPageState`, which this component provides so the page and its views share one
 * instance.
 */
@Component({
  selector: 'pc-boundaries-settings',
  imports: [
    BoundariesCatalogViewComponent,
    BoundariesDrawNewViewComponent,
    BoundariesListViewComponent,
    BoundariesMapViewComponent,
    BoundariesUploadViewComponent,
    LoadFailed,
    PlanNotice,
  ],
  providers: [BoundariesPageState],
  templateUrl: './boundaries-settings.html',
  host: {
    '(document:keydown)': 'onKeydown($event)',
  },
})
export class BoundariesSettingsComponent implements OnInit {
  private readonly campaignContext = inject(CampaignContextService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly state = inject(BoundariesPageState);

  protected readonly loaded = this.state.loaded;
  protected readonly loadingSets = this.state.loadingSets;
  protected readonly setsFailedReason = this.state.setsFailedReason;
  protected readonly setsFailed = this.state.setsFailed;
  protected readonly mode = this.state.mode;
  protected readonly mapsIncluded = this.state.mapsIncluded;
  protected readonly planHeading = `Boundary maps come with the Movement plan or the ${CAMPAIGN_ADDON.name}.`;

  /** The map component, which is in the map view's template. Undefined when that view is not on screen. */
  private readonly map = this.state.map;

  // ── Forms ─────────────────────────────────────────────────────────────────────────────────────
  //
  // Each form is built once, here. The payload signals they wrap are in the shared state.

  protected readonly setForm = form(this.state.setPayload, (p) => {
    required(p.label, { message: 'Give the map a name your organizers will recognize.' });
    // Only US state legislative maps have a chamber, and the two chambers are two different maps,
    // so leaving it blank there would produce a map nothing can match against.
    required(p.chamber, {
      message: 'A state legislative map covers one chamber. Say which.',
      when: () => this.state.setSpec().usesChamber,
    });
  });

  protected readonly uploadForm = form(this.state.uploadPayload, (p) => {
    required(p.nameProperty, { message: 'Choose which property in the file holds each area name.' });
  });

  protected readonly catalogSearchForm = form(this.state.catalogSearchPayload, () => {
    // No validators: any text is a legitimate search, including text that matches nothing.
  });

  constructor() {
    // The map element comes and goes with map mode. Whenever it appears, apply the frame this page
    // last asked for, so a frame requested while the data was loading is not lost to the race
    // between "the data arrived" and "the map element exists".
    effect(() => {
      const map = this.map();
      const wanted = untracked(() => this.state.wantedFrame);
      if (map && wanted) map.focusOn(wanted);
    });

    this.destroyRef.onDestroy(() => {
      // Leaving the page must not throw away a reshape still waiting out its idle timer: the user
      // saw "Saving shape" and made the change on screen. The save cannot be awaited during
      // destroy, so it is fired; a failure still surfaces through the app-level error toast.
      void this.state.flushShapeEdits();
      // A pan waiting out its own timer, by contrast, is only a fetch for a page nobody is on.
      this.state.cancelViewportRefresh();
    });
  }

  public ngOnInit(): void {
    void this.state.loadSets();
  }

  protected reloadSets(): Promise<void> {
    return this.state.loadSets();
  }

  // ── Unsaved work ──────────────────────────────────────────────────────────────────────────────

  /** A finished shape that has no name yet. Reshaped areas save themselves. */
  public hasUnsavedChanges(): boolean {
    return this.state.pendingPath() !== null;
  }

  /** Ask before leaving with an unnamed shape. True means go ahead. */
  public confirmDiscard(): Promise<boolean> {
    return this.state.confirmDiscardPendingShape();
  }

  /** Remove the unnamed shape, so that a page that stays open does not ask about it again. */
  public discardChanges(): void {
    this.state.pendingPath.set(null);
  }

  // ── Opening a view ────────────────────────────────────────────────────────────────────────────

  protected startDrawNew(): void {
    this.state.setPayload.set(emptySetForm());
    this.setForm().reset();
    this.state.mode.set('draw-new');
  }

  /**
   * Open the published-map picker.
   *
   * The campaign list is loaded on the way in rather than on page load, because it is only used to
   * decide which maps to put first and most visits to this page never open the picker at all.
   * `ensureLoaded` is a no-op when something else already loaded it.
   */
  protected async startCatalog(): Promise<void> {
    this.state.catalogSearchPayload.set({ search: '' });
    this.catalogSearchForm().reset();
    this.state.mode.set('catalog');
    try {
      await this.campaignContext.ensureLoaded();
    } catch {
      // Suggestions are an ordering nicety. Losing them leaves the full catalog listed and usable,
      // so this stays silent rather than putting an error toast in front of a working picker.
    }
  }

  protected startUpload(): void {
    this.state.setPayload.set(emptySetForm());
    this.setForm().reset();
    this.state.uploadPayload.set({ nameProperty: '', codeProperty: '' });
    this.uploadForm().reset();
    this.state.chosenFile.set(null);
    this.state.inspection.set(null);
    this.state.fileError.set(null);
    this.state.mode.set('upload');
  }

  // ── Drawing ───────────────────────────────────────────────────────────────────────────────────

  /**
   * Keyboard support while tracing: Escape throws away the shape in progress (quick to retrace,
   * so no confirm; the confirm in the shared state guards only a finished unsaved shape), Enter
   * closes it once it has three corners. Both map methods report whether they acted, so the key is
   * consumed exactly when it did something. Keys born in form controls and buttons are left alone.
   *
   * Bound on this component, not on the map view, so the listener is attached for the whole life
   * of the page as it always was.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (this.mode() !== 'map' || !this.state.drawing()) return;
    if (isInteractiveTarget(event.target)) return;
    const map = this.map();
    if (!map) return;
    if (event.key === 'Escape') {
      if (map.cancelDrawing()) event.preventDefault();
      return;
    }
    if (event.key === 'Enter') {
      if (map.finishDrawing()) event.preventDefault();
    }
  }
}
