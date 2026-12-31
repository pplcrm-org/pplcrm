import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { PUBLISHED_BOUNDARY_ENTRIES } from '@common';
import type { BoundaryFeatureRowType, BoundarySetRowType } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthService } from '../../../../auth/auth-service';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { BoundariesSettingsComponent } from '../boundaries-settings';
import { BoundariesService } from '../services/boundaries-service';
import { BoundariesCatalogViewComponent } from './boundaries-catalog-view';
import { BoundariesDrawNewViewComponent } from './boundaries-draw-new-view';
import { BoundariesMapViewComponent } from './boundaries-map-view';
import { BoundariesUploadViewComponent } from './boundaries-upload-view';

const SET: BoundarySetRowType = {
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
  feature_count: 1,
  editable: true,
  viewable: true,
  created_at: '2026-08-01T00:00:00.000Z',
  updated_at: '2026-08-01T00:00:00.000Z',
};

const FEATURE: BoundaryFeatureRowType = {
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
};

const TRIANGLE = [
  { lat: 45.4, lng: -75.7 },
  { lat: 45.4, lng: -75.6 },
  { lat: 45.5, lng: -75.6 },
];

/** A two-area GeoJSON file, as a city's open-data portal publishes one. */
const WARDS_GEOJSON = JSON.stringify({
  type: 'FeatureCollection',
  features: ['Ward 1', 'Ward 2'].map((name) => ({
    type: 'Feature',
    properties: { WARD_NAME: name },
    geometry: FEATURE.geometry,
  })),
});

/**
 * The page's five views are separate components that read and write state the page owns. These
 * tests render the real page, go to each view, act through that view's own buttons and fields,
 * and check that the action reaches the page: the shared state, the page's one set form, and the
 * view the page shows next.
 */
