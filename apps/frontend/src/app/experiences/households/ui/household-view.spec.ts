import { Location } from '@angular/common';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { GOOGLE_MAPS_LOADER } from '@uxcommon/components/map/google-maps-loader';
import { HouseholdsService } from '../services/households-service';
import { HouseholdView } from './household-view';
import { signal } from '@angular/core';
import { CAN_WRITE } from '@uxcommon/write-access';
import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { DeliveriesRequestsService } from '@experiences/deliveries/services/deliveries-requests-service';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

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

let component: HouseholdView;
let fixture: ComponentFixture<HouseholdView>;
let mockHouseholdsSvc: any;
let mockAlertSvc: any;
let mockActivatedRoute: any;
let mockLoader: any;
let mockUserService: any;
let mockPersonsSvc: any;
let mockActivitySvc: any;
let mockCampaignContext: any;
let mockDeliveriesSvc: any;
const user = signal<any>({ tenant_plan: 'movement' });
const canWrite = signal(true);

describe('HouseholdView', () => {
  beforeEach(async () => {
    user.set({ tenant_plan: 'movement' });
    canWrite.set(true);
    mockUserService = {
      getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'Admin' }]),
    };

    mockHouseholdsSvc = {
      getById: vi.fn().mockResolvedValue(mockHouseholdData),
      getPeopleCount: vi.fn().mockResolvedValue(3),
      getLastCanvass: vi.fn().mockResolvedValue(null),
      lookUpOpened: vi.fn(),
    };

    mockPersonsSvc = {
      getByHouseholdId: vi.fn().mockResolvedValue([]),
      getPeopleInHousehold: vi.fn().mockResolvedValue([]),
    };

    mockActivitySvc = {
      getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }),
    };

    mockAlertSvc = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
    };

    mockCampaignContext = {
      ensureLoaded: vi.fn().mockResolvedValue(undefined),
      activeCampaignId: () => 'c1',
      activeCampaign: () => ({ id: 'c1', name: 'Office' }),
      isArchivedContext: () => false,
      // Jurisdiction vocabulary resolved from the active campaign's declared office. Components
      // read these to name electoral areas in the campaign's own word.
      seatLabel: () => 'Ward',
      seatLabelPlural: () => 'Wards',
      subdivisionLabel: () => 'Poll',
      subdivisionLabelPlural: () => 'Polls',
    };

    mockDeliveriesSvc = {
      getSignStatus: vi.fn().mockResolvedValue({ request: null, open_in_other_campaign: null }),
      add: vi.fn().mockResolvedValue({ id: 'dr1' }),
      setStatus: vi.fn().mockResolvedValue({ updated: 1 }),
    };

    mockActivatedRoute = {
      ...NO_ADDRESS_PARAMS,
      snapshot: {
        paramMap: {
          get: vi.fn((key: string) => (key === 'id' ? '123' : null)),
        },
      },
    };

    mockLoader = {
      importLibrary: vi.fn().mockImplementation((name: string) => {
        if (name === 'marker') {
          return Promise.resolve({
            AdvancedMarkerElement: vi.fn().mockImplementation(() => ({})),
          });
        }
        return Promise.resolve({
          Map: vi.fn().mockImplementation(() => ({})),
        });
      }),
    };

    // Mock global google maps namespace
    global.google = {
      maps: {
        Map: vi.fn().mockImplementation(() => ({})),
        Marker: vi.fn().mockImplementation(() => ({})),
        marker: {
          AdvancedMarkerElement: vi.fn().mockImplementation(() => ({})),
        },
      },
    } as any;

    await TestBed.configureTestingModule({
      imports: [HouseholdView],
      providers: [
        provideRouter([]),
        { provide: HouseholdsService, useValue: mockHouseholdsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: GOOGLE_MAPS_LOADER, useValue: mockLoader },
        { provide: UserService, useValue: mockUserService },
        { provide: AuthService, useValue: { getUserSignal: () => user } },
        { provide: CAN_WRITE, useValue: canWrite },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: CampaignContextService, useValue: mockCampaignContext },
        { provide: DeliveriesRequestsService, useValue: mockDeliveriesSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HouseholdView);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', '123');
    fixture.detectChanges();
  });

  describe('address lookup when the page is opened', () => {
    const notLookedUp = { ...mockHouseholdData, lat: null, lng: null, geocoding_status: 'skipped' };
    const located = { ...mockHouseholdData, geocoding_status: 'success' };

    afterEach(() => vi.useRealTimers());

    async function open(record: unknown): Promise<void> {
      vi.useFakeTimers();
      mockHouseholdsSvc.getById.mockReset().mockResolvedValueOnce(record).mockResolvedValue(located);
      await component['loadAllData']('123');
      await vi.advanceTimersByTimeAsync(0);
    }

    it('looks the address up and shows the pin without a reload', async () => {
      mockHouseholdsSvc.lookUpOpened.mockResolvedValue({ geocoding_status: 'pending', geocoding_over_limit: false });
      await open(notLookedUp);

      expect(mockHouseholdsSvc.lookUpOpened).toHaveBeenCalledExactlyOnceWith('123');
      expect(component['household']()?.geocoding_status).toBe('pending');
      expect(component['hasMap']()).toBe(false);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(component['hasMap']()).toBe(true);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(mockHouseholdsSvc.getById).toHaveBeenCalledTimes(2);
    });

    it('shows the pin of an official address file also when the lookups are used up', async () => {
      mockHouseholdsSvc.lookUpOpened.mockResolvedValue({ geocoding_status: 'pending', geocoding_over_limit: true });
      await open(notLookedUp);
      expect(component['waitingForDailyLimit']()).toBe(true);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(component['hasMap']()).toBe(true);
      expect(component['waitingForDailyLimit']()).toBe(false);
    });

    it('stops asking when the address really waits for a later day', async () => {
      mockHouseholdsSvc.lookUpOpened.mockResolvedValue({ geocoding_status: 'pending', geocoding_over_limit: true });
      vi.useFakeTimers();
      const waiting = { ...notLookedUp, geocoding_status: 'pending', geocoding_over_limit: true };
      mockHouseholdsSvc.getById.mockReset().mockResolvedValue(waiting);
      await component['loadAllData']('123');
      await vi.advanceTimersByTimeAsync(600_000);
      const calls = mockHouseholdsSvc.getById.mock.calls.length;
      await vi.advanceTimersByTimeAsync(600_000);

      expect(component['waitingForDailyLimit']()).toBe(true);
      expect(mockHouseholdsSvc.getById).toHaveBeenCalledTimes(calls);
    });

    it('says when the pin is not at the exact door, and asks for a better one', async () => {
      mockHouseholdsSvc.lookUpOpened.mockResolvedValue({ geocoding_status: 'success', geocoding_over_limit: false });
      const electoral_areas = [{ set_label: 'Ridings', name: 'Ottawa Centre', unconfirmed: true }];
      await open({ ...located, type: 'approximate', electoral_areas });
      fixture.detectChanges();
      expect(mockHouseholdsSvc.lookUpOpened).toHaveBeenCalledOnce();
      expect(fixture.nativeElement.textContent).toContain('Ottawa Centre (not confirmed)');
      expect(fixture.nativeElement.textContent).toContain('close to a border');
      expect(fixture.nativeElement.textContent).toContain('Approximate location');
      expect(fixture.nativeElement.textContent).toContain('near this address, not at the exact door');
    });

    it.each([
      ['with the Campaign add-on', { tenant_plan: 'movement', tenant_campaign_addon: true }, true, notLookedUp],
      ['on Grassroots', { tenant_plan: 'grassroots' }, true, notLookedUp],
      ['for a Viewer', { tenant_plan: 'movement' }, false, notLookedUp],
      ['for a located household', { tenant_plan: 'movement' }, true, located],
      ['for a failed address', { tenant_plan: 'movement' }, true, { ...notLookedUp, geocoding_status: 'failed' }],
    ])('asks for nothing %s', async (_case, who, mayWrite, record) => {
      user.set(who);
      canWrite.set(mayWrite);
      await open(record);

      expect(mockHouseholdsSvc.lookUpOpened).not.toHaveBeenCalled();
    });
  });

  it('should initialize and load household details, people count, and last canvass', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component).toBeTruthy();
    expect(component['id']()).toBe('123');
    // F5:REC-15: the page reports a failure itself, and only while this record is still wanted.
    expect(mockHouseholdsSvc.getById).toHaveBeenCalledWith('123', { skipErrorHandler: true });
    expect(mockHouseholdsSvc.getPeopleCount).toHaveBeenCalledWith('123');
    expect(mockHouseholdsSvc.getLastCanvass).toHaveBeenCalledWith('123');

    expect(component['household']()).toEqual(mockHouseholdData);
    expect(component['peopleCount']()).toBe(3);
    expect(component['addressString']()).toBe('1600 Amphitheatre Pkwy, Mountain View, CA');
  });

  it('adds a "Canvassed" segment to the subtitle only when a knock exists', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    // No canvass mocked → subtitle has no "Canvassed" segment.
    expect(component['subtitle']()).not.toContain('Canvassed');

    component['lastCanvass'].set({
      knocked_at: new Date('2026-05-02T12:00:00Z'),
      canvasser_name: 'Dana',
      outcome: 'home',
    });
    expect(component['subtitle']()).toContain('Canvassed');
    // The endpoint's outcome and canvasser fields render too — they used to be discarded.
    expect(component['subtitle']()).toContain('by Dana: home');

    // "conversation" reads as "spoke" in the subtitle.
    component['lastCanvass'].set({
      knocked_at: new Date('2026-05-02T12:00:00Z'),
      canvasser_name: null,
      outcome: 'conversation',
    });
    expect(component['subtitle']()).toContain('spoke');
    expect(component['subtitle']()).not.toContain('by ');
  });

  it('should format addressString from individual fields when formatted_address is empty', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['household'].set({
      ...mockHouseholdData,
      formatted_address: '',
      apt: '2B',
      street_num: '10',
      street1: 'Pine St',
      street2: '',
      city: 'Seattle',
      state: 'WA',
      zip: '98101',
      country: 'USA',
    });
    fixture.detectChanges();

    expect(component['addressString']()).toBe('Apt 2B 10 Pine St, Seattle, WA, 98101, USA');
  });

  describe('when the record changes', () => {
    const NEXT_ID = '999';
    let dialogs: ConfirmDialogService;

    beforeEach(async () => {
      mockHouseholdsSvc.getById.mockImplementation((id: string) =>
        Promise.resolve(id === NEXT_ID ? { ...mockHouseholdData, id, street1: 'Next Street' } : mockHouseholdData),
      );
      mockHouseholdsSvc.delete = vi.fn().mockResolvedValue(true);
      mockHouseholdsSvc.triggerRefresh = vi.fn();
      mockPersonsSvc.deleteMany = vi.fn().mockResolvedValue(true);
      mockPersonsSvc.triggerRefresh = vi.fn();
      dialogs = TestBed.inject(ConfirmDialogService);
      vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      await fixture.whenStable();
      fixture.detectChanges();
    });

    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const moveOn = async () => {
      fixture.componentRef.setInput('id', NEXT_ID);
      await settle();
    };
    const heading = () => (fixture.nativeElement as HTMLElement).querySelector('h1')?.textContent?.trim();

    // F5:REC-1, F4:SHR-1
    it('deletes the household the question was asked about, with its people', async () => {
      mockPersonsSvc.getByHouseholdId.mockResolvedValue([{ id: 'p1' }]);
      const deleting = component['deleteHousehold']();
      await vi.waitFor(() => expect(dialogs.isOpenSignal()).toBe(true));
      await moveOn();
      // Item 305: the next household is on screen, so the question itself names this one.
      expect(heading()).toContain('Next Street');
      expect(dialogs.stateSignal()?.title).toBe('Delete “Apt Suite 100 1600 Amphitheatre Pkwy”?');
      expect(dialogs.stateSignal()?.message).toContain('1 person lives in this household.');
      dialogs.ok('delete-people');
      await deleting;
      expect(mockPersonsSvc.getByHouseholdId.mock.calls).toEqual([['123', { columns: ['id'] }]]);
      expect(mockPersonsSvc.deleteMany).toHaveBeenCalledWith(['p1']);
      expect(mockHouseholdsSvc.delete.mock.calls).toEqual([['123']]);
      // S7:UI-4: the People page in memory shows these people and their address.
      expect(mockPersonsSvc.triggerRefresh).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['keep-people', [['p1'], ['p2']], [['123']]],
      ['', [], []],
    ] as const)('deletes nobody for the answer "%s"', async (answer, moved, households) => {
      mockPersonsSvc.getByHouseholdId.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
      mockPersonsSvc.removeHousehold = vi.fn().mockResolvedValue(true);
      const deleting = component['deleteHousehold']();
      await vi.waitFor(() => expect(dialogs.isOpenSignal()).toBe(true));
      if (answer) dialogs.ok(answer);
      else dialogs.cancel();
      await deleting;
      expect(mockPersonsSvc.deleteMany).not.toHaveBeenCalled();
      expect(mockPersonsSvc.removeHousehold.mock.calls).toEqual(moved);
      expect(mockHouseholdsSvc.delete.mock.calls).toEqual(households);
    });

    it('control: deletes the next household once it is on screen', async () => {
      await moveOn();
      expect(heading()).toContain('Next Street');
      const deleting = component['deleteHousehold']();
      await vi.waitFor(() => expect(dialogs.isOpenSignal()).toBe(true));
      dialogs.ok();
      await deleting;
      expect(mockHouseholdsSvc.delete.mock.calls).toEqual([[NEXT_ID]]);
    });

    // F5:REC-2
    it('takes the previous household off the screen when the next one cannot be loaded', async () => {
      mockHouseholdsSvc.getById.mockRejectedValueOnce(new Error('network'));
      await moveOn();
      expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Amphitheatre');
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('We couldn’t load this household.');
      // Item 304: "No Address Assigned" is a statement about a household, and none is on screen.
      expect(heading()).toBe('Household');
      expect(component['crumbs']().at(-1)).toEqual({ label: 'Household' });
      await component['deleteHousehold']();
      expect(mockPersonsSvc.getByHouseholdId).not.toHaveBeenCalled();
      expect(mockHouseholdsSvc.delete).not.toHaveBeenCalled();
    });

    it('loads the household on Try again', async () => {
      mockHouseholdsSvc.getById.mockRejectedValueOnce(new Error('network'));
      await moveOn();
      const page = fixture.nativeElement as HTMLElement;
      const calls = mockHouseholdsSvc.getById.mock.calls.length;
      Array.from(page.querySelectorAll('button'))
        .find((b) => b.textContent?.trim() === 'Try again')
        ?.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(page.textContent).not.toContain('We couldn’t load this household.');
      });
      expect(mockHouseholdsSvc.getById).toHaveBeenCalledTimes(calls + 1);
    });

    // Items 304, 305
    it('still says when a household on screen has no address, also in the delete question', async () => {
      const noAddress = { id: NEXT_ID, country: null, notes: null };
      mockHouseholdsSvc.getById.mockResolvedValue(noAddress);
      await moveOn();
      expect(heading()).toBe('No Address Assigned');
      const deleting = component['deleteHousehold']();
      await vi.waitFor(() => expect(dialogs.isOpenSignal()).toBe(true));
      expect(dialogs.stateSignal()?.title).toBe('Delete the household without an address?');
      dialogs.cancel();
      await deleting;
      expect(mockHouseholdsSvc.delete).not.toHaveBeenCalled();
    });

    it('does not keep the number of people of the previous household', async () => {
      expect(component['peopleCount']()).toBe(3);
      mockHouseholdsSvc.getPeopleCount.mockRejectedValueOnce(new Error('network'));
      await moveOn();
      expect(heading()).toContain('Next Street');
      expect(component['subtitle']()).not.toContain('3 people');
    });

    // A04-12: a page opened directly or reloaded has the household before the selected campaign.
    it('asks about the area of the selected campaign, also when that arrives after the household', async () => {
      let active: string | null = null;
      let loaded: () => void = () => undefined;
      Object.assign(mockCampaignContext, {
        activeCampaignId: () => active,
        ensureLoaded: () => new Promise<void>((resolve) => (loaded = resolve)),
      });
      mockHouseholdsSvc.getSeatStatus = vi.fn().mockResolvedValue('in');
      await moveOn();
      expect(heading()).toContain('Next Street');
      active = 'c2';
      loaded();
      await vi.waitFor(() => expect(component['seatStatus']()).toBe('in'));
      expect(mockHouseholdsSvc.getSeatStatus.mock.calls).toEqual([[NEXT_ID, 'c2']]);
    });

    // F5:REC-7
    it('does not show a late answer about the area of the previous household', async () => {
      let answer: (status: string) => void = () => undefined;
      mockHouseholdsSvc.getSeatStatus = vi.fn((id: string) =>
        id === NEXT_ID ? new Promise((resolve) => (answer = resolve)) : Promise.resolve('outside'),
      );
      await moveOn();
      fixture.componentRef.setInput('id', '123');
      await settle();
      expect(component['seatStatus']()).toBe('outside');
      answer('in');
      await settle();
      expect(component['seatStatus']()).toBe('outside');
    });

    // F5:REC-8, F5:REC-15
    it.each(['loads', 'fails'])(
      'changes no address and shows no message when the household %s after the page is left',
      async (end) => {
        let resolve: (row: unknown) => void = () => undefined;
        let reject: (e: unknown) => void = () => undefined;
        const slow = new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        });
        mockHouseholdsSvc.getById.mockReturnValueOnce(slow);
        fixture.componentRef.setInput('id', NEXT_ID);
        fixture.detectChanges();
        const replace = vi.spyOn(TestBed.inject(Location), 'replaceState');
        fixture.destroy();
        if (end === 'loads') resolve({ ...mockHouseholdData, slug: 'next-street' });
        else reject(new Error('network'));
        await slow.catch(() => undefined);
        await Promise.resolve();
        expect(replace).not.toHaveBeenCalled();
        expect(mockAlertSvc.showError).not.toHaveBeenCalled();
      },
    );
  });

  // C1:FIELD-1
  describe('a household marked do not contact at the door', () => {
    const MARKED = {
      ...mockHouseholdData,
      do_not_contact: true,
      do_not_contact_at: new Date(2026, 11, 3, 12),
      do_not_contact_by: 'Sam Volunteer',
    };
    const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

    it('says so until the mark is removed, and only for that household', async () => {
      expect(text()).not.toContain('Do not contact this household');
      mockHouseholdsSvc.getById.mockResolvedValue(MARKED);
      await component['loadAllData']('123');
      fixture.detectChanges();
      expect(text()).toContain('Do not contact this household');
      expect(text()).toContain('Sam Volunteer');

      // The answer to a removal on a household the page has since left.
      component['onDoNotContactCleared']('999');
      fixture.detectChanges();
      expect(text()).toContain('Do not contact this household');

      component['onDoNotContactCleared']('123');
      fixture.detectChanges();
      expect(text()).not.toContain('Do not contact this household');
    });
  });
});
