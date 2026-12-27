import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { AddressAutocomplete } from '@uxcommon/components/address-autocomplete/address-autocomplete';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { GOOGLE_MAPS_LOADER } from '@uxcommon/components/map/google-maps-loader';
import { HouseholdsService } from '../services/households-service';
import { PersonsService } from '../../persons/services/persons-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { TagsService } from '../../tags/services/tags-service';
import { HouseholdForm } from './household-form';
import type { AddressType } from '../../../../../../../libs/common/src/lib/kysely.models';

const mockHouseholdData = {
  id: '123',
  street_num: '1600',
  street1: 'Amphitheatre Pkwy',
  street2: '',
  apt: 'Suite 100',
  city: 'Mountain View',
  state: 'CA',
  zip: '94043',
  country: 'US',
  home_phone: '555-555-5555',
  notes: 'Google HQ',
  formatted_address: '1600 Amphitheatre Pkwy, Mountain View, CA',
  lat: 37.422,
  lng: -122.084,
  type: 'street_address',
  created_at: '2026-05-20T12:00:00Z',
  updated_at: '2026-05-20T13:00:00Z',
};

let component: HouseholdForm;
let fixture: ComponentFixture<HouseholdForm>;
let mockHouseholdsSvc: any;
let mockPersonsSvc: any;
let mockTagsSvc: any;
let mockAlertSvc: any;
let mockActivatedRoute: any;
let mockLoader: any;

const setupTestBed = async (mode: 'new' | 'edit') => {
  mockHouseholdsSvc = {
    getById: vi.fn().mockResolvedValue(mockHouseholdData),
    getTags: vi.fn().mockResolvedValue(['donor', 'volunteer']),
    getPeopleCount: vi.fn().mockResolvedValue(3),
    add: vi.fn().mockResolvedValue({ id: '456' }),
    update: vi.fn().mockResolvedValue(true),
    attachTag: vi.fn().mockResolvedValue(true),
    detachTag: vi.fn().mockResolvedValue(true),
    triggerRefresh: vi.fn(),
  };

  mockPersonsSvc = {
    getPeopleInHousehold: vi.fn().mockResolvedValue([]),
    triggerRefresh: vi.fn(),
  };

  mockTagsSvc = {
    getAllWithCounts: vi.fn().mockResolvedValue([]),
    findByName: vi.fn().mockResolvedValue([]),
  };

  mockAlertSvc = {
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showInfo: vi.fn(),
    showWarn: vi.fn(),
  };

  mockActivatedRoute = {
    snapshot: {
      paramMap: {
        get: vi.fn((key: string) => (key === 'id' && mode === 'edit' ? '123' : null)),
      },
    },
  };

  mockLoader = {
    importLibrary: vi.fn().mockResolvedValue(true),
  };

  await TestBed.configureTestingModule({
    imports: [HouseholdForm],
    providers: [
      provideRouter([]),
      { provide: HouseholdsService, useValue: mockHouseholdsSvc },
      { provide: PersonsService, useValue: mockPersonsSvc },
      { provide: TagsService, useValue: mockTagsSvc },
      { provide: AlertService, useValue: mockAlertSvc },
      { provide: ActivatedRoute, useValue: mockActivatedRoute },
      { provide: GOOGLE_MAPS_LOADER, useValue: mockLoader },
    ],
  }).compileComponents();

  fixture = TestBed.createComponent(HouseholdForm);
  component = fixture.componentInstance;

  // Set component inputs
  fixture.componentRef.setInput('mode', mode);
  fixture.componentRef.setInput('id', mode === 'edit' ? '123' : null);
};

// ngOnInit kicks off async work without returning a promise, so trigger it
// through change detection (inside the zone) and wait for stability.
const runInit = async (): Promise<void> => {
  fixture.detectChanges();
  await fixture.whenStable();
};