describe('BoundariesSettingsComponent view components', () => {
  let fixture: ComponentFixture<BoundariesSettingsComponent>;
  let page: BoundariesSettingsComponent;
  /** The signed-in user, with the plan of the workspace. */
  const user = signal<{ role: string; tenant_plan: string; tenant_campaign_addon?: boolean }>({
    role: 'admin',
    tenant_plan: 'movement',
  });
  let alerts: Record<'showError' | 'showSuccess' | 'showWarn', ReturnType<typeof vi.fn>>;
  let boundaries: {
    createDrawnSet: ReturnType<typeof vi.fn>;
    listFeatures: ReturnType<typeof vi.fn>;
    listHouseholdPins: ReturnType<typeof vi.fn>;
    listSets: ReturnType<typeof vi.fn>;
    rematch: ReturnType<typeof vi.fn>;
    uploadOriginalFile: ReturnType<typeof vi.fn>;
    uploadSet: ReturnType<typeof vi.fn>;
    validate: ReturnType<typeof vi.fn>;
  };

  function root(): HTMLElement {
    return fixture.nativeElement;
  }

  /** Presses the first button with exactly this text, then lets what it started finish and re-renders. */
  async function press(text: string): Promise<void> {
    const button = [...root().querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === text);
    if (!button) throw new Error(`No button reads "${text}" on the view that is showing.`);
    button.click();
    await settle();
  }

  /** Types into the text field with this placeholder, the way a person does. */
  function type(placeholder: string, value: string): void {
    const field = root().querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
    if (!field) throw new Error(`No field has the placeholder "${placeholder}" on the view that is showing.`);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  /** Lets every promise the mocked services already resolved run to its end, then re-renders. */
  async function settle(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  /** The component of the view that is showing. Throws when a different view is on screen. */
  function view<T>(viewType: new (...args: never[]) => T): T {
    return fixture.debugElement.query(By.directive(viewType)).componentInstance;
  }

  beforeEach(async () => {
    alerts = { showError: vi.fn(), showSuccess: vi.fn(), showWarn: vi.fn() };
    user.set({ role: 'admin', tenant_plan: 'movement' });
    boundaries = {
      createDrawnSet: vi.fn().mockResolvedValue({ ...SET, id: '2', label: 'Neighbourhoods', feature_count: 0 }),
      listFeatures: vi.fn().mockResolvedValue({ set_id: '1', features: [FEATURE], total: 1, truncated: false }),
      listHouseholdPins: vi
        .fn()
        .mockResolvedValue({ pins: [], clusters: [], totalLocated: 0, inView: 0, bounds: null }),
      listSets: vi.fn().mockResolvedValue([SET]),
      rematch: vi.fn().mockResolvedValue({ queued: true }),
      uploadOriginalFile: vi.fn().mockResolvedValue('99'),
      uploadSet: vi
        .fn()
        .mockResolvedValue({ ...SET, id: '3', label: 'Uploaded wards', source: 'upload', unreadable_count: 0 }),
      validate: vi.fn().mockResolvedValue({
        set_id: '1',
        examined: 120,
        total_geocoded: 120,
        unmatched: 7,
        multiply_matched: 3,
        capped: false,
      }),
    };

    TestBed.configureTestingModule({
      imports: [BoundariesSettingsComponent],
      providers: [
        provideRouter([]),
        { provide: BoundariesService, useValue: boundaries },
        { provide: AlertService, useValue: alerts },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        {
          provide: CampaignContextService,
          useValue: { campaigns: signal([]), ensureLoaded: vi.fn().mockResolvedValue(undefined) },
        },
      ],
    });

    fixture = TestBed.createComponent(BoundariesSettingsComponent);
    page = fixture.componentInstance;
    fixture.detectChanges();
    await settle();
  });

  describe('without boundary maps in the plan', () => {
    const CHANGES = [
      'Add a published map',
      'Upload GeoJSON',
      'Draw a map',
      'Re-match every map',
      'Re-match households',
      'Edit map',
      'Save name',
    ];
    const buttons = (): string[] => [...root().querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
    const offered = (labels: string[]): string[] => labels.filter((label) => buttons().includes(label));
    const planLink = (): HTMLAnchorElement | null => root().querySelector('a[href="/workspace/billing"]');

    it('shows the maps with what is needed and the way to Billing, and offers no change', async () => {
      user.set({ role: 'admin', tenant_plan: 'grassroots' });
      fixture.detectChanges();

      expect(root().textContent).toContain('Boundary maps come with the Movement plan or the Campaign add-on.');
      expect(planLink()).not.toBeNull();
      expect(offered(CHANGES)).toEqual([]);
      expect(offered(['Open the map', 'Delete map'])).toEqual(['Open the map', 'Delete map']);

      await press('Ottawa wards 2022');
      await press('Ward 1212');
      expect(offered(CHANGES)).toEqual([]);
      expect(offered(['Delete area', 'Check again'])).toEqual(['Delete area', 'Check again']);
      expect(planLink()).not.toBeNull();
    });

    it('offers only the import of area names in a workspace that has no map', async () => {
      user.set({ role: 'admin', tenant_plan: 'free' });
      page['state'].sets.set([]);
      fixture.detectChanges();
      expect(offered([...CHANGES, 'Browse published maps'])).toEqual([]);
      expect(root().querySelector('a[href="/imports/new?type=households"]')).not.toBeNull();
    });

    it.each([
      ['Movement', { tenant_plan: 'movement' }],
      ['Grassroots with the Campaign add-on', { tenant_plan: 'grassroots', tenant_campaign_addon: true }],
    ])('control: offers every change on %s', (_label, plan) => {
      user.set({ role: 'admin', ...plan });
      fixture.detectChanges();
      expect(planLink()).toBeNull();
      expect(offered(CHANGES)).toEqual(CHANGES.slice(0, 5));
    });
  });

  it('opens the new-map form when "Draw a map" is pressed in the list view', async () => {
    await press('Draw a map');

    expect(page['mode']()).toBe('draw-new');
    expect(view(BoundariesDrawNewViewComponent)).toBeDefined();
  });

  it('loads a map into the shared state and shows the map view when its name is pressed in the list', async () => {
    await press('Ottawa wards 2022');

    expect(page['mode']()).toBe('map');
    expect(page['state'].activeSetId()).toBe('1');
    expect(page['state'].features()).toEqual([FEATURE]);
    expect(view(BoundariesMapViewComponent)).toBeDefined();
  });

  it('writes the search text typed in the picker to the page, and goes back to the list on "All maps"', async () => {
    // The search box is only offered when the catalog holds something to search.
    if (PUBLISHED_BOUNDARY_ENTRIES.length === 0) return;
    await press('Add a published map');
    expect(page['mode']()).toBe('catalog');

    type('Riding, district, province, state, publisher', 'no map is called this');

    expect(page['state'].catalogSearchPayload().search).toBe('no map is called this');
    expect(view(BoundariesCatalogViewComponent)['catalogRows']()).toEqual([]);

    await press('All maps');
    expect(page['mode']()).toBe('list');
  });

  it('gives the draw view and the upload view the one set form the page built', async () => {
    await press('Draw a map');
    expect(view(BoundariesDrawNewViewComponent).form()).toBe(page['setForm']);

    await press('All maps');
    await press('Upload GeoJSON');
    expect(view(BoundariesUploadViewComponent).form()).toBe(page['setForm']);
    expect(view(BoundariesUploadViewComponent).uploadForm()).toBe(page['uploadForm']);
  });

  it('creates a drawn map from the name typed in the draw view, then opens it with drawing on', async () => {
    await press('Draw a map');
    type('Ottawa wards 2022', 'Neighbourhoods');
    expect(page['state'].setPayload().label).toBe('Neighbourhoods');

    await press('Create map and start drawing');

    expect(boundaries.createDrawnSet).toHaveBeenCalledWith(expect.objectContaining({ label: 'Neighbourhoods' }));
    expect(page['state'].sets().map((set) => set.id)).toEqual(['2', '1']);
    expect(page['mode']()).toBe('map');
    expect(page['state'].activeSetId()).toBe('2');
    expect(page['state'].drawing()).toBe(true);
  });

  // G2-13: the form asked for notes, and nothing kept them.
  it('asks only for what is stored with the map', async () => {
    await press('Draw a map');
    expect(root().textContent).not.toContain('Notes');
    type('Ottawa wards 2022', 'Neighbourhoods');
    await press('Create map and start drawing');
    expect(boundaries.createDrawnSet.mock.calls[0]?.[0]).toEqual({
      label: 'Neighbourhoods',
      jurisdiction: 'other',
      role: 'seat_area',
      region: null,
      chamber: null,
      vintage: null,
    });
  });

  // G4-5: "ON" stayed on a map whose level was changed to one of the United States.
  describe('the province or state of a new map', () => {
    async function choose(label: string, value: string): Promise<void> {
      const field = [...root().querySelectorAll('pc-select')].find((el) => el.textContent?.includes(label));
      const select = field?.querySelector('select');
      if (!select) throw new Error(`No select is called "${label}" on the view that is showing.`);
      select.value = value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    }
    const createdWith = async () => {
      type('Ottawa wards 2022', 'Neighbourhoods');
      await press('Create map and start drawing');
      return boundaries.createDrawnSet.mock.calls[0]?.[0];
    };

    beforeEach(async () => {
      await press('Draw a map');
      await choose('Level of government', 'ca_provincial');
      await choose('Province or state', 'ON');
    });

    it('is stored when it belongs to the chosen level of government', async () => {
      expect(await createdWith()).toMatchObject({ jurisdiction: 'ca_provincial', region: 'ON' });
    });

    it('is left empty after a change to a level of the other country', async () => {
      await choose('Level of government', 'us_local');
      expect(await createdWith()).toMatchObject({ jurisdiction: 'us_local', region: null });
    });
  });

  // G2-12: the card said "No household has coordinates yet" about a map without areas.
  describe('the fit card when nothing was checked', () => {
    const nothingChecked = (total_geocoded: number) =>
      boundaries.validate.mockResolvedValue({
        set_id: '1',
        examined: 0,
        total_geocoded,
        unmatched: 0,
        multiply_matched: 0,
        capped: false,
      });

    it('says that the map has no areas when there are located households', async () => {
      nothingChecked(120);
      await press('Ottawa wards 2022');
      expect(root().textContent).toContain('because this map had no areas. Draw an area, then press Check again.');
      expect(root().textContent).not.toContain('there is nothing to check this map against');
      expect(root().textContent).not.toContain('Every household that has coordinates');
    });

    it('does not ask somebody who may not edit maps to draw', async () => {
      user.set({ role: 'editor', tenant_plan: 'movement' });
      nothingChecked(120);
      await press('Ottawa wards 2022');
      expect(root().textContent).toContain('because this map had no areas.');
      expect(root().textContent).not.toContain('Draw an area');
    });

    it('does not ask to draw on a map that cannot be edited', async () => {
      boundaries.listSets.mockResolvedValue([{ ...SET, source: 'bundled', editable: false }]);
      await page['state'].loadSets();
      nothingChecked(120);
      await press('Ottawa wards 2022');
      expect(root().textContent).toContain('The areas of this map could not be read');
    });

    it('control: says that no household has coordinates when that is so', async () => {
      nothingChecked(0);
      await press('Ottawa wards 2022');
      expect(root().textContent).toContain('there is nothing to check this map against');
    });
  });

  it('refuses to create a drawn map with no name, and stays on the draw view', async () => {
    await press('Draw a map');

    await press('Create map and start drawing');

    expect(boundaries.createDrawnSet).not.toHaveBeenCalled();
    expect(page['mode']()).toBe('draw-new');
  });

  it.each([
    [0, null],
    [1, '1 area was left out because its outline could not be read.'],
    [3, '3 areas were left out because their outlines could not be read.'],
  ])('after an upload that left out %i areas, says so', async (unreadable_count, warning) => {
    boundaries.uploadSet.mockResolvedValue({ ...SET, id: '3', label: 'Uploaded wards', unreadable_count });
    await press('Upload GeoJSON');
    page['state'].chosenFile.set(new File([WARDS_GEOJSON], 'ottawa-wards.geojson'));
    page['state'].inspection.set({ featureCount: 2, areaCount: 2, skippedCount: 0, maxVertices: 5, properties: [] });
    page['state'].uploadPayload.set({ nameProperty: 'WARD_NAME', codeProperty: '' });
    page['state'].setPayload.update((value) => ({ ...value, label: 'Uploaded wards' }));
    await settle();
    await press('Add this map');
    expect(alerts.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Uploaded wards added'));
    if (warning) expect(alerts.showWarn).toHaveBeenCalledWith(expect.stringContaining(warning));
    else expect(alerts.showWarn).not.toHaveBeenCalled();
  });

  it('reads a file chosen in the upload view into the shared draft, then adds the map and opens it', async () => {
    await press('Upload GeoJSON');
    const file = new File([WARDS_GEOJSON], 'ottawa-wards.geojson', { type: 'application/geo+json' });
    // The test browser's File may not read itself as text, so the text is supplied directly.
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(WARDS_GEOJSON) });
    const picker = root().querySelector<HTMLInputElement>('input[type="file"]');
    if (!picker) throw new Error('The upload view has no file field.');
    Object.defineProperty(picker, 'files', { value: [file], configurable: true });

    picker.dispatchEvent(new Event('change'));
    await settle();

    expect(page['state'].chosenFile()).toBe(file);
    expect(page['state'].inspection()?.areaCount).toBe(2);
    expect(page['state'].uploadPayload().nameProperty).toBe('WARD_NAME');
    // The map name is filled in from the file name, in the same set form the draw view uses.
    expect(page['state'].setPayload().label).toBe('ottawa-wards');

    await press('Add this map');

    expect(boundaries.uploadOriginalFile).toHaveBeenCalledWith(file);
    expect(boundaries.uploadSet).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'ottawa-wards', file_id: '99', name_property: 'WARD_NAME' }),
    );
    expect(page['state'].sets().map((set) => set.id)).toEqual(['3', '1']);
    expect(page['mode']()).toBe('map');
  });

  it('clears the upload draft each time the upload view is opened from another view', async () => {
    await press('Upload GeoJSON');
    page['state'].fileError.set('That file is too large.');
    page['state'].uploadPayload.set({ nameProperty: 'WARD_NAME', codeProperty: '' });

    await press('All maps');
    await press('Upload GeoJSON');

    expect(page['state'].fileError()).toBeNull();
    expect(page['state'].uploadPayload()).toEqual({ nameProperty: '', codeProperty: '' });
  });

  it('gives the page the map element of the map view, and takes it back when the map view closes', async () => {
    expect(page['map']()).toBeUndefined();

    await press('Ottawa wards 2022');
    const map = page['map']();
    expect(map).toBeDefined();
    expect(map).toBe(view(BoundariesMapViewComponent)['map']());

    await press('All maps');
    expect(page['map']()).toBeUndefined();
  });

  it('writes drawing mode, a traced shape and a picked area from the map view to the shared state', async () => {
    await press('Ottawa wards 2022');

    await press('Edit map');
    expect(page['state'].drawing()).toBe(true);

    // The first (and only) entry of the side panel's list of areas.
    const area = root().querySelector<HTMLButtonElement>('ul button');
    if (!area) throw new Error('The map view lists no area.');
    area.click();
    await settle();
    expect(page['state'].selectedFeatureId()).toBe('10');

    view(BoundariesMapViewComponent)['onPolygonDrawn'](TRIANGLE);
    fixture.detectChanges();
    expect(page['state'].pendingPath()).toEqual(TRIANGLE);
    expect(page['state'].selectedFeatureId()).toBeNull();
    expect(root().textContent).toContain('Name this area');
  });

  it('re-counts and re-matches the open map from the fit card', async () => {
    await press('Ottawa wards 2022');
    boundaries.validate.mockClear();
    page['state'].validationStale.set(true);
    fixture.detectChanges();
    expect(root().textContent).toContain('Press Check again to refresh these numbers');

    await press('Check again');
    expect(boundaries.validate).toHaveBeenCalledWith('1');
    expect(page['state'].validationStale()).toBe(false);

    await press('Re-match households');
    expect(boundaries.rematch).toHaveBeenCalledWith('1');
  });
});
