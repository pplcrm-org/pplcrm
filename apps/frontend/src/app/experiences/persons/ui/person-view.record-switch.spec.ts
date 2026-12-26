import { Location } from '@angular/common';
import { ErrorHandler, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { DeliveriesRequestsService } from '@experiences/deliveries/services/deliveries-requests-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../auth/auth-service';
import { ConnectionsService } from '../../../services/api/connections-service';
import { DonationsService } from '../../../services/api/donations-service';
import { EventsService } from '../../../services/api/events-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { CampaignContextService } from '../../../services/campaign-context.service';
import { RecordNavigationService } from '../../../services/record-navigation.service';
import { UserService } from '../../../services/user.service';
import { CampaignsService } from '../../campaigns/services/campaigns-service';
import { HouseholdsService } from '../../households/services/households-service';
import { PersonsService } from '../services/persons-service';
import { PersonView } from './person-view';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

const ANN = {
  id: '1',
  first_name: 'Ann',
  last_name: 'Able',
  household_id: '11',
  createdby_id: 'u1',
  slug: 'ann-able-aaaa-aaaa',
};
const BOB = { id: '2', first_name: 'Bob', last_name: 'Baker', household_id: '22', slug: 'bob-baker-bbbb-bbbb' };

function deferred<T>() {
  let resolve: (v: T) => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Moving from one person to the next, and leaving the page, while requests are still running. */
describe('PersonView when the record changes', () => {
  let fixture: ComponentFixture<PersonView>;
  let persons: Record<
    'getById' | 'getTags' | 'getActivity' | 'getPeopleInHousehold' | 'delete' | 'triggerRefresh',
    ReturnType<typeof vi.fn>
  >;
  let households: Record<'getById' | 'getSeatStatus', ReturnType<typeof vi.fn>>;
  let donations: Record<
    'getStats' | 'getHistory' | 'getPersonPledges' | 'getPortalLinkStatus' | 'checkEligibility' | 'createCheckout',
    ReturnType<typeof vi.fn>
  >;
  let users: { getUsers: ReturnType<typeof vi.fn> };
  let alerts: Record<'showError' | 'showSuccess' | 'showInfo', ReturnType<typeof vi.fn>>;
  let dialogs: ConfirmDialogService;
  let navigate: ReturnType<typeof vi.fn>;
  let uncaught: string[];

  beforeEach(async () => {
    sessionStorage.clear();
    uncaught = [];
    alerts = { showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() };
    users = { getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'Uma' }]) };
    households = {
      getById: vi.fn(async (id: string) => ({ id, street1: `Street ${id}`, country: 'CA', state: 'ON' })),
      getSeatStatus: vi.fn().mockResolvedValue(null),
    };
    persons = {
      getById: vi.fn(async (id: string) => (id === '1' ? ANN : BOB)),
      getTags: vi.fn().mockResolvedValue([]),
      getActivity: vi.fn().mockResolvedValue({ emails: [], newsletters: [] }),
      getPeopleInHousehold: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
    };
    donations = {
      getStats: vi.fn().mockResolvedValue(null),
      getHistory: vi.fn().mockResolvedValue([]),
      getPersonPledges: vi.fn().mockResolvedValue([]),
      getPortalLinkStatus: vi.fn().mockResolvedValue({ live_count: 0 }),
      checkEligibility: vi.fn().mockResolvedValue({ eligible: true }),
      createCheckout: vi.fn().mockResolvedValue({}),
    };
    await TestBed.configureTestingModule({
      imports: [PersonView],
      providers: [
        provideRouter([]),
        { provide: ErrorHandler, useValue: { handleError: (e: unknown) => uncaught.push(String(e)) } },
        { provide: AlertService, useValue: alerts },
        { provide: UserService, useValue: users },
        { provide: HouseholdsService, useValue: households },
        { provide: PersonsService, useValue: persons },
        { provide: VolunteerService, useValue: { getHistoryForPerson: vi.fn().mockResolvedValue([]) } },
        {
          provide: ActivatedRoute,
          useValue: {
            ...NO_ADDRESS_PARAMS,
            snapshot: { queryParams: {}, pathFromRoot: [{ url: [{ path: 'people' }] }, { url: [{ path: '1' }] }] },
          },
        },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: DonationsService, useValue: donations },
        {
          provide: CampaignsService,
          useValue: {
            getPersonFacts: vi.fn().mockResolvedValue([]),
            getPersonSubscriptions: vi.fn().mockResolvedValue({ subscriptions: [], do_not_contact: false }),
          },
        },
        { provide: EventsService, useValue: { getHistoryForPerson: vi.fn().mockResolvedValue([]) } },
        {
          provide: ConnectionsService,
          useValue: { countForPerson: vi.fn().mockResolvedValue(0), getForPerson: vi.fn().mockResolvedValue([]) },
        },
        {
          provide: TagsService,
          useValue: { getAll: vi.fn().mockResolvedValue({ rows: [] }), refreshCount: signal(0) },
        },
        {
          provide: CampaignContextService,
          useValue: {
            ensureLoaded: vi.fn().mockResolvedValue(undefined),
            activeCampaignId: () => 'c1',
            activeCampaign: () => ({ id: 'c1', name: 'Office' }),
            isArchivedContext: () => false,
            seatLabel: () => 'Ward',
          },
        },
        {
          provide: DeliveriesRequestsService,
          useValue: { getSignStatus: vi.fn().mockResolvedValue({ request: null }) },
        },
        { provide: AuthService, useValue: { getUserSignal: () => signal(null) } },
        { provide: TasksService, useValue: { getForPerson: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
      ],
    }).compileComponents();
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true) as unknown as typeof navigate;
    dialogs = TestBed.inject(ConfirmDialogService);
    TestBed.inject(RecordNavigationService).setContext('/people', ['1', '2'], 2);
    fixture = TestBed.createComponent(PersonView);
    fixture.componentRef.setInput('id', '1');
  });

  const page = () => fixture.nativeElement as HTMLElement;
  const heading = () => page().querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim();
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const moveTo = async (id: string) => {
    fixture.componentRef.setInput('id', id);
    await settle();
  };
  const deleteAndConfirm = async (whileAsking: () => Promise<void> = async () => undefined) => {
    const button = Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Delete person');
    if (!button) throw new Error('No Delete button on the page');
    button.click();
    await settle();
    await whileAsking();
    if (dialogs.isOpenSignal()) dialogs.ok();
    await settle();
  };

  // F5:REC-1, F4:SHR-1
  it('deletes the person the question was asked about when the page moves on before the answer', async () => {
    await settle();
    let question: string | undefined;
    await deleteAndConfirm(async () => {
      await moveTo('2');
      question = dialogs.stateSignal()?.title;
    });
    expect(persons.delete.mock.calls).toEqual([['1']]);
    // Item 305: Bob is on screen behind the question, so the question itself names Ann.
    expect(question).toBe('Delete “Ann Able”?');
  });

  // Item 305
  it.each([
    [{ first_name: null, last_name: '', email: 'ann@example.com' }, 'Delete “ann@example.com”?'],
    [{ first_name: null, last_name: '', mobile: '613 555 0100' }, 'Delete “613 555 0100”?'],
    [{ first_name: null, last_name: '' }, 'Delete the person without a name?'],
  ])('names a person without a name by what is known about them', async (known, title) => {
    persons.getById.mockResolvedValue({ ...ANN, ...known });
    await settle();
    let question: string | undefined;
    await deleteAndConfirm(async () => {
      question = dialogs.stateSignal()?.title;
    });
    expect(question).toBe(title);
  });

  it('control: deletes the next person once that person is on screen', async () => {
    await settle();
    await moveTo('2');
    expect(heading()).toBe('Bob Baker');
    await deleteAndConfirm();
    expect(persons.delete.mock.calls).toEqual([['2']]);
  });

  // F5:REC-2
  describe('while the next person loads', () => {
    beforeEach(async () => {
      await settle();
      persons.getById.mockReturnValueOnce(new Promise(() => undefined));
      await moveTo('2');
    });

    it('keeps the previous person on screen, and Delete removes that person', async () => {
      expect(heading()).toBe('Ann Able');
      await deleteAndConfirm();
      expect(persons.delete.mock.calls).toEqual([['1']]);
    });

    it('opens the edit page of the person on screen', async () => {
      fixture.componentInstance['editPerson']();
      expect(navigate.mock.calls.at(-1)?.[0]).toEqual(['..', '1', 'edit']);
    });

    it('takes a donation for the person on screen', async () => {
      const view = fixture.componentInstance;
      view['openCollectDonation']();
      view['donationAmount'].set(20);
      await view['submitDonation']();
      expect(donations.checkEligibility).toHaveBeenCalledWith(expect.objectContaining({ personId: '1' }));
      expect(donations.createCheckout).toHaveBeenCalledWith(expect.objectContaining({ personId: '1' }));
    });
  });

  // F5:REC-2
  it('takes the previous person off the screen when the next one cannot be loaded', async () => {
    donations.getHistory.mockResolvedValue([{ id: 'd1', status: 'succeeded' }]);
    await settle();
    await vi.waitFor(() => expect(fixture.componentInstance['statusChip']()).toBe('Donor'));
    persons.getById.mockRejectedValueOnce(new Error('network'));
    await moveTo('2');

    expect(heading()).toBe('Person');
    expect(page().textContent).toContain('We couldn’t load this person.');
    expect(fixture.componentInstance['statusChip']()).toBeNull();
    // The page says it, so there is no second message.
    expect(alerts.showError).not.toHaveBeenCalled();
    await deleteAndConfirm();
    expect(persons.delete).not.toHaveBeenCalled();
  });

  it('loads the person on Try again', async () => {
    await settle();
    persons.getById.mockRejectedValueOnce(new Error('network'));
    await moveTo('2');
    const again = [...page().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Try again');
    again?.click();
    await vi.waitFor(async () => {
      await settle();
      expect(page().textContent).not.toContain('We couldn’t load this person.');
    });
    expect(persons.getById.mock.calls.at(-1)?.[0]).toBe('2');
  });

  it('keeps the person when the page comes back to them and that second load fails', async () => {
    await settle();
    persons.getById.mockReturnValueOnce(new Promise(() => undefined));
    await moveTo('2');
    persons.getById.mockRejectedValueOnce(new Error('network'));
    await moveTo('1');
    expect(heading()).toBe('Ann Able');
  });

  it('closes a donation window left open for the previous person', async () => {
    await settle();
    fixture.componentInstance['openCollectDonation']();
    await moveTo('2');
    expect(fixture.componentInstance['showDonationModal']()).toBe(false);
  });

  it('does not take the next person to a payment page for the previous one', async () => {
    const slow = deferred<{ eligible: boolean }>();
    donations.checkEligibility.mockReturnValueOnce(slow.promise);
    await settle();
    const view = fixture.componentInstance;
    await vi.waitFor(() => expect(view['householdResource'].hasValue()).toBe(true));
    view['openCollectDonation']();
    view['donationAmount'].set(20);
    const submitting = view['submitDonation']();
    expect(donations.checkEligibility).toHaveBeenCalledTimes(1);
    await moveTo('2');
    view['openCollectDonation']();
    slow.resolve({ eligible: true });
    await submitting;
    expect(donations.createCheckout).not.toHaveBeenCalled();
    expect(view['showDonationModal']()).toBe(true);
  });

  // F5:REC-8
  it('does not change the address of the next page when the person loads after the page is left', async () => {
    const slow = deferred<unknown>();
    persons.getById.mockReturnValueOnce(slow.promise);
    fixture.detectChanges();
    const replace = vi.spyOn(TestBed.inject(Location), 'replaceState');
    fixture.destroy();
    slow.resolve(ANN);
    await slow.promise;
    await Promise.resolve();
    expect(replace.mock.calls).toEqual([]);
  });

  // F5:REC-7
  describe('the answer about the electoral area', () => {
    // A04-12: a page opened directly or reloaded has the person before the selected campaign.
    it('is asked for the selected campaign, also when that arrives after the person', async () => {
      let active: string | null = null;
      const loaded = deferred<undefined>();
      Object.assign(TestBed.inject(CampaignContextService), {
        activeCampaignId: () => active,
        ensureLoaded: () => loaded.promise,
      });
      fixture.detectChanges();
      await vi.waitFor(() => expect(heading()).toBe('Ann Able'));
      active = 'c2';
      loaded.resolve(undefined);
      await vi.waitFor(() => expect(households.getSeatStatus).toHaveBeenCalled());
      expect(households.getSeatStatus.mock.calls.map(([, campaign]) => campaign)).toEqual(['c2']);
    });

    it('of the previous person is not shown on the next one when it arrives late', async () => {
      const slow = deferred<string>();
      households.getSeatStatus.mockResolvedValue('outside').mockReturnValueOnce(slow.promise);
      fixture.detectChanges();
      await vi.waitFor(() => expect(households.getSeatStatus).toHaveBeenCalledTimes(1));
      fixture.componentRef.setInput('id', '2');
      fixture.detectChanges();
      await vi.waitFor(() => expect(fixture.componentInstance['seatStatus']()).toBe('outside'));
      slow.resolve('in');
      await settle();
      expect(fixture.componentInstance['seatStatus']()).toBe('outside');
    });

    it('does not stay on the page while the next person’s answer is on its way', async () => {
      households.getSeatStatus.mockReturnValue(new Promise(() => undefined)).mockResolvedValueOnce('in');
      await settle();
      await vi.waitFor(() => expect(fixture.componentInstance['seatStatus']()).toBe('in'));
      fixture.componentRef.setInput('id', '2');
      fixture.detectChanges();
      await vi.waitFor(() => expect(fixture.componentInstance['person']()?.id).toBe('2'));
      expect(fixture.componentInstance['seatStatus']()).toBeNull();
    });
  });

  // F5:REC-15
  describe('when the load of a person already left ends late', () => {
    const endLoadOfAnn = async (outcome: 'loads' | 'fails') => {
      const slow = deferred<unknown>();
      persons.getById.mockReturnValueOnce(slow.promise);
      fixture.detectChanges();
      await moveTo('2');
      expect(heading()).toBe('Bob Baker');
      if (outcome === 'loads') slow.resolve(ANN);
      else slow.reject(new Error('the load of Ann failed'));
      await settle();
    };

    it('control: says nothing when it succeeds', async () => {
      await endLoadOfAnn('loads');
      expect(alerts.showError.mock.calls).toEqual([]);
      expect(heading()).toBe('Bob Baker');
    });

    it('says nothing when it fails', async () => {
      await endLoadOfAnn('fails');
      expect(alerts.showError.mock.calls).toEqual([]);
      expect(heading()).toBe('Bob Baker');
    });

    it('says nothing when the whole page was left', async () => {
      const slow = deferred<unknown>();
      persons.getById.mockReturnValueOnce(slow.promise);
      fixture.detectChanges();
      fixture.destroy();
      slow.reject(new Error('the load of Ann failed'));
      await slow.promise.catch(() => undefined);
      await Promise.resolve();
      expect(alerts.showError.mock.calls).toEqual([]);
    });
  });

  // P2:FE-1, F5:REC-12
  describe('the names of team members', () => {
    it('control: are shown when the list loads', async () => {
      await settle();
      await vi.waitFor(() => expect(fixture.componentInstance['getUserName']('u1')).toBe('Uma'));
    });

    it('do not stop the page from being drawn when the list fails to load', async () => {
      users.getUsers.mockRejectedValue(new Error('pool timeout'));
      await settle();
      await vi.waitFor(() => expect(fixture.componentInstance['person']()).not.toBeNull());
      await settle();
      expect(uncaught).toEqual([]);
      expect(fixture.componentInstance['getUserName']('u1')).toBe('?');
      expect(page().querySelector('pc-person-campaign-facts')).not.toBeNull();
      expect(page().querySelector('pc-tabs')).not.toBeNull();
    });
  });
});