describe('HouseholdForm', () => {
  // Loader mock handles loading. No google.maps.places.Autocomplete mock needed.

  describe('new mode', () => {
    beforeEach(async () => {
      await setupTestBed('new');
    });

    it('should initialize with empty form payload and not call service getById', async () => {
      await runInit();
      fixture.detectChanges();

      expect(component).toBeTruthy();
      expect(component['id']()).toBeNull();
      expect(mockHouseholdsSvc.getById).not.toHaveBeenCalled();
      expect(component['payload']().city).toBe('');
      expect(component['form']().dirty()).toBe(false);
      expect(component['addressString']()).toBe('');
    });

    // Sweep shared2-4: the search was limited to Canada, so US addresses were never suggested.
    it('searches for addresses in both Canada and the United States', async () => {
      await runInit();
      fixture.detectChanges();

      const search = fixture.debugElement.query(By.directive(AddressAutocomplete));
      expect((search.componentInstance as AddressAutocomplete).regionCodes()).toEqual(['ca', 'us']);
    });

    it('should call householdsSvc.add when saving new household', async () => {
      await runInit();
      fixture.detectChanges();

      component['payload'].update((prev) => ({
        ...prev,
        city: 'Vancouver',
        street1: 'Georgia St',
      }));

      // Trigger save
      void component['save']();

      // Wait for tRPC mock response
      await mockHouseholdsSvc.add.mock.results[0].value;
      fixture.detectChanges();

      expect(mockHouseholdsSvc.add).toHaveBeenCalledWith({
        home_phone: '',
        street_num: '',
        street1: 'Georgia St',
        street2: '',
        apt: '',
        city: 'Vancouver',
        state: '',
        zip: '',
        country: '',
        notes: '',
        formatted_address: null,
        type: null,
        lat: null,
        lng: null,
      });
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Household added.');
      expect(mockHouseholdsSvc.triggerRefresh).toHaveBeenCalled();
    });

    // C6:CORE-4: the form said "Household added." and what was typed was lost.
    it.each([
      [[], undefined],
      [
        ['home_phone', 'notes'],
        'What you typed for the phone number and the notes was not saved: this household already has something there.',
      ],
      [['notes'], 'What you typed for the notes was not saved: this household already has something there.'],
    ])('says that the address had a household already, and what was not saved (%j)', async (not_saved, warning) => {
      mockHouseholdsSvc.add.mockResolvedValue({ id: '456', already_existed: true, not_saved });
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await runInit();
      component['payload'].update((prev) => ({ ...prev, street1: 'Georgia St' }));
      expect(await component['save']()).toBe(true);

      expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
      expect(mockAlertSvc.showInfo).toHaveBeenCalledWith(
        'This address already had a household. No second one was added.',
      );
      expect(mockAlertSvc.showWarn.mock.calls).toEqual(warning ? [[warning]] : []);
      expect(navigate).toHaveBeenCalledWith(['/households', '456']);
    });

    it('asks for an address instead of adding a household with only a phone and notes', async () => {
      await runInit();
      component['payload'].update((prev) => ({ ...prev, home_phone: '416-555-0104', notes: 'Side door' }));
      expect(await component['save']()).toBe(false);
      expect(mockHouseholdsSvc.add).not.toHaveBeenCalled();
      expect(component['addressError']()).toBe('Enter an address.');

      component['payload'].update((prev) => ({ ...prev, street1: 'Georgia St' }));
      expect(component['addressError']()).toBeNull();
    });

    // Sweep frontend-b-2: both editors are on the new-household form, but nothing saved them.
    it('saves the tags and issues typed before the household existed, then opens the household', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await runInit();
      component['payload'].update((prev) => ({ ...prev, street1: 'Georgia St' }));
      component['tags'].set(['donor']);
      component['issues'].set(['housing']);

      expect(await component['save']()).toBe(true);

      expect(mockHouseholdsSvc.attachTag.mock.calls).toEqual([
        ['456', 'donor', 'tag'],
        ['456', 'housing', 'issue'],
      ]);
      expect(mockHouseholdsSvc.attachTag.mock.invocationCallOrder[1]).toBeLessThan(
        navigate.mock.invocationCallOrder[0] ?? 0,
      );
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    });

    it('names a tag that could not be saved, and still counts the household as added', async () => {
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      mockHouseholdsSvc.attachTag.mockRejectedValueOnce(new Error('no connection'));
      await runInit();
      component['payload'].update((prev) => ({ ...prev, street1: 'Georgia St' }));
      component['tags'].set(['donor']);
      component['issues'].set(['housing']);

      expect(await component['save']()).toBe(true);

      expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
      expect(mockAlertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('tag "donor"'));
      expect(mockHouseholdsSvc.attachTag).toHaveBeenCalledWith('456', 'housing', 'issue');
      expect(navigate).toHaveBeenCalledWith(['/households', '456']);
    });

    it('does not say "was added" about a household that was there already when a tag could not be saved', async () => {
      vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      mockHouseholdsSvc.add.mockResolvedValue({ id: '456', already_existed: true, not_saved: [] });
      mockHouseholdsSvc.attachTag.mockRejectedValueOnce(new Error('no connection'));
      await runInit();
      component['payload'].update((prev) => ({ ...prev, street1: 'Georgia St' }));
      component['tags'].set(['donor']);

      expect(await component['save']()).toBe(true);
      expect(mockAlertSvc.showError.mock.calls).toEqual([
        ['The household was there already, but these could not be saved: the tag "donor".'],
      ]);
    });
  });

  describe('edit mode', () => {
    beforeEach(async () => {
      await setupTestBed('edit');
    });

    it('should load household details and tags on init', async () => {
      await runInit();
      fixture.detectChanges();

      expect(component).toBeTruthy();
      expect(component['id']()).toBe('123');
      expect(mockHouseholdsSvc.getById).toHaveBeenCalledWith('123', { skipErrorHandler: true });
      expect(mockHouseholdsSvc.getTags).toHaveBeenCalledWith('123', 'tag');

      const payload = component['payload']();
      expect(payload.city).toBe('Mountain View');
      expect(payload.street1).toBe('Amphitheatre Pkwy');
      expect(payload.notes).toBe('Google HQ');
      expect(component['tags']()).toEqual(expect.arrayContaining(['donor', 'volunteer']));
      expect(component['addressString']()).toBe('1600 Amphitheatre Pkwy, Mountain View, CA');
    });

    it('refuses to remove the whole address, and sends nothing when nothing changed', async () => {
      await runInit();
      const done = vi.fn();
      expect(await component['save'](done)).toBe(true);
      expect(done).toHaveBeenCalledOnce();

      const blank = { apt: '', street_num: '', street1: '', street2: '', city: '', state: '', zip: '', country: '' };
      component['payload'].update((prev) => ({ ...prev, ...blank }));
      expect(await component['save'](done)).toBe(false);
      expect(component['addressError']()).toBe('Enter an address.');
      expect(mockHouseholdsSvc.update).not.toHaveBeenCalled();
    });

    it('should dynamically update addressString when address components are modified', async () => {
      await runInit();
      fixture.detectChanges();

      expect(component['addressString']()).toBe('1600 Amphitheatre Pkwy, Mountain View, CA');

      // Clear formatted address and set custom components
      component['payload'].update((prev) => ({
        ...prev,
        formatted_address: '',
        apt: '4B',
        street_num: '123',
        street1: 'Main St',
        street2: 'Floor 2',
        city: 'Toronto',
        state: 'ON',
        zip: 'M5V 2N2',
        country: 'Canada',
      }));
      fixture.detectChanges();

      expect(component['addressString']()).toBe('Apt 4B 123 Main St Floor 2, Toronto, ON, M5V 2N2, Canada');
    });

    it('should update address details on handleAddressChange', async () => {
      await runInit();
      fixture.detectChanges();

      const mockAddress: AddressType = {
        street_num: '100',
        street1: 'Robson St',
        city: 'Vancouver',
        state: 'BC',
        country: 'CA',
        lat: 49.282,
        lng: -123.12,
        formatted_address: '100 Robson St, Vancouver, BC, Canada',
        type: 'street_address',
      };

      component.handleAddressChange(mockAddress);
      fixture.detectChanges();

      const payload = component['payload']();
      expect(payload.street_num).toBe('100');
      expect(payload.street1).toBe('Robson St');
      expect(payload.city).toBe('Vancouver');
      expect(payload.state).toBe('BC');
      expect(payload.country).toBe('CA');
      expect(payload.lat).toBe(49.282);
      expect(payload.lng).toBe(-123.12);
      expect(component['addressVerified']).toBe(true);
      expect(component['form']().dirty()).toBe(true);
    });

    it('should call householdsSvc.update when saving updated household', async () => {
      await runInit();
      fixture.detectChanges();

      // Modify payload values
      component['payload'].update((prev) => ({
        ...prev,
        notes: 'Updated Google HQ Note',
      }));

      // Trigger save
      void component['save']();

      // Wait for tRPC mock response
      await mockHouseholdsSvc.update.mock.results[0].value;
      fixture.detectChanges();

      expect(mockHouseholdsSvc.update).toHaveBeenCalledWith('123', { notes: 'Updated Google HQ Note' });
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Household updated.');
      expect(mockHouseholdsSvc.triggerRefresh).toHaveBeenCalled();
    });

    // Sweep records-1: the old coordinates were sent back with the new address.
    const NO_LOCATION = { lat: null, lng: null, formatted_address: null, type: null };

    // G3-3: the phone and the address went back to what they were when the page was opened.
    it('sends no phone and no address when only the notes were changed', async () => {
      await runInit();
      component['payload'].update((prev) => ({ ...prev, notes: 'Ring twice' }));
      await component['save']();
      expect(mockHouseholdsSvc.update).toHaveBeenCalledExactlyOnceWith('123', { notes: 'Ring twice' });
    });

    it('does not send the address again with the next change', async () => {
      await runInit();
      component['payload'].update((prev) => ({ ...prev, street1: 'King St' }));
      await component['save']();
      component['payload'].update((prev) => ({ ...prev, home_phone: '' }));
      await component['save']();
      expect(mockHouseholdsSvc.update).toHaveBeenLastCalledWith('123', { home_phone: '' });
    });

    it('drops the stored map position when the address is changed by hand', async () => {
      await runInit();
      component['payload'].update((prev) => ({ ...prev, street1: 'King St' }));

      expect(component['addressString']()).toBe('Apt Suite 100 1600 King St, Mountain View, CA, 94043, US');
      await component['save']();

      expect(mockHouseholdsSvc.update).toHaveBeenCalledWith('123', expect.objectContaining(NO_LOCATION));
    });

    it('drops the position of a picked address that is then changed by hand', async () => {
      await runInit();
      component.handleAddressChange({
        street_num: '100',
        street1: 'Robson St',
        city: 'Vancouver',
        lat: 49.282,
        lng: -123.12,
        formatted_address: '100 Robson St, Vancouver',
        type: 'street_address',
      } as AddressType);
      component['payload'].update((prev) => ({ ...prev, city: 'Burnaby' }));
      await component['save']();

      expect(mockHouseholdsSvc.update).toHaveBeenCalledWith('123', expect.objectContaining(NO_LOCATION));
    });

    it('keeps the map position when only the unit changes', async () => {
      await runInit();
      component['payload'].update((prev) => ({ ...prev, apt: 'Suite 200' }));
      await component['save']();

      expect(mockHouseholdsSvc.update).toHaveBeenCalledWith(
        '123',
        expect.objectContaining({ apt: 'Suite 200', lat: 37.422, lng: -122.084 }),
      );
    });

    // Sweep frontend-b-8: the form stayed blank, and saving it erased the address.
    it('fills the form and says so when only the tags cannot be loaded', async () => {
      mockHouseholdsSvc.getTags.mockRejectedValue(new Error('no connection'));
      await runInit();

      expect(component['payload']().city).toBe('Mountain View');
      expect(component['peopleCount']()).toBe(3);
      expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
    });

    it('refuses to save a household that was never loaded', async () => {
      mockHouseholdsSvc.getById.mockRejectedValue(new Error('no connection'));
      await runInit();
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('We couldn’t load this household.');
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();

      component['payload'].update((prev) => ({ ...prev, home_phone: '555' }));
      expect(await component['save']()).toBe(false);

      expect(mockHouseholdsSvc.update).not.toHaveBeenCalled();
      expect(mockAlertSvc.showError).toHaveBeenCalledTimes(1);
    });

    it('should call householdsSvc attachTag and detachTag when tag interactions occur', async () => {
      await runInit();
      fixture.detectChanges();

      void component['tagSaver'].add('tag', 'new-tag');
      expect(mockHouseholdsSvc.attachTag).toHaveBeenCalledWith('123', 'new-tag', 'tag');

      void component['tagSaver'].remove('tag', 'old-tag');
      expect(mockHouseholdsSvc.detachTag).toHaveBeenCalledWith('123', 'old-tag', 'tag');
    });

    // F5:REC-6: the Households page shows the tags and issues, and these are stored without "Save".
    it.each([
      ['add', 'tag'],
      ['remove', 'tag'],
      ['add', 'issue'],
      ['remove', 'issue'],
    ] as const)('reloads the Households page after %s %s', async (change, type) => {
      await runInit();
      await component['tagSaver'][change](type, 'Donor');
      expect(mockHouseholdsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    });
  });

  // F5:REC-9
  it('"Save & add more" gives an empty form instead of opening the saved household', async () => {
    await setupTestBed('new');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await runInit();
    fixture.detectChanges();
    const search = fixture.nativeElement.querySelector('pc-address-autocomplete input') as HTMLInputElement;
    search.value = '12 Main St';
    search.dispatchEvent(new Event('input'));
    component['payload'].update((p) => ({ ...p, street1: 'Main St', city: 'X', notes: 'dog' }));
    component['form'].street1().markAsDirty();
    component['tags'].set(['donor']);
    fixture.detectChanges();
    const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Save & add more'),
    );
    button?.click();
    await vi.waitFor(() => expect(component['saving']()).toBe(false));
    fixture.detectChanges();

    expect(mockHouseholdsSvc.add).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls).toEqual([]);
    expect(component['payload']()).toMatchObject({ street1: '', city: '', notes: '', lat: 0 });
    expect(component['tags']()).toEqual([]);
    expect(component['unsavedChanges'].dirtyCount()).toBe(0);
    expect(search.value).toBe('');
  });

  it('control: "Create household" still opens the saved household', async () => {
    await setupTestBed('new');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await runInit();
    component['payload'].update((p) => ({ ...p, street1: 'Main St' }));
    component['form'].street1().markAsDirty();
    fixture.detectChanges();
    const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Create household'),
    );
    button?.click();
    await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(['/households', '456']));
  });

  // F5:REC-3: the router keeps this form when only the id in the address changes.
  describe('when the address changes to another household', () => {
    const other = { ...mockHouseholdData, id: '999', street1: 'Second St', notes: 'the other one' };

    beforeEach(async () => {
      await setupTestBed('edit');
      await runInit();
      mockHouseholdsSvc.getById.mockImplementation(async (id: string) => (id === '999' ? other : mockHouseholdData));
    });

    it('loads that household, and saves it and no other', async () => {
      fixture.componentRef.setInput('id', '999');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component['payload']()).toMatchObject({ street1: 'Second St', notes: 'the other one' });
      component['payload'].update((p) => ({ ...p, home_phone: '555-0100' }));
      await component['save']();

      expect(mockHouseholdsSvc.update.mock.calls).toEqual([['999', { home_phone: '555-0100' }]]);
    });

    it('keeps the page, and what was typed for that household, when the save of the first one ends later', async () => {
      let finish: (value: unknown) => void = () => undefined;
      mockHouseholdsSvc.update.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      component['payload'].update((p) => ({ ...p, notes: 'first' }));
      const done = vi.fn();
      const saving = component['save'](done);
      fixture.componentRef.setInput('id', '999');
      fixture.detectChanges();
      await vi.waitFor(() => expect(component['payload']().street1).toBe('Second St'));
      component['payload'].update((p) => ({ ...p, notes: 'typed for the second' }));
      finish(true);
      await saving;

      expect(mockHouseholdsSvc.update.mock.calls).toEqual([['123', { notes: 'first' }]]);
      expect(done).not.toHaveBeenCalled();
      expect(component['payload']().notes).toBe('typed for the second');
      await component['save']();
      expect(mockHouseholdsSvc.update.mock.calls.at(-1)).toEqual(['999', { notes: 'typed for the second' }]);
    });

    it('saves nothing until that household has loaded', async () => {
      mockHouseholdsSvc.getById.mockReturnValue(new Promise(() => undefined));
      fixture.componentRef.setInput('id', '999');
      fixture.detectChanges();

      expect(await component['save']()).toBe(false);
      expect(mockHouseholdsSvc.update).not.toHaveBeenCalled();
    });

    it('shows an error instead of the form when it cannot be loaded', async () => {
      mockHouseholdsSvc.getById.mockRejectedValueOnce(new Error('no connection'));
      fixture.componentRef.setInput('id', '999');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('form')).toBeNull();
      expect(fixture.nativeElement.textContent).toContain('Try again');
      expect(component['payload']().street1).toBe('');
    });
  });

  describe('Delete household', () => {
    const dialogs = { choose: vi.fn(), confirm: vi.fn() };

    beforeEach(async () => {
      vi.resetAllMocks();
      await setupTestBed('edit');
      mockHouseholdsSvc.delete = vi.fn().mockResolvedValue(true);
      Object.assign(mockPersonsSvc, {
        getByHouseholdId: vi.fn().mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]),
        removeHousehold: vi.fn().mockResolvedValue(true),
        deleteMany: vi.fn().mockResolvedValue(true),
      });
      vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      vi.spyOn(TestBed.inject(ConfirmDialogService), 'choose').mockImplementation(dialogs.choose);
      vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockImplementation(dialogs.confirm);
    });

    const deleteButton = (): HTMLButtonElement | undefined =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) =>
        (b.getAttribute('aria-label') ?? b.textContent)?.includes('Delete household'),
      );
    const pressDelete = async (): Promise<void> => {
      await runInit();
      fixture.detectChanges();
      deleteButton()?.click();
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };

    it.each([
      ['keep-people', [], [['p1'], ['p2']], [['123']]],
      ['delete-people', [[['p1', 'p2']]], [], [['123']]],
      [null, [], [], []],
    ])('for the answer "%s" does that with its people', async (answer, deleted, moved, households) => {
      dialogs.choose.mockResolvedValue(answer);
      await pressDelete();
      expect(dialogs.choose).toHaveBeenCalledTimes(1);
      expect(mockPersonsSvc.deleteMany.mock.calls).toEqual(deleted);
      expect(mockPersonsSvc.removeHousehold.mock.calls).toEqual(moved);
      expect(mockHouseholdsSvc.delete.mock.calls).toEqual(households);
    });

    it.each([
      [true, [['123']]],
      [false, []],
    ])('asks also when nobody lives there (%s)', async (answer, households) => {
      mockPersonsSvc.getByHouseholdId.mockResolvedValue([]);
      dialogs.confirm.mockResolvedValue(answer);
      await pressDelete();
      expect(dialogs.confirm).toHaveBeenCalledTimes(1);
      expect(mockHouseholdsSvc.delete.mock.calls).toEqual(households);
    });

    it('keeps the household when its people could not be read, or could not be deleted', async () => {
      dialogs.choose.mockResolvedValue('delete-people');
      mockPersonsSvc.getByHouseholdId.mockRejectedValueOnce(new Error('offline'));
      mockPersonsSvc.deleteMany.mockRejectedValueOnce(new Error('offline'));
      await pressDelete();
      await pressDelete();
      expect(mockPersonsSvc.deleteMany).toHaveBeenCalledTimes(1);
      expect(mockHouseholdsSvc.delete).not.toHaveBeenCalled();
      expect(mockAlertSvc.showError).toHaveBeenCalledTimes(2);
      expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
    });

    it('is offered for a household with an address', async () => {
      await runInit();
      fixture.detectChanges();
      expect(deleteButton()).toBeDefined();
    });

    it('is not offered for the permanent household of the people without an address', async () => {
      mockHouseholdsSvc.getById.mockResolvedValue({ ...mockHouseholdData, is_placeholder: true });
      await runInit();
      fixture.detectChanges();
      expect(component['household']()?.is_placeholder).toBe(true);
      expect(deleteButton()).toBeUndefined();
    });
  });
});
