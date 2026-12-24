import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import type { CellParams } from '@frontend/shared/components/datagrid/grid-defaults';
import { HouseholdsGrid } from './households-grid';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { PartialBulkError } from '../../../services/api/api-error';
import { HouseholdsService } from '../services/households-service';
import { PersonsService } from '../../persons/services/persons-service';
import { CompaniesService } from '../../companies/services/companies-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { AreaColumnsService } from '../../../services/area-columns.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DATA_GRID_CONFIG } from '@frontend/shared/components/datagrid/datagrid.tokens';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HOUSEHOLD_FILTER_FIELDS, gridFilterFieldNames } from '@common';

class MockHouseholdsService {
  deleteMany = vi.fn().mockResolvedValue(true);
  getAll = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  count = vi.fn().mockResolvedValue(0);
  countDistinctAreas = vi.fn().mockResolvedValue(0);
  abort = vi.fn();
  refreshCount = signal(0);
}

/**
 * The grid names its electoral column with the active campaign's own word, so it needs the
 * campaign context. 'Ward' here stands for a municipal campaign; a federal one would say 'Riding'.
 */
const mockCampaignContext = {
  ensureLoaded: vi.fn().mockResolvedValue(undefined),
  activeCampaignId: () => 'c1',
  activeCampaign: () => ({ id: 'c1', name: 'Office' }),
  isArchivedContext: () => false,
  seatLabel: () => 'Ward',
  seatLabelPlural: () => 'Wards',
  subdivisionLabel: () => 'Poll',
  subdivisionLabelPlural: () => 'Polls',
  /** The areas this campaign represents, deciding whether the territory column is shown at all. */
  activeSeatAreaNames: () => ['Ward 4'],
  /** Always the level's own word, plural once the seat is made of several areas. */
  seatTerritoryLabel: () => 'In your ward',
};

/**
 * The workspace's boundary maps, as the grid asks for them. Two here: the ward map the campaign
 * contests (already the `electoral_area` column, so it must not get a second one) and a polling
 * division map, which gets a column of its own. Every per-map column starts hidden.
 */
const mockAreaColumns = {
  list: vi.fn().mockResolvedValue([
    { set_id: '1', field: 'area_set_1', label: 'Wards', role: 'seat_area', is_seat_set: true },
    { set_id: '2', field: 'area_set_2', label: 'Polling divisions', role: 'subdivision', is_seat_set: false },
  ]),
};

/**
 * Settle the two-step column build: the campaign context answers, then the boundary-map read does.
 * `whenStable` drains one continuation, so a second pass is what makes the per-map columns and
 * `columnsReady` observable here.
 */
async function settleColumns(fixture: ComponentFixture<HouseholdsGrid>): Promise<void> {
  fixture.detectChanges();
  await fixture.whenStable();
  await fixture.whenStable();
  fixture.detectChanges();
}

