import { MEMBER_NUMBER, PAID, provideCustomFields, RENEWAL, setCustomFields } from '@frontend/testing/custom-fields';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { PartialBulkError } from '../../../services/api/api-error';
import { PersonsGrid } from './persons-grid';
import { AbstractAPIService } from '../../../services/api/abstract-api.service';
import { PersonsService } from '../services/persons-service';
import { HouseholdsService } from '../../households/services/households-service';
import { CompaniesService } from '../../companies/services/companies-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { DATA_GRID_CONFIG } from '@frontend/shared/components/datagrid/datagrid.tokens';
import { TagOptionsService } from '@frontend/shared/components/datagrid/services/tag-options.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import { AreaColumnsService } from '../../../services/area-columns.service';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { PEOPLE_FILTER_FIELDS, gridFilterFieldNames } from '@common';
import { writeControls } from '../../../testing/write-controls';

class MockPersonsService {
  deleteMany = vi.fn().mockResolvedValue(true);
  getAll = vi.fn().mockResolvedValue({ rows: [], count: 0 });
  count = vi.fn().mockResolvedValue(0);
  abort = vi.fn();
  refreshCount = signal(0);
  import = vi.fn();
}

/**
 * A provincial campaign in a city: its own seat map is ridings, and the workspace also holds the
 * municipal ward map. 'Riding' is this campaign's word for its own areas.
 */
const mockCampaignContext = {
  ensureLoaded: vi.fn().mockResolvedValue(undefined),
  activeCampaignId: () => 'c1',
  activeCampaign: () => ({ id: 'c1', name: 'Office' }),
  isArchivedContext: () => false,
  seatLabel: () => 'Riding',
  seatLabelPlural: () => 'Ridings',
  subdivisionLabel: () => 'Poll',
  subdivisionLabelPlural: () => 'Polls',
  activeSeatAreaNames: () => ['Milton'],
  seatTerritoryLabel: () => 'In your riding',
};

/** The two maps the workspace holds: the campaign's own riding map, and a ward map. */
const mockAreaColumns = {
  list: vi.fn().mockResolvedValue([
    { set_id: '1', field: 'area_set_1', label: 'Ridings', role: 'seat_area', is_seat_set: true },
    { set_id: '2', field: 'area_set_2', label: 'Wards', role: 'seat_area', is_seat_set: false },
  ]),
};

/**
 * Settle the column build: the campaign context answers, then the boundary-map read, then the custom fields.
 * `whenStable` drains one continuation, so each answer needs a pass of its own.
 */
async function settleColumns(fixture: ComponentFixture<PersonsGrid>): Promise<void> {
  fixture.detectChanges();
  for (let answer = 0; answer < 3; answer++) await fixture.whenStable();
  fixture.detectChanges();
}

const canWrite = signal(true);

