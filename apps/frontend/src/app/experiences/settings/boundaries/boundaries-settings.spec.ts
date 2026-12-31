import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { PUBLISHED_BOUNDARY_ENTRIES } from '@common';
import type { BoundaryFeatureRowType, BoundaryGeometryType, BoundarySetRowType } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { PC_MAP_DEFAULT_ZOOM } from '@uxcommon/components/map/map';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { BoundariesSettingsComponent } from './boundaries-settings';
import { MAX_RESHAPE_VERTICES, partPolygonId } from './boundary-geojson';
import { BoundariesCatalogViewComponent } from './parts/boundaries-catalog-view';
import { BoundariesFitCardComponent } from './parts/boundaries-fit-card';
import { BoundariesListViewComponent } from './parts/boundaries-list-view';
import { BoundariesMapViewComponent } from './parts/boundaries-map-view';
import { BoundariesService } from './services/boundaries-service';

/** A three-corner traced ring, as `polygonDrawn` hands it over. */
const TRIANGLE = [
  { lat: 45.4, lng: -75.7 },
  { lat: 45.4, lng: -75.6 },
  { lat: 45.5, lng: -75.6 },
];

/** A Polygon whose single ring holds `positions` full-precision positions. */
function hugeGeometry(positions: number): BoundaryGeometryType {
  const ring: [number, number][] = Array.from({ length: positions }, () => [-75.12345678901234, 45.98765432109876]);
  return { type: 'Polygon', coordinates: [ring] };
}

function makeSet(overrides: Partial<BoundarySetRowType> = {}): BoundarySetRowType {
  return {
    id: '1',
    slug: 'ottawa-wards-2022',
    label: 'Ottawa wards 2022',
    jurisdiction: 'ca_municipal',
    role: 'seat_area',
    chamber: null,
    region: 'ON',
    vintage: 'City of Ottawa 2022',
    source: 'drawn',
    file_id: null,
    name_property: null,
    code_property: null,
    feature_count: 2,
    editable: true,
    viewable: true,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

/**
 * The envelope `features` returns: the areas plus how many the layer really has.
 *
 * The server stops sending outlines at a byte budget, so a caller must never read the layer's size
 * off the array it was handed. Tests build the envelope through this helper so a change to that
 * shape shows up in one place.
 */
function featureList(features: BoundaryFeatureRowType[], overrides: { total?: number; truncated?: boolean } = {}) {
  return {
    set_id: features[0]?.set_id ?? '1',
    features,
    total: overrides.total ?? features.length,
    truncated: overrides.truncated ?? false,
  };
}

function makeFeature(overrides: Partial<BoundaryFeatureRowType> = {}): BoundaryFeatureRowType {
  return {
    id: '10',
    set_id: '1',
    name: 'Ward 12',
    code: '12',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-75.7, 45.4],
          [-75.6, 45.4],
          [-75.6, 45.5],
          [-75.7, 45.4],
        ],
      ],
    },
    bbox: [-75.7, 45.4, -75.6, 45.5],
    ...overrides,
  };
}

/**
 * What `listHouseholdPins` answers with: individual doors, or counted groups, never both.
 *
 * Built through a helper because the two shapes have to stay mutually exclusive and every number
 * has to stay consistent with them — a test that hand-rolls "pins AND clusters" would be asserting
 * against a state the server cannot produce.
 */
function pinResponse(
  overrides: {
    pins?: { id: string; lat: number; lng: number; label: string }[];
    clusters?: { lat: number; lng: number; count: number }[];
    totalLocated?: number;
    inView?: number;
    bounds?: { north: number; south: number; east: number; west: number } | null;
  } = {},
) {
  const pins = overrides.pins ?? [{ id: '5', lat: 45.42, lng: -75.69, label: '1 Main St' }];
  const clusters = overrides.clusters ?? [];
  const drawn = clusters.reduce((sum, cluster) => sum + cluster.count, pins.length);
  return {
    pins,
    clusters,
    totalLocated: overrides.totalLocated ?? drawn,
    inView: overrides.inView ?? drawn,
    bounds: overrides.bounds ?? (drawn > 0 ? { north: 45.5, south: 45.4, east: -75.6, west: -75.7 } : null),
  };
}

const VALIDATION = {
  set_id: '1',
  examined: 120,
  total_geocoded: 120,
  unmatched: 7,
  multiply_matched: 3,
  capped: false,
};