describe('HouseholdsGrid', () => {
  let component: HouseholdsGrid;
  let fixture: ComponentFixture<HouseholdsGrid>;

  let mockPersonsSvc: any;
  let mockDialogSvc: any;
  let mockAlertSvc: any;
  let mockHouseholdsSvc: any;
  let mockTagOptionsSvc: any;

  beforeEach(async () => {
    mockPersonsSvc = {
      getIdsInHouseholds: vi.fn().mockResolvedValue([
        { id: 'person1', household_id: '4081' },
        { id: 'person2', household_id: '4081' },
      ]),
      deleteMany: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
      // pc-grain-tabs calls count() on all three grain services
      count: vi.fn().mockResolvedValue(0),
    };

    mockDialogSvc = {
      choose: vi.fn(),
    };

    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };

    mockHouseholdsSvc = new MockHouseholdsService();

    mockTagOptionsSvc = {
      getTagNames: vi.fn().mockResolvedValue(['tag1', 'tag2']),
    };

    await TestBed.configureTestingModule({
      imports: [HouseholdsGrid],
      providers: [
        provideRouter([]),
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: HouseholdsService, useValue: mockHouseholdsSvc },
        {
          provide: CompaniesService,
          useValue: {
            count: () => Promise.resolve(0),
            countWithCompany: () => Promise.resolve(0),
            triggerRefresh: vi.fn(),
          },
        },
        {
          provide: DATA_GRID_CONFIG,
          useValue: {
            recordKind: 'households',
            messages: { loadFailed: 'Failed to load', noDeletePermission: 'No permission' },
          },
        },
        { provide: AbstractAPIService, useValue: mockHouseholdsSvc },
        { provide: TagOptionsService, useValue: mockTagOptionsSvc },
        { provide: CampaignContextService, useValue: mockCampaignContext },
        { provide: AreaColumnsService, useValue: mockAreaColumns },
      ],
    })
      .overrideComponent(HouseholdsGrid, {
        set: {
          providers: [{ provide: AbstractAPIService, useValue: mockHouseholdsSvc }],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(HouseholdsGrid);
    component = fixture.componentInstance;
  });

  it('should create and initialize columns', () => {
    expect(component).toBeTruthy();
    expect(component['col']).toBeDefined();
  });

  // UX-02: on a list's page these acted on the records themselves, not on the list.
  describe('on the page of a list', () => {
    const actionsOf = async (staticListName: string | null) => {
      fixture.componentRef.setInput('inline', true);
      fixture.componentRef.setInput('listId', '5');
      fixture.componentRef.setInput('staticListName', staticListName);
      await settleColumns(fixture);
      const grid = component['grid']();
      return {
        added: grid?.bulkActions().map((action) => action.label),
        canClone: grid?.addRoute() != null,
        canDelete: grid?.disableDelete() === false,
        canMerge: grid?.disableMerge() === false,
      };
    };

    it('offers to remove members of a static list, and not to delete, merge or clone them', async () => {
      expect(await actionsOf('Door knockers')).toEqual({
        added: ['Remove from list'],
        canClone: false,
        canDelete: false,
        canMerge: false,
      });
    });

    it('offers none of these for a smart list', async () => {
      expect(await actionsOf(null)).toEqual({ added: [], canClone: false, canDelete: false, canMerge: false });
    });
  });

  it('offers to add the selected records to a list on its own page', async () => {
    await settleColumns(fixture);
    const grid = component['grid']();
    expect(grid?.bulkActions().map((action) => action.label)).toEqual(['Add to list']);
    expect(grid?.disableDelete()).toBe(false);
  });

  it('replaces the three fixed geography columns with the electoral-area pair', () => {
    const fields = component['col'].map((c) => c.field);
    expect(fields).toContain('electoral_area');
    expect(fields).toContain('any_electoral_area');
    // The old columns each held one answer, so a household in a riding and a ward lost one.
    expect(fields).not.toContain('district');
    expect(fields).not.toContain('precinct');
    expect(fields).not.toContain('ward');
  });

  it('heads the territory column with this level of government’s own word, not the area name', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    const col = component['col'].find((c) => c.field === 'seat_status');
    expect(col?.headerName).toBe('In your ward');
    // Hidden by default: the District column beside it names the ward outright, which answers the
    // same question and also says which other ward a door outside yours is in.
    expect(col?.hide).toBe(true);
  });

  it('drops the territory column for an at-large office, which represents no single area', async () => {
    // A mayoral campaign runs city-wide. Every ward matters to it, so singling one out is wrong,
    // and an always-empty column in the chooser is worse than no column.
    mockCampaignContext.activeSeatAreaNames = () => [];
    try {
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component['col'].find((c) => c.field === 'seat_status')).toBeUndefined();
    } finally {
      mockCampaignContext.activeSeatAreaNames = () => ['Ward 4'];
    }
  });

  it('gives every boundary map its own column, except the one the campaign contests', async () => {
    await settleColumns(fixture);
    const fields = component['col'].map((c) => c.field);
    // The ward map IS the campaign's seat map, already shown as `electoral_area` under the word
    // "Ward" — a second column of the same area names would just repeat it.
    expect(fields).not.toContain('area_set_1');
    // The polling-division map is a different map, so it gets a column of its own, headed with the
    // map's own name and hidden by default, like every other per-map column.
    const polls = component['col'].find((c) => c.field === 'area_set_2');
    expect(polls?.headerName).toBe('Polling divisions');
    expect(polls?.hide).toBe(true);
  });

  it('shows only the District column once the workspace holds a boundary map', async () => {
    await settleColumns(fixture);
    // "District" lists every area a door falls in, so it is the one electoral column on screen.
    const anyCol = component['col'].find((c) => c.field === 'any_electoral_area');
    expect(anyCol?.headerName).toBe('District');
    expect(anyCol?.hide).toBe(false);
    // The campaign's own map repeats part of that same answer, so it waits in the column chooser.
    expect(component['col'].find((c) => c.field === 'electoral_area')?.hide).toBe(true);
  });

  it('removes the seat column when the only map is the seat map — it could only repeat District', async () => {
    mockAreaColumns.list.mockResolvedValueOnce([
      { set_id: '1', field: 'area_set_1', label: 'Wards', role: 'seat_area', is_seat_set: true },
    ]);
    await settleColumns(fixture);
    // Every demo workspace opens in this state (one sample map), and the two columns would show
    // the same value in every row — one under "Ward", one under "District".
    expect(component['col'].find((c) => c.field === 'electoral_area')).toBeUndefined();
    expect(component['col'].find((c) => c.field === 'any_electoral_area')?.hide).toBe(false);
  });

  it('hides the District column while the workspace holds no boundary map', async () => {
    mockAreaColumns.list.mockResolvedValueOnce([]);
    await settleColumns(fixture);
    // Nothing to fill it from, so every cell would be blank.
    expect(component['col'].find((c) => c.field === 'any_electoral_area')?.hide).toBe(true);
  });

  it('formats the seat-status cell through the shared short-label function, keeping "outside the map" distinct from "not looked yet"', async () => {
    // Both show no area. Reporting a Vancouver address and an ungeocoded one the same way would
    // hide that one answer is final and the other is still coming. The wording itself lives in
    // seatStatusShortLabelFor (household-areas.spec.ts) — this only checks the column is wired to it.
    await settleColumns(fixture);
    const col = component['col'].find((c) => c.field === 'seat_status');
    const format = (value: string | null) => col?.valueFormatter?.({ value } as CellParams);
    expect(format('in')).toBe('Yes');
    expect(format('other')).toBe('No — another area');
    expect(format('outside')).toBe('No — outside the map');
    expect(format('unknown')).toBe('Not placed yet');
    expect(format(null)).toBe('');
  });

  it('heads the electoral column with the active campaign’s own word', async () => {
    await settleColumns(fixture);
    const areaCol = component['col'].find((c) => c.field === 'electoral_area');
    expect(areaCol?.headerName).toBe('Ward');
    expect(component['columnsReady']()).toBe(true);
  });

  it('still heads the electoral column from seatLabel() when the context load fails', async () => {
    // The fallback word lives in CampaignContextService (seatLabelFor resolves "District" via the
    // 'other' spec) — the grid holds no fallback string of its own, so even a failed load reads
    // whatever seatLabel() answers.
    mockCampaignContext.ensureLoaded.mockRejectedValueOnce(new Error('offline'));
    await settleColumns(fixture);
    const areaCol = component['col'].find((c) => c.field === 'electoral_area');
    expect(areaCol?.headerName).toBe('Ward');
    expect(component['columnsReady']()).toBe(true);
  });

  it('offers as filters exactly the columns the list query applies', async () => {
    await settleColumns(fixture);
    // The grid copies its column definitions once its own first load has started.
    await vi.waitFor(() => expect(component['grid']()?.['panelFields']()).not.toEqual([]));
    const grid = component['grid']();
    if (!grid) throw new Error('the grid was not created');
    const columns = [...gridFilterFieldNames(HOUSEHOLD_FILTER_FIELDS, 'columns'), 'area_set_2'].sort();
    const rules = [...gridFilterFieldNames(HOUSEHOLD_FILTER_FIELDS, 'rules'), 'area_set_2'].sort();
    // Tags and issues have their own pills, so "+ Add filter" does not repeat them.
    const named = columns.filter((field) => field !== 'tags' && field !== 'issues');
    expect(
      grid
        .addFilterFields()
        .map((f) => f.field)
        .sort(),
    ).toEqual(named);
    expect(grid['panelFields']().sort()).toEqual(columns);
    expect(
      grid['advancedFilterFields']()
        .map((f) => f.name)
        .sort(),
    ).toEqual(rules);
  });

  it('should return false (fallback to default) when selected households have no people', async () => {
    mockPersonsSvc.getIdsInHouseholds.mockResolvedValue([]);
    const selected = [{ id: '4080', persons_count: 0, is_placeholder: false }];
    const result = await component['confirmDelete'](selected);
    expect(result).toBe(false);
    expect(mockDialogSvc.choose).not.toHaveBeenCalled();
    expect(mockHouseholdsSvc.deleteMany).not.toHaveBeenCalled();
  });

  it('should block deletion and show an error when the placeholder household is selected', async () => {
    const selected = [{ id: '9999', persons_count: 3, is_placeholder: true }];
    const result = await component['confirmDelete'](selected);
    expect(result).toBe('cancelled'); // Blocked, so the selection stays
    expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('placeholder'));
    expect(mockDialogSvc.choose).not.toHaveBeenCalled();
    expect(mockHouseholdsSvc.deleteMany).not.toHaveBeenCalled();
  });

  it('should prompt user when selected households have people', async () => {
    const selected = [{ id: '4081', persons_count: '2', is_placeholder: false }];
    mockDialogSvc.choose.mockResolvedValue(null); // User cancels

    const result = await component['confirmDelete'](selected);

    expect(result).toBe('cancelled');
    expect(mockPersonsSvc.getIdsInHouseholds).toHaveBeenCalledWith(['4081']);
    expect(mockDialogSvc.choose).toHaveBeenCalled();
    expect(mockHouseholdsSvc.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes only the households when user chooses keep-people: the server moves the people out', async () => {
    const selected = [{ id: '4081', persons_count: 2, is_placeholder: false }];
    mockDialogSvc.choose.mockResolvedValue('keep-people');

    const result = await component['confirmDelete'](selected);

    expect(result).toBe(true);
    expect(mockPersonsSvc.deleteMany).not.toHaveBeenCalled();
    expect(mockHouseholdsSvc.deleteMany).toHaveBeenCalledWith(['4081']);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Households deleted.');
  });

  it('should delete people and delete households when user chooses delete-people', async () => {
    const selected = [{ id: '4081', persons_count: 2, is_placeholder: false }];
    mockDialogSvc.choose.mockResolvedValue('delete-people');

    const result = await component['confirmDelete'](selected);

    expect(result).toBe(true);
    expect(mockPersonsSvc.deleteMany).toHaveBeenCalledWith(['person1', 'person2']);
    expect(mockHouseholdsSvc.deleteMany).toHaveBeenCalledWith(['4081']);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Households deleted.');
  });

  it('says how many people were already deleted when deleting them fails partway, and keeps the households', async () => {
    mockDialogSvc.choose.mockResolvedValue('delete-people');
    mockPersonsSvc.deleteMany.mockRejectedValueOnce(new PartialBulkError(new Error('Server error.'), 1));

    await component['confirmDelete']([{ id: '4081', persons_count: 2, is_placeholder: false }]);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      '1 of the 2 people were already deleted. The rest could not be deleted, so no households were deleted.',
    );
    expect(mockHouseholdsSvc.deleteMany).not.toHaveBeenCalled();
  });

  it('does not claim anyone was deleted when the first call fails', async () => {
    mockDialogSvc.choose.mockResolvedValue('delete-people');
    mockPersonsSvc.deleteMany.mockRejectedValueOnce(new Error('Server error.'));

    await component['confirmDelete']([{ id: '4081', persons_count: 2, is_placeholder: false }]);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Failed to delete people. Aborting household deletion.');
    expect(mockHouseholdsSvc.deleteMany).not.toHaveBeenCalled();
  });

  it('should prevent selection of placeholder households via rowCanSelectFn', () => {
    expect(component.rowCanSelectFn({ is_placeholder: true })).toBe(false);
    expect(component.rowCanSelectFn({ is_placeholder: false })).toBe(true);
  });

  it('should render the Household door as "People with no addresses" for placeholder households', () => {
    const doorCol = component['col'].find((c) => c.field === 'household');
    expect(doorCol).toBeDefined();
    expect(doorCol?.valueGetter).toBeDefined();

    const placeholder = doorCol?.valueGetter?.({ data: { is_placeholder: true } } as any);
    expect(placeholder).toBe('People with no addresses');

    const regular = doorCol?.valueGetter?.({
      data: { is_placeholder: false, street_num: '123', street1: 'Main St' },
    } as any);
    expect(regular).toBe('123 Main St');
  });

  it('should prevent inline editing for placeholder households', async () => {
    // The grid is created only after the campaign context answers, because its column headings
    // carry the campaign's own word for an electoral area and the grid copies its column
    // definitions once. So this waits for that load before reaching for the grid.
    await settleColumns(fixture);

    const cityCol = component['col'].find((c) => c.field === 'city');
    expect(cityCol).toBeDefined();

    const grid = component['grid']();
    expect(grid).toBeDefined();

    // With a placeholder household, editing should be disabled
    const placeholderCfg = grid!.editableCfg({ is_placeholder: true }, cityCol);
    expect(placeholderCfg.isEditable()).toBe(false);

    // With a regular household, editing should be enabled
    const regularCfg = grid!.editableCfg({ is_placeholder: false }, cityCol);
    expect(regularCfg.isEditable()).toBe(true);
  });

  // F4:GRID-3. Rows selected on a page that is no longer on screen reach the delete as ids only.
  describe('deleting households selected on several pages', () => {
    /** 30 households on two pages; every one has two people. */
    const all = Array.from({ length: 30 }, (_, i) => ({ id: `h${i + 1}`, persons_count: 2, is_placeholder: false }));

    async function settle(): Promise<void> {
      for (let i = 0; i < 4; i++) {
        fixture.detectChanges();
        for (let j = 0; j < 4; j++) await new Promise((r) => setTimeout(r, 0));
      }
    }

    async function open() {
      localStorage.clear();
      mockHouseholdsSvc.getAll.mockImplementation((o: { startRow?: number; endRow?: number }) =>
        Promise.resolve({ rows: all.slice(o.startRow ?? 0, o.endRow ?? all.length), count: all.length }),
      );
      mockPersonsSvc.getIdsInHouseholds.mockImplementation((ids: string[]) =>
        Promise.resolve(
          ids.flatMap((id) => [
            { id: `${id}-a`, household_id: id },
            { id: `${id}-b`, household_id: id },
          ]),
        ),
      );
      mockDialogSvc.choose.mockResolvedValue('delete-people');
      mockDialogSvc.confirm = vi.fn().mockResolvedValue(true);
      await settleColumns(fixture);
      await settle();
      const grid = component['grid']();
      if (!grid) throw new Error('the grid was not created');
      const tick = async () => {
        fixture.nativeElement.querySelector('tbody input[type=checkbox]').click();
        await settle();
      };
      return { grid, tick };
    }

    it('counts and deletes the people of a household on the page on screen', async () => {
      const { grid, tick } = await open();
      await tick();
      grid.doConfirmDelete();
      await settle();
      expect(mockPersonsSvc.deleteMany).toHaveBeenCalledWith(['h1-a', 'h1-b']);
    });

    // S7:UI-4: the People page stays in memory and shows these people and their address.
    it.each(['keep-people', 'delete-people'])('reloads the People page after "%s"', async (choice) => {
      const { grid, tick } = await open();
      mockDialogSvc.choose.mockResolvedValue(choice);
      await tick();
      mockPersonsSvc.triggerRefresh.mockClear();
      grid.doConfirmDelete();
      await settle();
      expect(mockHouseholdsSvc.deleteMany).toHaveBeenCalledWith(['h1']);
      expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it('covers the people of every selected household, whichever page it was ticked on', async () => {
      const { grid, tick } = await open();
      await tick();
      await grid.nextPage();
      await settle();
      await tick();
      grid.doConfirmDelete();
      await settle();
      expect(mockDialogSvc.choose.mock.calls[0]?.[0].message).toContain(
        '2 household(s) being deleted contain 4 person(s).',
      );
      expect(mockPersonsSvc.deleteMany).toHaveBeenCalledWith(['h1-a', 'h1-b', 'h26-a', 'h26-b']);
      expect(mockHouseholdsSvc.deleteMany).toHaveBeenCalledWith(['h1', 'h26']);
    });

    it('asks about the people when every selected household is on another page', async () => {
      const { grid, tick } = await open();
      await tick();
      await grid.nextPage();
      await settle();
      grid.doConfirmDelete();
      await settle();
      expect(mockDialogSvc.choose).toHaveBeenCalledTimes(1);
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
    });
  });

  it('asks about people who joined the household after the list was loaded', async () => {
    mockDialogSvc.choose.mockResolvedValue(null);
    expect(await component['confirmDelete']([{ id: '4081', persons_count: 0 }])).toBe('cancelled');
    expect(mockDialogSvc.choose).toHaveBeenCalledTimes(1);
  });

  it('deletes nothing, and says so, when the people of the households cannot be read', async () => {
    mockPersonsSvc.getIdsInHouseholds.mockRejectedValueOnce(new Error('offline'));
    const result = await component['confirmDelete']([{ id: '4081', persons_count: 2 }]);
    expect(result).toBe('cancelled');
    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      'Could not check who lives in these households, so nothing was deleted. Try again.',
    );
    expect(mockDialogSvc.choose).not.toHaveBeenCalled();
    expect(mockHouseholdsSvc.deleteMany).not.toHaveBeenCalled();
  });
});