describe('PersonsGrid', () => {
  let component: PersonsGrid;
  let fixture: ComponentFixture<PersonsGrid>;

  let mockPersonsSvc: MockPersonsService;
  let mockDialogSvc: any;
  let mockAlertSvc: any;
  let mockTagOptionsSvc: any;

  beforeEach(async () => {
    canWrite.set(true);
    mockPersonsSvc = new MockPersonsService();

    mockDialogSvc = {
      confirm: vi.fn(),
    };

    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };

    mockTagOptionsSvc = {
      getTagNames: vi.fn().mockResolvedValue(['tag1', 'tag2']),
    };

    await TestBed.configureTestingModule({
      imports: [PersonsGrid],
      providers: [
        provideCustomFields(),
        provideRouter([]),
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        {
          provide: DATA_GRID_CONFIG,
          useValue: {
            messages: {
              deleteConfirmTitle: 'Delete rows',
              deleteConfirmMessage: 'Confirm delete',
              deleteConfirmVariant: 'danger',
              deleteConfirmIcon: 'trash',
              deleteConfirmText: 'Delete',
              deleteCancelText: 'Cancel',
              deleteSuccess: 'Deleted successfully',
              deleteFailed: 'We couldn’t delete the selected people. Try again.',
            },
          },
        },
        { provide: AbstractAPIService, useValue: mockPersonsSvc },
        { provide: TagOptionsService, useValue: mockTagOptionsSvc },
        { provide: CampaignContextService, useValue: mockCampaignContext },
        { provide: AreaColumnsService, useValue: mockAreaColumns },
        // pc-grain-tabs injects Households/Companies services and calls count();
        // the count-sentence also calls countDistinctWards / countWithCompany.
        {
          provide: HouseholdsService,
          useValue: { count: () => Promise.resolve(0), countDistinctWards: () => Promise.resolve(0) },
        },
        {
          provide: CompaniesService,
          useValue: { count: () => Promise.resolve(0), countWithCompany: () => Promise.resolve(0) },
        },
      ],
    })
      .overrideComponent(PersonsGrid, {
        set: {
          providers: [{ provide: AbstractAPIService, useValue: mockPersonsSvc }],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(PersonsGrid);
    component = fixture.componentInstance;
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

  // UX-34.
  describe('the columns shown at first', () => {
    const shown = async (): Promise<Record<string, boolean>> => {
      await settleColumns(fixture);
      await vi.waitFor(() => expect(component['grid']()?.['panelFields']()).not.toEqual([]));
      return component['grid']()?.getColVisibilityMap() ?? {};
    };

    afterEach(() => localStorage.clear());

    it('include the tags and leave out the notes', async () => {
      localStorage.clear();
      expect(await shown()).toMatchObject({ tags: true, notes: false });
    });

    it('are those the user chose before, when there is a saved choice', async () => {
      const key = `pcdg:${window.location.pathname}`;
      localStorage.setItem(key, JSON.stringify({ visibility: { tags: false, notes: true } }));
      expect(await shown()).toMatchObject({ tags: false, notes: true });
    });
  });

  it('offers to add the selected records to a list on its own page', async () => {
    await settleColumns(fixture);
    const grid = component['grid']();
    expect(grid?.bulkActions().map((action) => action.label)).toEqual(['Add to list']);
    expect(grid?.disableDelete()).toBe(false);
  });

  // C6:CORE-3: this is the person's own number, and a double-click offered to change the household's address.
  it('edits the home phone in the grid, like the mobile number', () => {
    const column = component['col'].find((c) => c.field === 'home_phone');
    expect(column?.editable).toBe(true);
    expect(column?.onCellDoubleClicked).toBeUndefined();
  });

  it('names every area a person lives in, instead of answering yes or no', async () => {
    await settleColumns(fixture);
    // "District" lists every boundary the person's household falls in, so it is the one electoral
    // column on screen. "Milton · Ward 4" says everything "Yes" says and also answers the question
    // for the people who live somewhere else.
    const anyCol = component['col'].find((c) => c.field === 'any_electoral_area');
    expect(anyCol?.headerName).toBe('District');
    expect(anyCol?.hide).toBe(false);
    // The campaign's own map repeats part of that answer, so it waits in the column chooser.
    const areaCol = component['col'].find((c) => c.field === 'electoral_area');
    expect(areaCol?.headerName).toBe('Riding');
    expect(areaCol?.hide).toBe(true);
    // The yes/no column is still available, just no longer the only answer on screen.
    const seatCol = component['col'].find((c) => c.field === 'seat_status');
    expect(seatCol?.headerName).toBe('In your riding');
    expect(seatCol?.hide).toBe(true);
  });

  it('gives the ward map a column of its own, and the campaign map only one', async () => {
    await settleColumns(fixture);
    const fields = component['col'].map((c) => c.field);
    // The riding map IS the campaign's seat map, already shown as `electoral_area`.
    expect(fields).not.toContain('area_set_1');
    const wards = component['col'].find((c) => c.field === 'area_set_2');
    expect(wards?.headerName).toBe('Wards');
    // Sortable and filterable on its own from the column chooser, but hidden to begin with: the
    // ward name is already part of the District cell.
    expect(wards?.hide).toBe(true);
  });

  it('removes the seat column when the only map is the seat map — it could only repeat District', async () => {
    mockAreaColumns.list.mockResolvedValueOnce([
      { set_id: '1', field: 'area_set_1', label: 'Ridings', role: 'seat_area', is_seat_set: true },
    ]);
    await settleColumns(fixture);
    // Every demo workspace opens in this state (one sample map), and the two columns would show
    // the same value in every row — one under "Riding", one under "District".
    expect(component['col'].find((c) => c.field === 'electoral_area')).toBeUndefined();
    expect(component['col'].find((c) => c.field === 'any_electoral_area')?.hide).toBe(false);
  });

  it('hides the electoral columns while the workspace holds no boundary map', async () => {
    mockAreaColumns.list.mockResolvedValueOnce([]);
    await settleColumns(fixture);
    // With no map loaded both would be blank in every row, so neither is shown.
    expect(component['col'].find((c) => c.field === 'any_electoral_area')?.hide).toBe(true);
    expect(component['col'].find((c) => c.field === 'electoral_area')?.hide).toBe(true);
  });

  it('offers as filters exactly the columns the list query applies', async () => {
    await settleColumns(fixture);
    // The grid copies its column definitions once its own first load has started.
    await vi.waitFor(() => expect(component['grid']()?.['panelFields']()).not.toEqual([]));
    const grid = component['grid']();
    if (!grid) throw new Error('the grid was not created');
    const columns = [...gridFilterFieldNames(PEOPLE_FILTER_FIELDS, 'columns'), 'area_set_2'].sort();
    const rules = [...gridFilterFieldNames(PEOPLE_FILTER_FIELDS, 'rules'), 'area_set_2'].sort();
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

  it('offers each custom field as a hidden column that can be filtered, with its value as people read it', async () => {
    setCustomFields([MEMBER_NUMBER, RENEWAL, PAID]);
    await settleColumns(fixture);
    const cell = (field: string, value: unknown) => {
      const column = component['col'].find((c) => c.field === field);
      return [column?.headerName, column?.hide, column?.valueFormatter?.({ value } as never)];
    };
    expect(cell('custom_field_7', 1200.5)).toEqual(['Member number', true, '1200.5']);
    expect(cell('custom_field_8', '2027-05-31')).toEqual(['Renewal', true, 'May 31, 2027']);
    expect(cell('custom_field_10', false)).toEqual(['Paid', true, 'No']);
    expect(cell('custom_field_10', null)).toEqual(['Paid', true, '']);

    await vi.waitFor(() => expect(component['grid']()?.['panelFields']()).not.toEqual([]));
    const grid = component['grid']();
    expect(grid?.['panelFields']()).toEqual(expect.arrayContaining(['custom_field_7', 'custom_field_8']));
    expect(grid?.filterInputTypeFor('custom_field_7')).toBe('number');
    expect(grid?.filterInputTypeFor('custom_field_8')).toBe('date');
    // Unlike a count, a custom number can be negative or have decimals.
    expect(grid?.filterIsCount('custom_field_7')).toBe(false);
    grid?.onHeaderFilterInput('custom_field_7', '-2.5');
    grid?.onHeaderFilterInput('custom_field_8', '2027-05-31');
    expect(grid?.filterValues()).toEqual({
      custom_field_7: { op: 'equals', value: '-2.5' },
      custom_field_8: { op: 'equals', value: '2027-05-31' },
    });
  });

  it('still shows the people when the custom fields cannot be read', async () => {
    vi.spyOn(TestBed.inject(CustomFieldsService), 'load').mockRejectedValue(new Error('offline'));
    await settleColumns(fixture);
    expect(component['grid']()).toBeDefined();
    expect(component['col'].some((c) => c.field?.startsWith('custom_field_'))).toBe(false);
  });

  it('should stop deletion when first delete confirmation is rejected', async () => {
    const selected = [{ id: 'p1', first_name: 'John' }];
    mockDialogSvc.confirm.mockResolvedValue(false); // User clicks cancel

    const result = await component['confirmDelete'](selected);

    expect(result).toBe('cancelled');
    expect(mockDialogSvc.confirm).toHaveBeenCalledTimes(1);
    expect(mockPersonsSvc.deleteMany).not.toHaveBeenCalled();
  });

  it('should execute deleteMany without force on successful initial confirmation', async () => {
    const selected = [{ id: 'p1', first_name: 'John' }];
    mockDialogSvc.confirm.mockResolvedValue(true); // User clicks confirm

    const result = await component['confirmDelete'](selected);

    expect(result).toBe(true);
    expect(mockDialogSvc.confirm).toHaveBeenCalledTimes(1);
    expect(mockPersonsSvc.deleteMany).toHaveBeenCalledWith(['p1'], undefined, true);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Deleted successfully');
  });

  it('should show team captain warning on exception and retry with force if approved', async () => {
    const selected = [{ id: 'p1', first_name: 'Captain Jack' }];
    mockDialogSvc.confirm
      .mockResolvedValueOnce(true) // Initial confirm
      .mockResolvedValueOnce(true); // Captain warning confirm

    // Simulate TRPC failure for team captain
    const captainError = new Error(
      'One or more selected people are team captains. Deleting them will remove them as captain. Do you want to proceed?',
    );
    mockPersonsSvc.deleteMany
      .mockRejectedValueOnce(captainError) // First call fails
      .mockResolvedValueOnce(true); // Second forced call succeeds

    const result = await component['confirmDelete'](selected);

    expect(result).toBe(true);
    expect(mockDialogSvc.confirm).toHaveBeenCalledTimes(2);
    expect(mockPersonsSvc.deleteMany).toHaveBeenNthCalledWith(1, ['p1'], undefined, true);
    expect(mockPersonsSvc.deleteMany).toHaveBeenNthCalledWith(2, ['p1'], true, true);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Deleted successfully');
  });

  it('should not retry deletion if team captain warning is rejected', async () => {
    const selected = [{ id: 'p1', first_name: 'Captain Jack' }];
    mockDialogSvc.confirm
      .mockResolvedValueOnce(true) // Initial confirm
      .mockResolvedValueOnce(false); // Captain warning reject

    const captainError = new Error(
      'One or more selected people are team captains. Deleting them will remove them as captain. Do you want to proceed?',
    );
    mockPersonsSvc.deleteMany.mockRejectedValueOnce(captainError);

    const result = await component['confirmDelete'](selected);

    expect(result).toBe(true);
    expect(mockDialogSvc.confirm).toHaveBeenCalledTimes(2);
    expect(mockPersonsSvc.deleteMany).toHaveBeenCalledTimes(1);
    expect(mockPersonsSvc.deleteMany).toHaveBeenCalledWith(['p1'], undefined, true);
    expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
  });

  it('says some people are already deleted when a later call fails, and retries only the rest', async () => {
    const selected = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }];
    mockDialogSvc.confirm.mockResolvedValue(true);
    mockPersonsSvc.deleteMany
      .mockRejectedValueOnce(new PartialBulkError(new Error('One or more are team captains.'), 2))
      .mockResolvedValueOnce(true);

    await component['confirmDelete'](selected);

    expect(mockDialogSvc.confirm.mock.calls[1][0].message).toBe(
      '2 of the 3 selected people were already deleted. One or more are team captains.',
    );
    expect(mockPersonsSvc.deleteMany).toHaveBeenNthCalledWith(2, ['p3'], true, true);
  });

  it('the error toast for a delete that failed partway says how many people are already deleted', async () => {
    mockDialogSvc.confirm.mockResolvedValue(true);
    mockPersonsSvc.deleteMany.mockRejectedValueOnce(new PartialBulkError(new Error('Server error.'), 2));

    await component['confirmDelete']([{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }]);

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      '2 of the 3 selected people were already deleted. Server error.',
    );
  });

  it('shows a Viewer the people without a control that changes something', async () => {
    mockPersonsSvc.getAll.mockResolvedValue({ rows: [{ id: '1', first_name: 'Ann', last_name: 'Smith' }], count: 1 });
    await settleColumns(fixture);
    const page = fixture.nativeElement as HTMLElement;
    expect(writeControls(page)).toEqual(expect.arrayContaining(['New', 'Import CSV']));

    canWrite.set(false);
    await settleColumns(fixture);
    expect(page.textContent).toContain('Smith');
    expect(writeControls(page)).toEqual([]);
    expect(page.querySelector('tbody input[type=checkbox]')).toBeNull();
  });
});