describe('BoundariesSettingsComponent', () => {
  let fixture: ComponentFixture<BoundariesSettingsComponent>;
  let component: BoundariesSettingsComponent;
  let boundaries: {
    addFeature: ReturnType<typeof vi.fn>;
    addPublishedSet: ReturnType<typeof vi.fn>;
    createDrawnSet: ReturnType<typeof vi.fn>;
    deleteFeature: ReturnType<typeof vi.fn>;
    deleteSet: ReturnType<typeof vi.fn>;
    listFeatures: ReturnType<typeof vi.fn<(id: string) => Promise<unknown>>>;
    listHouseholdPins: ReturnType<typeof vi.fn>;
    listSets: ReturnType<typeof vi.fn>;
    rematch: ReturnType<typeof vi.fn>;
    updateFeature: ReturnType<typeof vi.fn>;
    uploadOriginalFile: ReturnType<typeof vi.fn>;
    uploadSet: ReturnType<typeof vi.fn>;
    validate: ReturnType<typeof vi.fn<(id: string) => Promise<unknown>>>;
  };
  let alerts: { showError: ReturnType<typeof vi.fn>; showSuccess: ReturnType<typeof vi.fn> };
  let dialogs: { confirm: ReturnType<typeof vi.fn> };

  /**
   * Watch what the page asks the map to frame.
   *
   * `<pc-map>` renders its placeholder in tests (no GOOGLE_MAPS_LOADER is provided), so `focusOn` records the
   * request and applies nothing — which is exactly what a test of this page wants to assert: which
   * points it decided to frame, not what Google did with them.
   */
  function watchMapFocus(): ReturnType<typeof vi.spyOn> {
    fixture.detectChanges();
    const map = component['map']();
    if (!map) throw new Error('The map is only on screen in map mode; open a layer first.');
    return vi.spyOn(map, 'focusOn');
  }

  /** The list view's own component. It is on screen only while the page shows the list of maps. */
  function listView(): BoundariesListViewComponent {
    return fixture.debugElement.query(By.directive(BoundariesListViewComponent)).componentInstance;
  }

  /** The published-map picker's own component. It is on screen only while the page shows the picker. */
  function catalogView(): BoundariesCatalogViewComponent {
    return fixture.debugElement.query(By.directive(BoundariesCatalogViewComponent)).componentInstance;
  }

  /** The map view's own component. It is on screen only after a map is opened and the page is re-rendered. */
  function mapView(): BoundariesMapViewComponent {
    return fixture.debugElement.query(By.directive(BoundariesMapViewComponent)).componentInstance;
  }

  /** The fit-numbers card's own component. It is inside the map view, so it is on screen when that is. */
  function fitCard(): BoundariesFitCardComponent {
    return fixture.debugElement.query(By.directive(BoundariesFitCardComponent)).componentInstance;
  }

  async function build(sets: BoundarySetRowType[]): Promise<void> {
    boundaries.listSets.mockResolvedValue(sets);
    fixture = TestBed.createComponent(BoundariesSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    boundaries = {
      addFeature: vi.fn().mockResolvedValue(makeFeature({ id: '11', name: 'Ward 13' })),
      addPublishedSet: vi.fn().mockResolvedValue(makeSet({ id: '4', label: 'Federal ridings', source: 'bundled' })),
      createDrawnSet: vi.fn().mockResolvedValue(makeSet({ id: '2', label: 'Neighbourhoods', feature_count: 0 })),
      deleteFeature: vi.fn().mockResolvedValue(true),
      deleteSet: vi.fn().mockResolvedValue(true),
      listFeatures: vi.fn().mockResolvedValue(featureList([makeFeature()])),
      listHouseholdPins: vi.fn().mockResolvedValue(pinResponse()),
      listSets: vi.fn().mockResolvedValue([]),
      rematch: vi.fn().mockResolvedValue({ queued: true }),
      updateFeature: vi
        .fn()
        .mockImplementation((id: string, data: Record<string, unknown>) =>
          Promise.resolve(makeFeature({ id, ...data })),
        ),
      uploadOriginalFile: vi.fn().mockResolvedValue('99'),
      uploadSet: vi.fn().mockResolvedValue({
        ...makeSet({ id: '3', label: 'Uploaded wards', source: 'upload' }),
        unreadable_count: 0,
      }),
      validate: vi.fn().mockResolvedValue(VALIDATION),
    };
    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    dialogs = { confirm: vi.fn().mockResolvedValue(true) };

    TestBed.configureTestingModule({
      imports: [BoundariesSettingsComponent],
      providers: [
        provideRouter([]),
        { provide: BoundariesService, useValue: boundaries },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: AuthService, useValue: { getUserSignal: () => signal({ role: 'admin', tenant_plan: 'movement' }) } },
      ],
    });
  });

  describe('the empty state teaches instead of reporting a problem', () => {
    beforeEach(async () => {
      await build([]);
    });

    it('names the ways to get a map that this build can actually deliver', () => {
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Import the names you have');
      expect(text).toContain('Upload a published map');
      expect(text).toContain('Draw it yourself');
      // The catalog card appears only when the catalog holds something. Offering "add a published
      // map" over an empty catalog would be a promise nothing behind this page can keep.
      expect(text.includes('Add a published map')).toBe(PUBLISHED_BOUNDARY_ENTRIES.length > 0);
    });

    it('offers one card per way, and no card for a way that does not exist', () => {
      const cards = (fixture.nativeElement as HTMLElement).querySelectorAll('pc-empty-state .pc-panel');
      expect(cards).toHaveLength(PUBLISHED_BOUNDARY_ENTRIES.length > 0 ? 4 : 3);
    });

    it('says plainly that adding and re-matching a map uses no address lookups', () => {
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('use none of your address lookups');
    });

    it('links to each of the three help articles it references', () => {
      const hrefs = [...(fixture.nativeElement as HTMLElement).querySelectorAll('a')].map((a) =>
        a.getAttribute('href'),
      );
      expect(hrefs).toContain('https://pplcrm.com/docs/district-boundaries');
      expect(hrefs).toContain('https://pplcrm.com/docs/drawing-boundaries');
      expect(hrefs).toContain('https://pplcrm.com/docs/importing-districts');
      expect(hrefs).toContain('https://pplcrm.com/docs/geocoding-and-costs');
    });

    it('points at the existing import screen rather than describing it', () => {
      const hrefs = [...(fixture.nativeElement as HTMLElement).querySelectorAll('a')].map((a) =>
        a.getAttribute('href'),
      );
      // The record type matters as much as the screen. Without ?type= the wizard opens on People,
      // which offers no reason to believe it is where area names come from.
      expect(hrefs).toContain('/imports/new?type=households');
    });
  });

  describe('the list of maps', () => {
    it('names each map in the words its own jurisdiction uses', async () => {
      await build([makeSet(), makeSet({ id: '2', jurisdiction: 'us_federal', role: 'subdivision', region: 'OH' })]);
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Ottawa wards 2022');
      // A ca_municipal seat-area map is a set of Wards; a us_federal subdivision map is Precincts.
      expect(text).toContain('Wards');
      expect(text).toContain('Precincts');
    });

    it('shows where a map came from and how many areas it holds', async () => {
      await build([makeSet({ source: 'upload', feature_count: 23 })]);
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Uploaded GeoJSON');
      expect(text).toContain('23');
      expect(text).toContain('City of Ottawa 2022');
    });

    it('deletes a map only through the project confirm dialog', async () => {
      await build([makeSet()]);
      await listView()['deleteSet'](makeSet());
      expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger' }));
      expect(boundaries.deleteSet).toHaveBeenCalledWith('1');
      expect(component['state'].sets()).toHaveLength(0);
    });

    it('does not delete when the dialog is dismissed', async () => {
      dialogs.confirm.mockResolvedValue(false);
      await build([makeSet()]);
      await listView()['deleteSet'](makeSet());
      expect(boundaries.deleteSet).not.toHaveBeenCalled();
    });

    it('stops offering new maps at the workspace limit, and says why', async () => {
      await build(Array.from({ length: 50 }, (_, index) => makeSet({ id: String(index + 1) })));
      expect(component['state'].atSetLimit()).toBe(true);
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('maximum of 50 boundary maps');
    });
  });

  describe('when the maps or their areas cannot be read', () => {
    const page = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

    async function tryAgain(): Promise<void> {
      const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
        (candidate) => candidate.textContent?.trim() === 'Try again',
      );
      button?.click();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('does not claim that there is no map, and reads the maps again on request', async () => {
      boundaries.listSets.mockRejectedValueOnce(new Error('offline'));
      await build([makeSet()]);
      expect(page()).toContain('We couldn’t load your boundary maps.');
      expect(page()).not.toContain('No boundary map yet');
      expect(alerts.showError).not.toHaveBeenCalled();

      await tryAgain();
      expect(page()).toContain('Ottawa wards 2022');
    });

    it('does not claim that an open map has no areas, and reads them again on request', async () => {
      await build([makeSet()]);
      boundaries.listFeatures.mockRejectedValueOnce(new Error('offline'));
      await component['state'].openMap(makeSet());
      fixture.detectChanges();
      expect(page()).toContain('We couldn’t load the areas in this map.');
      expect(page()).not.toContain('This map has no areas yet');

      await tryAgain();
      expect(page()).toContain('Ward 12');
    });

    it('does not claim that no household has coordinates', async () => {
      await build([makeSet()]);
      boundaries.listHouseholdPins.mockRejectedValueOnce(new Error('offline'));
      await component['state'].openMap(makeSet());
      fixture.detectChanges();
      expect(page()).toContain('couldn’t load your households');
      expect(page()).not.toContain('No household has coordinates yet');
    });
  });

  describe('drawing', () => {
    beforeEach(async () => {
      await build([makeSet()]);
      await component['state'].openMap(makeSet());
      fixture.detectChanges();
    });

    it('loads the areas, the household pins and the validation counts on open', () => {
      expect(boundaries.listFeatures.mock.calls.map(([id]) => id)).toEqual(['1']);
      expect(boundaries.listHouseholdPins).toHaveBeenCalled();
      expect(boundaries.validate).toHaveBeenCalledWith('1');
      expect(mapView()['mapMarkers']()).toHaveLength(1);
    });

    it('keeps a traced shape on the map until it is named', () => {
      mapView()['onPolygonDrawn']([
        { lat: 45.4, lng: -75.7 },
        { lat: 45.4, lng: -75.6 },
        { lat: 45.5, lng: -75.6 },
      ]);
      const drawn = mapView()
        ['mapPolygons']()
        .find((polygon) => polygon.label === 'Not saved yet');
      expect(drawn).toBeDefined();
      // Deliberately id-less: the map grows edit handles only on identified polygons, so the
      // unsaved shape shows no handles. Handles here would accept edits that never reach the save.
      expect(drawn?.id).toBeUndefined();
    });

    it('renders a feature past the reshape threshold view-only, and the rest editable', () => {
      component['state'].features.set([
        makeFeature(),
        makeFeature({ id: '20', name: 'Riverside', geometry: hugeGeometry(MAX_RESHAPE_VERTICES + 1) }),
      ]);
      const polygons = mapView()['mapPolygons']();
      expect(polygons.find((polygon) => polygon.id === '10#0')?.editable).toBe(true);
      expect(polygons.find((polygon) => polygon.id === '20#0')?.editable).toBe(false);
    });

    it('saves a traced shape as a closed GeoJSON ring', async () => {
      mapView()['onPolygonDrawn']([
        { lat: 45.4, lng: -75.7 },
        { lat: 45.4, lng: -75.6 },
        { lat: 45.5, lng: -75.6 },
      ]);
      mapView()['areaPayload'].set({ name: 'Ward 13', code: '13' });
      await mapView()['savePendingShape']();

      expect(boundaries.addFeature).toHaveBeenCalledTimes(1);
      const input = boundaries.addFeature.mock.calls[0][0];
      expect(input.set_id).toBe('1');
      expect(input.name).toBe('Ward 13');
      expect(input.geometry.type).toBe('Polygon');
      const ring = input.geometry.coordinates[0];
      expect(ring[0]).toEqual([-75.7, 45.4]);
      expect(ring[ring.length - 1]).toEqual(ring[0]);
      expect(component['state'].pendingPath()).toBeNull();
    });

    it('saves a traced shape once on a double click, and keeps it on the map when the server refuses it', async () => {
      boundaries.addFeature.mockRejectedValue(new Error('This area crosses itself.'));
      mapView()['onPolygonDrawn'](TRIANGLE);
      mapView()['areaPayload'].set({ name: 'Ward 13', code: '13' });
      await Promise.all([mapView()['savePendingShape'](), mapView()['savePendingShape']()]);

      expect(boundaries.addFeature).toHaveBeenCalledTimes(1);
      expect(component['state'].pendingPath()).toEqual(TRIANGLE);
      expect(mapView()['areaPayload']()).toEqual({ name: 'Ward 13', code: '13' });
    });

    it('refuses to name a shape with no name, without a bare failure', async () => {
      mapView()['onPolygonDrawn']([
        { lat: 45.4, lng: -75.7 },
        { lat: 45.4, lng: -75.6 },
        { lat: 45.5, lng: -75.6 },
      ]);
      mapView()['areaPayload'].set({ name: '', code: '' });
      await mapView()['savePendingShape']();
      expect(boundaries.addFeature).not.toHaveBeenCalled();
      expect(mapView()['areaForm']().invalid()).toBe(true);
    });

    it('marks the fit numbers stale after saving an area instead of re-counting', async () => {
      boundaries.validate.mockClear();
      mapView()['onPolygonDrawn']([
        { lat: 45.4, lng: -75.7 },
        { lat: 45.4, lng: -75.6 },
        { lat: 45.5, lng: -75.6 },
      ]);
      mapView()['areaPayload'].set({ name: 'Ward 13', code: '' });
      await mapView()['savePendingShape']();
      expect(boundaries.validate).not.toHaveBeenCalled();
      expect(component['state'].validationStale()).toBe(true);
    });

    it('re-counts the fit numbers on request and clears the stale flag', async () => {
      boundaries.validate.mockClear();
      component['state'].validationStale.set(true);
      await component['state'].refreshValidation('1');
      expect(boundaries.validate).toHaveBeenCalledWith('1');
      expect(component['state'].validationStale()).toBe(false);
    });

    it('reports both quality counts in plain words', () => {
      expect(fitCard()['validationSummary']()).toBe(
        '7 of 120 located households fall in no area, and 3 fall in more than one.',
      );
    });

    it('saves a reshaped area once the hand stops, keeping the other rings', async () => {
      component['state'].onPolygonEdited({
        id: '10#0',
        path: [
          { lat: 45.41, lng: -75.71 },
          { lat: 45.41, lng: -75.61 },
          { lat: 45.51, lng: -75.61 },
        ],
      });
      expect(component['state'].savingShape()).toBe(true);
      // A vertex drag reports more than once; nothing is sent until the edits are flushed.
      expect(boundaries.updateFeature).not.toHaveBeenCalled();

      await mapView()['selectFeature']('10');
      expect(boundaries.updateFeature).toHaveBeenCalledTimes(1);
      const [id, data] = boundaries.updateFeature.mock.calls[0];
      expect(id).toBe('10');
      expect(data.geometry.coordinates[0][0]).toEqual([-75.71, 45.41]);
      expect(component['state'].savingShape()).toBe(false);
    });

    it('saves a buffered reshape before All maps clears the page, instead of dropping it', async () => {
      component['state'].onPolygonEdited({ id: '10#0', path: TRIANGLE });
      await component['state'].showList();
      expect(boundaries.updateFeature).toHaveBeenCalledTimes(1);
      expect(component['mode']()).toBe('list');
      expect(component['state'].savingShape()).toBe(false);
    });

    it('saves a buffered reshape when Done editing turns drawing off', async () => {
      await mapView()['toggleDrawing']();
      component['state'].onPolygonEdited({ id: '10#0', path: TRIANGLE });
      await mapView()['toggleDrawing']();
      expect(component['state'].drawing()).toBe(false);
      expect(boundaries.updateFeature).toHaveBeenCalledTimes(1);
    });

    it('saves a buffered reshape when the page is destroyed rather than dropping it', () => {
      component['state'].onPolygonEdited({ id: '10#0', path: TRIANGLE });
      fixture.destroy();
      // The flush is kicked off synchronously on destroy; the save call has already been made.
      expect(boundaries.updateFeature).toHaveBeenCalledTimes(1);
    });

    it('refuses a reshape the server would bounce, naming the problem instead of a raw 413', async () => {
      // Enough full-precision positions to serialise past the 1 MiB request-body limit.
      const hugePath = Array.from({ length: 40_000 }, () => ({ lat: 45.98765432109876, lng: -75.12345678901234 }));
      component['state'].onPolygonEdited({ id: '10#0', path: hugePath });
      await mapView()['selectFeature']('10');

      expect(boundaries.updateFeature).not.toHaveBeenCalled();
      expect(alerts.showError).toHaveBeenCalledWith(expect.stringContaining('too detailed to reshape'));
      // The refused change must not stay drawn: the areas are re-read from the server.
      expect(boundaries.listFeatures).toHaveBeenCalledTimes(2);
      expect(component['state'].savingShape()).toBe(false);
    });

    it('asks before All maps discards a finished unsaved shape, and keeps it on cancel', async () => {
      mapView()['onPolygonDrawn'](TRIANGLE);
      dialogs.confirm.mockResolvedValue(false);
      await component['state'].showList();
      expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard the unsaved shape?' }));
      expect(component['mode']()).toBe('map');
      expect(component['state'].pendingPath()).not.toBeNull();

      dialogs.confirm.mockResolvedValue(true);
      await component['state'].showList();
      expect(component['mode']()).toBe('list');
      expect(component['state'].pendingPath()).toBeNull();
    });

    it('asks before Done editing discards a finished unsaved shape', async () => {
      await mapView()['toggleDrawing']();
      mapView()['onPolygonDrawn'](TRIANGLE);
      dialogs.confirm.mockResolvedValue(false);
      await mapView()['toggleDrawing']();
      expect(component['state'].drawing()).toBe(true);
      expect(component['state'].pendingPath()).not.toBeNull();
    });

    it('Escape hands the shape in progress to the map to cancel, with no confirm', async () => {
      await mapView()['toggleDrawing']();
      fixture.detectChanges();
      const map = component['map']();
      expect(map).toBeDefined();
      if (!map) return;
      const cancel = vi.spyOn(map, 'cancelDrawing');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(dialogs.confirm).not.toHaveBeenCalled();
    });

    it('Enter asks the map to finish the shape, which refuses under three corners', async () => {
      await mapView()['toggleDrawing']();
      fixture.detectChanges();
      const map = component['map']();
      expect(map).toBeDefined();
      if (!map) return;
      const finish = vi.spyOn(map, 'finishDrawing');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(finish).toHaveBeenCalledTimes(1);
    });

    it('leaves keys alone while typing in a field, and entirely when not drawing', async () => {
      const map = component['map']();
      expect(map).toBeDefined();
      if (!map) return;
      const cancel = vi.spyOn(map, 'cancelDrawing');

      // Drawing off: the keyboard belongs to the page.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(cancel).not.toHaveBeenCalled();

      // Drawing on, but the key was born in a form control: it keeps its own meaning.
      await mapView()['toggleDrawing']();
      const field = document.createElement('input');
      document.body.appendChild(field);
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      field.remove();
      expect(cancel).not.toHaveBeenCalled();
    });

    it('renames the selected area', async () => {
      await mapView()['selectFeature']('10');
      mapView()['areaPayload'].set({ name: 'Ward 12 (west)', code: '12' });
      await mapView()['renameSelected']();
      expect(boundaries.updateFeature).toHaveBeenCalledWith('10', { name: 'Ward 12 (west)', code: '12' });
    });

    it('deletes an area only through the project confirm dialog', async () => {
      await mapView()['selectFeature']('10');
      await mapView()['deleteSelected']();
      expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger' }));
      expect(boundaries.deleteFeature).toHaveBeenCalledWith('10');
      expect(component['state'].features()).toHaveLength(0);
    });

    it('keeps the area when the user says no', async () => {
      dialogs.confirm.mockResolvedValue(false);
      await mapView()['selectFeature']('10');
      await mapView()['deleteSelected']();
      expect(dialogs.confirm).toHaveBeenCalledTimes(1);
      expect(boundaries.deleteFeature).not.toHaveBeenCalled();
      expect(component['state'].features()).toHaveLength(1);
    });

    it('turns drawing on and off without moving the map', () => {
      const focusOn = watchMapFocus();
      expect(component['state'].drawing()).toBe(false);
      return mapView()
        ['toggleDrawing']()
        .then(() => {
          expect(component['state'].drawing()).toBe(true);
          expect(focusOn).not.toHaveBeenCalled();
        });
    });

    it('moves the map to an area picked from the list, framed on that area alone', async () => {
      const focusOn = watchMapFocus();
      // makeFeature's extent: longitudes -75.7 to -75.6, latitudes 45.4 to 45.5.
      await mapView()['selectFeature']('10');
      expect(focusOn).toHaveBeenCalledWith([
        { lat: 45.4, lng: -75.7 },
        { lat: 45.5, lng: -75.6 },
      ]);
    });

    it('leaves the map alone when the same area is picked by clicking its shape', async () => {
      const focusOn = watchMapFocus();
      mapView()['onPolygonSelected'](partPolygonId('10', 0));
      await fixture.whenStable();
      expect(component['state'].selectedFeatureId()).toBe('10');
      expect(focusOn).not.toHaveBeenCalled();
    });

    it('frames the whole layer and the workspace households on "Fit map to everything"', () => {
      const focusOn = watchMapFocus();
      mapView()['fitMap']();
      // The area's two extent corners, then the two corners of the household extent the server
      // reported — not the extent of whatever sample happened to be drawn.
      expect(focusOn).toHaveBeenCalledWith([
        { lat: 45.4, lng: -75.7 },
        { lat: 45.5, lng: -75.6 },
        { lat: 45.4, lng: -75.7 },
        { lat: 45.5, lng: -75.6 },
      ]);
    });
  });

  describe('households at the scale a real campaign has', () => {
    /** A riding-sized workspace: far more doors than a browser can draw, so the server groups them. */
    function crowded() {
      return pinResponse({
        pins: [],
        clusters: [
          { lat: 45.41, lng: -75.69, count: 12_000 },
          { lat: 45.45, lng: -75.62, count: 23_400 },
        ],
        totalLocated: 35_400,
        inView: 35_400,
      });
    }

    it('draws counted groups instead of pins when the view holds too many households', async () => {
      boundaries.listHouseholdPins.mockResolvedValue(crowded());
      const set = makeSet();
      await build([set]);
      await component['state'].openMap(set);
      fixture.detectChanges();

      expect(mapView()['mapMarkers']()).toHaveLength(0);
      expect(mapView()['mapClusters']()).toEqual([
        { position: { lat: 45.41, lng: -75.69 }, count: 12_000, variant: 'muted' },
        { position: { lat: 45.45, lng: -75.62 }, count: 23_400, variant: 'muted' },
      ]);
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('35,400 households are in this view');
    });

    it('re-reads the households for wherever the map came to rest', async () => {
      vi.useFakeTimers();
      try {
        const set = makeSet();
        await build([set]);
        await component['state'].openMap(set);
        boundaries.listHouseholdPins.mockClear();

        component['state'].onViewportChanged({ north: 45.5, south: 45.3, east: -75.6, west: -75.8, zoom: 12 });
        // Nothing goes out while the map is still being moved.
        expect(boundaries.listHouseholdPins).not.toHaveBeenCalled();
        vi.advanceTimersByTime(400);
        expect(boundaries.listHouseholdPins).toHaveBeenCalledWith({
          north: 45.5,
          south: 45.3,
          east: -75.6,
          west: -75.8,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('sends one request for a run of pans, for the place the map actually stopped', async () => {
      vi.useFakeTimers();
      try {
        const set = makeSet();
        await build([set]);
        await component['state'].openMap(set);
        boundaries.listHouseholdPins.mockClear();

        component['state'].onViewportChanged({ north: 46, south: 45, east: -75, west: -76, zoom: 10 });
        vi.advanceTimersByTime(100);
        component['state'].onViewportChanged({ north: 44, south: 43, east: -79, west: -80, zoom: 10 });
        vi.advanceTimersByTime(400);

        expect(boundaries.listHouseholdPins).toHaveBeenCalledTimes(1);
        expect(boundaries.listHouseholdPins).toHaveBeenCalledWith({
          north: 44,
          south: 43,
          east: -79,
          west: -80,
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('asks for the whole workspace on the first read, before the map has framed itself', async () => {
      const set = makeSet();
      await build([set]);
      await component['state'].openMap(set);
      expect(boundaries.listHouseholdPins).toHaveBeenCalledWith(null);
    });
  });

  describe('the published-map picker', () => {
    it('opens without a round trip, because the catalog is compiled in', async () => {
      await build([makeSet()]);
      await component['startCatalog']();
      fixture.detectChanges();
      expect(component['mode']()).toBe('catalog');
    });

    it('says what an empty catalog means and offers the two paths that do work', async () => {
      // This is the state this release ships in: the mechanism is complete, no publisher's file has
      // been converted yet. The picker must say that plainly rather than showing an empty list that
      // reads as a loading failure.
      if (PUBLISHED_BOUNDARY_ENTRIES.length > 0) return;

      await build([makeSet()]);
      await component['startCatalog']();
      fixture.detectChanges();

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('No published maps in this version');
      expect(text).toContain('Upload GeoJSON');
      expect(text).toContain('Draw a map');
      expect(catalogView()['catalogRows']()).toEqual([]);
    });

    it('never offers a map the workspace already holds', async () => {
      // Every published set carries the catalog slug verbatim, which is what makes this comparison
      // work — a second add would be a duplicate the server refuses, not a second copy.
      await build([makeSet({ id: '7', slug: 'ca-fed-2023', source: 'bundled' })]);
      await component['startCatalog']();
      fixture.detectChanges();
      for (const row of catalogView()['catalogRows']()) {
        if (row.entry.slug === 'ca-fed-2023') expect(row.added).toBe(true);
      }
    });

    it('refuses to add when the workspace is already at its map limit', async () => {
      await build(Array.from({ length: 50 }, (_, i) => makeSet({ id: String(i + 1), slug: `map-${i}` })));
      // The add action is on the picker's own component, which exists only while the picker is open.
      await component['startCatalog']();
      fixture.detectChanges();
      await catalogView()['addPublishedMap']({
        entry: {
          slug: 'ca-fed-2023',
          label: 'Canada — federal ridings',
          jurisdiction: 'ca_federal',
          region: null,
          chamber: null,
          role: 'seat_area',
          vintage: '2023 representation order',
          publisher: 'Elections Canada',
          licence: 'Open Government Licence — Canada 2.0',
          attribution: 'Contains information licensed under the Open Government Licence — Canada.',
          sourceUrl: 'https://example.invalid/',
          nameProperty: 'name',
          codeProperty: 'code',
          featureCount: 343,
          bytes: 3_000_000,
          sha256: 'a'.repeat(64),
          supersededBy: null,
        },
        added: false,
        suggested: true,
        size: '2.9 MB',
      });
      expect(boundaries.addPublishedSet).not.toHaveBeenCalled();
      expect(dialogs.confirm).not.toHaveBeenCalled();
    });
  });

  describe('opening a published map', () => {
    // A published map cannot be edited and DOES have shapes. Those were once the same flag, so the
    // list offered no way to open a 124-area riding map and told the user there was no shape in it.
    it('offers the map view for a published map, which has shapes but cannot be edited', async () => {
      const set = makeSet({ id: '1', source: 'bundled', editable: false, viewable: true, feature_count: 124 });
      boundaries.listFeatures.mockResolvedValue(featureList([makeFeature()], { total: 124 }));
      await build([set]);
      fixture.detectChanges();

      const openMap = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(openMap).not.toContain('no shape to open');

      await component['state'].openMap(set);
      fixture.detectChanges();
      // The map opened, and the one thing it must not offer is reshaping someone else's file.
      expect(component['mode']()).toBe('map');
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Edit map');
    });

    it('still says an imported list has no shape, because it genuinely has none', async () => {
      const set = makeSet({ id: '2', source: 'import', editable: false, viewable: false });
      await build([set]);
      fixture.detectChanges();

      expect((fixture.nativeElement as HTMLElement).textContent).toContain('no shape to open');
    });
  });

  describe('a map too large to draw all at once', () => {
    it('says how much of it is on screen instead of reporting the sample as the whole map', async () => {
      const set = makeSet({ id: '1', source: 'bundled', editable: false, feature_count: 343 });
      boundaries.listFeatures.mockResolvedValue(featureList([makeFeature()], { total: 343, truncated: true }));
      await build([set]);
      await component['state'].openMap(set);
      fixture.detectChanges();

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('too large to draw all at once');
      expect(text).toContain('343');
      // The limit is on the screen, not on the matching, and the copy has to say so.
      expect(text).toContain('Every area is still matched against your households');
    });

    it('shows no truncation warning for a map that fits', async () => {
      const set = makeSet();
      await build([set]);
      await component['state'].openMap(set);
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('too large to draw all at once');
    });
  });

  describe('the draw view of an empty workspace', () => {
    async function buildEmpty(set: BoundarySetRowType): Promise<void> {
      boundaries.listFeatures.mockResolvedValue(featureList([]));
      boundaries.listHouseholdPins.mockResolvedValue(pinResponse({ pins: [], totalLocated: 0 }));
      await build([set]);
      await component['state'].openMap(set);
      fixture.detectChanges();
    }

    it('opens a Canadian map country-wide instead of at latitude 0, longitude 0', async () => {
      await buildEmpty(makeSet());
      expect(mapView()['emptyMapCenter']()).toEqual({ lat: 56.1, lng: -106.3 });
      expect(mapView()['emptyMapZoom']()).toBe(4);
    });

    it('opens a United States map on the United States', async () => {
      await buildEmpty(makeSet({ jurisdiction: 'us_federal' }));
      expect(mapView()['emptyMapCenter']()).toEqual({ lat: 39.8, lng: -98.6 });
      expect(mapView()['emptyMapZoom']()).toBe(4);
    });

    it('opens a world view when the jurisdiction names no country', async () => {
      await buildEmpty(makeSet({ jurisdiction: 'other', region: null }));
      expect(mapView()['emptyMapCenter']()).toEqual({ lat: 30, lng: 0 });
      expect(mapView()['emptyMapZoom']()).toBe(2);
    });

    it('hands framing back to the map as soon as there is anything to frame', async () => {
      // Default mocks: one saved area and one household pin.
      await build([makeSet()]);
      await component['state'].openMap(makeSet());
      // The empty-map view is worked out by the map view, which exists once the page is re-rendered.
      fixture.detectChanges();
      expect(mapView()['emptyMapCenter']()).toBeNull();
      expect(mapView()['emptyMapZoom']()).toBe(PC_MAP_DEFAULT_ZOOM);
    });

    it('tells a pinless workspace how to start: zoom to the area, then place corners', async () => {
      await buildEmpty(makeSet());
      await mapView()['toggleDrawing']();
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).textContent).toContain(
        'Zoom to your area, then click to place corners.',
      );
    });
  });

  describe('permissions', () => {
    it('tells a viewer that only an admin or owner can change a map', async () => {
      TestBed.overrideProvider(AuthService, {
        useValue: { getUserSignal: () => signal({ role: 'viewer', tenant_plan: 'movement' }) },
      });
      await build([]);
      expect(component['state'].canEdit()).toBe(false);
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('Only an admin or the workspace owner');
    });

    it.each([
      ['admin', true],
      ['viewer', false],
    ])('a member with the role %s may change or delete a map and its areas: %s', async (role, allowed) => {
      TestBed.overrideProvider(AuthService, {
        useValue: { getUserSignal: () => signal({ role, tenant_plan: 'movement' }) },
      });
      await build([makeSet()]);
      const page = fixture.nativeElement as HTMLElement;
      const usable = (label: string): boolean => {
        const found = [...page.querySelectorAll('button')].find((button) => button.textContent?.trim() === label);
        if (!found) throw new Error(`There is no button ${label}.`);
        return !found.disabled;
      };
      expect([usable('Delete map'), usable('Re-match households')]).toEqual([allowed, allowed]);

      [...page.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Open the map')?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      await mapView()['selectFeature']('10');
      fixture.detectChanges();
      expect([usable('Edit map'), usable('Delete area'), usable('Save name')]).toEqual([allowed, allowed, allowed]);
    });
  });

  // F1:ADM-10, P1:FE-6
  describe('answers that arrive after another map was opened', () => {
    const big = makeSet({ id: '1', label: 'Big' });
    const small = makeSet({ id: '2', label: 'Small' });
    const smallArea = makeFeature({ id: '20', set_id: '2', name: 'Small area' });

    function deferred<T>() {
      let resolve: (value: T) => void = () => undefined;
      let reject: (reason: Error) => void = () => undefined;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    const areaNames = (): string[] => component['state'].features().map((feature) => feature.name);

    it.each(['resolves', 'rejects'])('ignores the areas of the first map when its request %s late', async (outcome) => {
      await build([big, small]);
      const slow = deferred<ReturnType<typeof featureList>>();
      boundaries.listFeatures.mockImplementation((id: string) =>
        id === '1' ? slow.promise : Promise.resolve(featureList([smallArea])),
      );
      const state = component['state'];
      const first = state.openMap(big);
      await state.showList();
      await state.openMap(small);
      expect(areaNames()).toEqual(['Small area']);
      const frame = state.wantedFrame;

      if (outcome === 'resolves')
        slow.resolve(featureList([makeFeature({ name: 'Big area' })], { total: 900, truncated: true }));
      else slow.reject(new Error('offline'));
      await first;
      expect(state.activeSet()?.label).toBe('Small');
      expect(areaNames()).toEqual(['Small area']);
      expect(state.featuresTotal()).toBe(1);
      expect(state.featuresTruncated()).toBe(false);
      expect(state.wantedFrame).toBe(frame);
      expect(alerts.showError).not.toHaveBeenCalled();
      // The closed map is not checked against every household either.
      expect(boundaries.validate.mock.calls).toEqual([['2']]);
    });

    it('does not call the areas of the open map loaded because another request ended', async () => {
      await build([big, small]);
      const slowBig = deferred<ReturnType<typeof featureList>>();
      const slowSmall = deferred<ReturnType<typeof featureList>>();
      boundaries.listFeatures.mockImplementation((id: string) => (id === '1' ? slowBig : slowSmall).promise);
      const state = component['state'];
      const first = state.openMap(big);
      await state.showList();
      const second = state.openMap(small);
      slowBig.resolve(featureList([makeFeature()]));
      await first;
      expect(state.featuresLoaded()).toBe(false);
      slowSmall.resolve(featureList([smallArea]));
      await second;
      expect(state.featuresLoaded()).toBe(true);
    });

    it('does not show the fit numbers of the first map under the second', async () => {
      await build([big, small]);
      const slow = deferred<typeof VALIDATION>();
      boundaries.validate.mockImplementation((id: string) =>
        id === '1' ? slow.promise : Promise.resolve({ ...VALIDATION, set_id: '2', unmatched: 0 }),
      );
      const state = component['state'];
      const first = state.openMap(big);
      await vi.waitFor(() => expect(boundaries.validate).toHaveBeenCalledWith('1'));
      await state.showList();
      expect(state.validating()).toBe(false);
      await state.openMap(small);
      slow.resolve(VALIDATION);
      await first;
      expect(state.validation()?.set_id).toBe('2');
      expect(state.validating()).toBe(false);
    });

    it('does not add an area to the map that was opened while it was being saved', async () => {
      await build([big, small]);
      boundaries.listFeatures.mockImplementation((id: string) =>
        Promise.resolve(featureList(id === '1' ? [makeFeature()] : [smallArea])),
      );
      const state = component['state'];
      await state.openMap(big);
      fixture.detectChanges();
      const saved = deferred<BoundaryFeatureRowType>();
      boundaries.addFeature.mockReturnValue(saved.promise);
      const view = mapView();
      view['onPolygonDrawn'](TRIANGLE);
      view['areaPayload'].set({ name: 'Ward 13', code: '' });
      const saving = view['savePendingShape']();
      await state.showList();
      await state.openMap(small);
      saved.resolve(makeFeature({ id: '11', name: 'Ward 13' }));
      await saving;
      expect(areaNames()).toEqual(['Small area']);
      expect(state.validationStale()).toBe(false);
      expect(state.sets().map((set) => set.feature_count)).toEqual([3, 2]);
    });
  });
});
