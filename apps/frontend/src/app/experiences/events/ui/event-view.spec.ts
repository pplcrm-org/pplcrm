import { TRPCClientError } from '@trpc/client';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EventViewComponent } from './event-view';
import { EventsFrontendService } from '../services/events-frontend-service';
import { EventsService } from '../../../services/api/events-service';
import { PersonsService } from '../../persons/services/persons-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { signal } from '@angular/core';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { downloadCsv } from '../../../shared/csv-download';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

vi.mock('../../../shared/csv-download', () => ({ downloadCsv: vi.fn() }));

const mockEventData = {
  id: '1',
  name: 'Town Hall',
  slug: 'town-hall',
  description: 'Community town hall meeting',
  location_address: '123 Main St',
  start_time: '2026-08-01T18:00:00Z',
  end_time: '2026-08-01T20:00:00Z',
  capacity: 10,
  is_published: true,
};

let component: EventViewComponent;
let fixture: ComponentFixture<EventViewComponent>;
let mockEventsFrontendSvc: any;
let mockEventsSvc: any;
let mockPersonsSvc: any;
let mockAlertSvc: any;
let mockActivatedRoute: any;
let mockActivitySvc: any;
let mockDialogSvc: any;
let mockRouter: any;

describe('EventViewComponent', () => {
  beforeEach(async () => {
    mockEventsFrontendSvc = {
      getById: vi.fn().mockResolvedValue(mockEventData),
      delete: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
    };

    mockEventsSvc = {
      getTicketTypes: vi.fn().mockResolvedValue([{ id: 't1', name: 'General', price_cents: 2000 }]),
      getRegistrations: vi
        .fn()
        .mockResolvedValue([{ id: 'r1', person_id: 'p1', first_name: 'Jane', last_name: 'Doe', status: 'registered' }]),
      addRegistration: vi.fn(),
      checkIn: vi.fn(),
      checkInOverCapacity: vi.fn(),
      updateRegistration: vi.fn(),
      deleteRegistration: vi.fn(),
    };

    mockPersonsSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    };

    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };

    mockActivatedRoute = {
      ...NO_ADDRESS_PARAMS,
      snapshot: {
        pathFromRoot: [],
        paramMap: { get: vi.fn((key: string) => (key === 'id' ? '1' : null)) },
      },
    };

    mockActivitySvc = { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) };
    mockDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
    mockRouter = { navigate: vi.fn(), currentNavigation: () => null, url: '/events/pages/1' };

    await TestBed.configureTestingModule({
      imports: [EventViewComponent],
      providers: [
        provideRouter([]),
        { provide: Router, useValue: mockRouter },
        { provide: EventsFrontendService, useValue: mockEventsFrontendSvc },
        { provide: EventsService, useValue: mockEventsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        {
          provide: AuthService,
          useValue: {
            getUser: vi.fn().mockReturnValue({ tenant_slug: 'testorg' }),
            // No plan: the door check-in link panel on this page shows its plan note and loads nothing.
            getUserSignal: () => signal({ tenant_slug: 'testorg' }),
          },
        },
        {
          provide: SettingsService,
          useValue: { snapshotSignal: signal<Record<string, unknown>>({ 'organization.currency': 'GBP' }) },
        },
      ],
    })
      .overrideComponent(EventViewComponent, {
        set: { providers: [{ provide: EventsService, useValue: mockEventsSvc }] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(EventViewComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', '1');
    fixture.detectChanges();
  });

  it('should load event details, ticket types, and registrations', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    // F5:REC-15: the page reports a failure itself, and only while this record is still wanted.
    expect(mockEventsFrontendSvc.getById).toHaveBeenCalledWith('1', { skipErrorHandler: true });
    expect(mockEventsSvc.getTicketTypes).toHaveBeenCalledWith('1', { skipErrorHandler: true });
    expect(mockEventsSvc.getRegistrations).toHaveBeenCalledWith('1', { skipErrorHandler: true });

    expect(component['event']()).toEqual(mockEventData);
    expect(component['ticketTypes']()).toEqual([{ id: 't1', name: 'General', price_cents: 2000 }]);
    expect(component['registrations']()).toHaveLength(1);
  });

  it("shows ticket prices in the workspace's currency, on the page and in the attendee file", async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('£20.00');
    expect(text).not.toContain('$');

    const person = { first_name: 'Jane', last_name: 'Doe', status: 'registered' };
    component['registrations'].set([
      { ...person, id: 'r1', ticket_price_cents: 2000 },
      { ...person, id: 'r2', ticket_price_cents: null },
    ]);
    component['exportCsv']();
    const [, rows] = vi.mocked(downloadCsv).mock.lastCall ?? [];
    expect(rows?.slice(1).map((row) => row[5])).toEqual(['£20.00', 'Free']);
  });

  it('writes the status in the attendee file as the page does', async () => {
    await fixture.whenStable();
    component['registrations'].set([
      { id: 'r1', status: 'no_show' },
      { id: 'r2', status: 'attended' },
    ]);
    component['exportCsv']();
    const [, rows] = vi.mocked(downloadCsv).mock.lastCall ?? [];
    expect(rows?.slice(1).map((row) => row[6])).toEqual(['No show', 'Attended']);
  });

  it('says that the event could not be loaded, not that it was deleted, and tries again', async () => {
    await fixture.whenStable();
    mockEventsFrontendSvc.getById.mockRejectedValueOnce(new TypeError('offline'));
    fixture.componentRef.setInput('id', '2');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.textContent).toContain('We couldn’t load this event.');
    expect(page.textContent).not.toContain('It may have been deleted');
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    page.querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.textContent).toContain('Town Hall');
  });

  // Finding 12: a saved change was reported as failed when only the list could not be read again.
  describe('a change to a registration', () => {
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const row = (): HTMLTableRowElement | null => page().querySelector('tbody tr');
    const control = (label: string): HTMLButtonElement | HTMLSelectElement | null =>
      page().querySelector(`[aria-label="${label}"]`);
    const jane = (): any => component['registrations']()[0];

    beforeEach(async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    });

    it.each([
      ['checking in', () => component['checkIn'](jane()), 'attended'],
      ['changing the status', () => component['updateStatus'](jane(), 'no_show'), 'no_show'],
      ['removing', () => component['deleteRegistration'](jane()), undefined],
    ])('%s: is on screen and not reported as failed when the list cannot be read again', async (_what, act, status) => {
      mockEventsSvc.getRegistrations.mockRejectedValueOnce(new TypeError('offline'));
      await act();
      expect(jane()?.status).toBe(status);
      expect(mockAlertSvc.showError.mock.calls).toEqual([
        ['Saved, but we couldn’t refresh the attendee list. Refresh the page to see the latest.'],
      ]);
    });

    it('adding: empties the form and does not offer to add the person again', async () => {
      mockEventsSvc.addRegistration.mockResolvedValue({ id: 'r5' });
      mockEventsSvc.getRegistrations.mockRejectedValueOnce(new TypeError('offline'));
      component['selectedPerson'].set({ id: 'p2', name: 'Pat Nine' });
      await component['addRegistration']();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Registration added');
      expect(mockAlertSvc.showError.mock.calls).toEqual([
        ['Saved, but we couldn’t refresh the attendee list. Refresh the page to see the latest.'],
      ]);
      expect(component['selectedPerson']()).toBeNull();
    });

    it('control: a refused change is reported as such, and nothing changes on screen', async () => {
      mockEventsSvc.updateRegistration.mockRejectedValue(new TypeError('offline'));
      expect(await component['updateStatus'](jane(), 'no_show')).toBe(false);
      expect(mockAlertSvc.showError.mock.calls).toEqual([['We couldn’t update the status. Try again.']]);
      expect(jane().status).toBe('registered');
    });

    it('takes no second change of the same row while the first is running', async () => {
      let finish: () => void = () => undefined;
      mockEventsSvc.checkIn.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const checkingIn = component['checkIn'](jane());
      fixture.detectChanges();
      for (const label of ['Status of Jane Doe', 'Check in Jane Doe', 'Remove Jane Doe']) {
        expect(control(label)?.disabled, label).toBe(true);
      }
      expect(await component['updateStatus'](jane(), 'cancelled')).toBe(false);
      expect(mockEventsSvc.updateRegistration).not.toHaveBeenCalled();

      finish();
      await checkingIn;
      fixture.detectChanges();
      expect(row()).not.toBeNull();
      expect(control('Status of Jane Doe')?.disabled).toBe(false);
    });
  });

  // S7:UI-6: the file had the check-in time on the browser's clock (here Toronto), and the page on the workspace's.
  it("writes check-in times to the attendee file on the workspace's clock, with the zone named", async () => {
    await fixture.whenStable();
    TestBed.inject(SettingsService).snapshotSignal.set({ 'organization.timezone': 'America/Los_Angeles' });
    component['registrations'].set([
      { id: 'r1', status: 'attended', checked_in_at: '2027-08-01T04:05:00.000Z' },
      { id: 'r2', status: 'registered', checked_in_at: null },
    ]);
    component['exportCsv']();
    const [, rows] = vi.mocked(downloadCsv).mock.lastCall ?? [];
    expect(rows?.slice(1).map((row) => row[7])).toEqual(['July 31, 2027, 9:05 PM PDT', '']);
  });

  it('shows the old status again when the server refuses the new one', async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    mockEventsSvc.updateRegistration.mockRejectedValue(new Error('This event is at full capacity.'));
    const select = document.createElement('select');
    select.innerHTML = '<option value="registered"></option><option value="cancelled"></option>';
    select.value = 'registered';

    component['onStatusChange']({ id: 'r1', status: 'cancelled' }, { target: select } as unknown as Event);
    await fixture.whenStable();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('This event is at full capacity.');
    await vi.waitFor(() => expect(select.value).toBe('cancelled'));
  });

  describe('checking in someone who had cancelled when the event is full', () => {
    const reg = { id: 'r1', first_name: 'Jane', last_name: 'Doe', status: 'cancelled' };
    const full = () =>
      new TRPCClientError('This event is at full capacity.', { result: { error: { data: { code: 'CONFLICT' } } } });

    beforeEach(async () => {
      await fixture.whenStable();
      mockEventsSvc.checkIn.mockRejectedValue(full());
    });

    it('asks, then checks them in over the limit', async () => {
      expect(await component['checkIn'](reg)).toBe(true);
      expect(mockDialogSvc.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('Jane Doe') }),
      );
      expect(mockEventsSvc.checkInOverCapacity).toHaveBeenCalledWith('r1');
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Jane checked in', expect.anything());
    });

    it('changes nothing when staff say no', async () => {
      mockDialogSvc.confirm.mockResolvedValue(false);
      expect(await component['updateStatus'](reg, 'attended')).toBe(false);
      expect(mockEventsSvc.checkInOverCapacity).not.toHaveBeenCalled();
      expect(mockEventsSvc.updateRegistration).not.toHaveBeenCalled();
      expect(mockAlertSvc.showError).not.toHaveBeenCalled();
    });

    it('does not ask about any other failure', async () => {
      mockEventsSvc.checkIn.mockRejectedValue(new Error('No connection'));
      expect(await component['checkIn'](reg)).toBe(false);
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
      expect(mockAlertSvc.showError).toHaveBeenCalledWith('No connection');
    });
  });

  it('should compute active and attended registration counts', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['registrations'].set([
      { id: 'r1', status: 'registered' },
      { id: 'r2', status: 'attended' },
      { id: 'r3', status: 'cancelled' },
    ]);

    expect(component['activeCount']()).toBe(2);
    expect(component['attendedCount']()).toBe(1);
  });

  it('should compute remaining capacity based on active registrations', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['event'].set({ ...mockEventData, capacity: 5 });
    component['registrations'].set([{ status: 'registered' }, { status: 'registered' }, { status: 'cancelled' }]);

    expect(component['remainingCapacity']()).toBe(3);
  });

  it('should report unlimited capacity when the event has no capacity set', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['event'].set({ ...mockEventData, capacity: null });
    expect(component['remainingCapacity']()).toBe('Unlimited');
  });

  describe('the private preview link of an unpublished event', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const row = () => (fixture.nativeElement as HTMLElement).querySelector('[data-testid="private-link"]');

    async function open(event: object): Promise<void> {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, writable: true });
      writeText.mockClear();
      component['event'].set({ ...mockEventData, ...event } as never);
      fixture.detectChanges();
      await fixture.whenStable();
      component['event'].set({ ...mockEventData, ...event } as never);
      fixture.detectChanges();
    }

    it('is not offered for a published event', async () => {
      await open({ is_published: true, preview_token: null });
      expect(row()).toBeNull();
    });

    it('makes the link, copies it with its word, and offers to turn it off', async () => {
      mockEventsFrontendSvc.sharePreview = vi.fn().mockResolvedValue({ preview_token: 'a secret/word' });
      await open({ is_published: false, preview_token: null });
      expect(row()?.textContent).not.toContain('Turn link off');

      await component['copyPreviewLink']();
      fixture.detectChanges();

      expect(mockEventsFrontendSvc.sharePreview).toHaveBeenCalledWith('1');
      expect(writeText).toHaveBeenCalledWith('https://testorg.localhost/e/town-hall?preview=a%20secret%2Fword');
      expect(row()?.textContent).toContain('Turn link off');
    });

    it('copies the link it already has without making another', async () => {
      mockEventsFrontendSvc.sharePreview = vi.fn();
      await open({ is_published: false, preview_token: 'kept' });

      await component['copyPreviewLink']();

      expect(mockEventsFrontendSvc.sharePreview).not.toHaveBeenCalled();
      expect(writeText).toHaveBeenCalledWith('https://testorg.localhost/e/town-hall?preview=kept');
    });

    it('turns the link off only after a yes', async () => {
      mockEventsFrontendSvc.stopPreview = vi.fn().mockResolvedValue({ preview_token: null });
      await open({ is_published: false, preview_token: 'kept' });

      mockDialogSvc.confirm.mockResolvedValueOnce(false);
      await component['stopPreviewLink']();
      expect(mockEventsFrontendSvc.stopPreview).not.toHaveBeenCalled();

      await component['stopPreviewLink']();
      fixture.detectChanges();
      expect(mockEventsFrontendSvc.stopPreview).toHaveBeenCalledWith('1');
      expect(row()?.textContent).not.toContain('Turn link off');
    });
  });

  it('should build the public RSVP url on the tenant subdomain from the event slug', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['publicUrl']()).toBe('https://testorg.localhost/e/town-hall');
  });

  it('offers the code that shows the RSVP page on another website', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    const [code] = component['embedCodes']();
    expect(code?.code).toContain('<iframe src="https://testorg.localhost/e/town-hall"');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Put it on your website"]'),
    ).not.toBeNull();
  });

  it('should detect whether the event has already passed', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['event'].set({ ...mockEventData, end_time: '2000-01-01T00:00:00Z' });
    expect(component['eventPassed']()).toBe(true);

    component['event'].set({ ...mockEventData, end_time: '2999-01-01T00:00:00Z' });
    expect(component['eventPassed']()).toBe(false);
  });

  /** Types into the person search and waits for its answer. */
  async function searchPeople(text: string): Promise<void> {
    const box = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('#event-view-search-people');
    if (!box) throw new Error('no search box');
    box.value = text;
    box.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(component['typedPerson']()).toBe(text));
    fixture.detectChanges();
  }

  it('registers the person chosen in the search', async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    mockPersonsSvc.getAll.mockResolvedValue({ rows: [{ id: 'p2', first_name: 'John', last_name: 'Smith' }] });
    await searchPeople('john');
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('pc-person-picker li button')?.click();
    fixture.detectChanges();
    expect(component['selectedPerson']()).toEqual({ id: 'p2', name: 'John Smith' });
    mockEventsSvc.addRegistration.mockResolvedValue({ id: 'r2' });
    await component['addRegistration']();
    expect(mockEventsSvc.addRegistration).toHaveBeenCalledWith(expect.objectContaining({ person_id: 'p2' }));
    expect(component['selectedPerson']()).toBeNull();
  });

  describe('addRegistration', () => {
    it('should show an error when no person is selected', async () => {
      await fixture.whenStable();
      fixture.detectChanges();

      await component['addRegistration']();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('Choose a person to register.');
      expect(mockEventsSvc.addRegistration).not.toHaveBeenCalled();
    });

    it('should register the selected person and refresh registrations', async () => {
      await fixture.whenStable();
      fixture.detectChanges();

      component['selectedPerson'].set({ id: 'p2', name: 'Pat Nine' });
      mockEventsSvc.addRegistration.mockResolvedValue({ id: 'r5' });
      mockEventsSvc.getRegistrations.mockResolvedValue([{ id: 'r5', status: 'registered' }]);

      await component['addRegistration']();

      expect(mockEventsSvc.addRegistration).toHaveBeenCalledWith({
        event_id: '1',
        person_id: 'p2',
        ticket_type_id: null,
      });
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Registration added');
      expect(component['registrations']()).toEqual([{ id: 'r5', status: 'registered' }]);
    });
  });

  describe('deleteEvent', () => {
    it('should do nothing when the confirmation dialog is cancelled', async () => {
      mockDialogSvc.confirm.mockResolvedValue(false);

      await component['deleteEvent']();

      expect(mockEventsFrontendSvc.delete).not.toHaveBeenCalled();
    });

    it('says how many registrations are deleted with the event', async () => {
      await fixture.whenStable();
      mockDialogSvc.confirm.mockResolvedValue(false);
      await component['deleteEvent']();
      const question = mockDialogSvc.confirm.mock.calls[0]?.[0];
      expect(question.title).toBe('Delete “Town Hall”?');
      expect(question.message).toBe('Its 1 registration is deleted too. You can’t undo this.');
    });

    it('should delete, refresh and navigate back to the events list on confirm', async () => {
      mockDialogSvc.confirm.mockResolvedValue(true);

      await component['deleteEvent']();

      expect(mockEventsFrontendSvc.delete).toHaveBeenCalledWith('1');
      expect(mockEventsFrontendSvc.triggerRefresh).toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event deleted');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/events']);
    });
  });

  it('should check in a registrant and refresh the roster', async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    mockEventsSvc.getRegistrations.mockResolvedValue([{ id: 'r1', status: 'attended', first_name: 'Jane' }]);

    await component['checkIn']({ id: 'r1', first_name: 'Jane' });

    expect(mockEventsSvc.checkIn).toHaveBeenCalledWith('r1');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Jane checked in', expect.anything());
  });

  it('should remove a registration after confirmation', async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    mockDialogSvc.confirm.mockResolvedValue(true);
    mockEventsSvc.getRegistrations.mockResolvedValue([]);

    await component['deleteRegistration']({ id: 'r1', first_name: 'Jane', last_name: 'Doe' });

    expect(mockEventsSvc.deleteRegistration).toHaveBeenCalledWith('r1');
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Registration removed');
  });

  it('keeps the registration when the user says no', async () => {
    await fixture.whenStable();
    mockDialogSvc.confirm.mockResolvedValue(false);

    await component['deleteRegistration']({ id: 'r1', first_name: 'Jane', last_name: 'Doe' });

    expect(mockDialogSvc.confirm).toHaveBeenCalledTimes(1);
    expect(mockEventsSvc.deleteRegistration).not.toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
  });

  it('names a person whose record has no first name by the last name', async () => {
    await fixture.whenStable();
    const person = { id: 'p9', first_name: null, last_name: 'Smith' };

    mockEventsSvc.checkIn.mockResolvedValue({});
    mockEventsSvc.getRegistrations.mockResolvedValue([]);
    await component['checkIn'](person);
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Smith checked in', expect.anything());

    mockDialogSvc.confirm.mockResolvedValue(false);
    await component['deleteRegistration'](person);
    expect(mockDialogSvc.confirm.mock.lastCall?.[0].message).toBe('Remove Smith from this event?');
  });

  // F4:SHR-1: J or K moved on under the open question, and the next event was deleted.
  describe('when the record changes', () => {
    const loadNext = async (load: Promise<unknown>) => {
      mockEventsFrontendSvc.getById.mockReturnValueOnce(load);
      fixture.componentRef.setInput('id', '2');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('deletes the event the question was asked about', async () => {
      await fixture.whenStable();
      let answer: (yes: boolean) => void = () => undefined;
      mockDialogSvc.confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      mockEventsFrontendSvc.delete.mockResolvedValue(true);
      const deleting = component['deleteEvent']();
      // Item 305: the next event can be on screen behind the question, so the question names its own.
      expect(mockDialogSvc.confirm.mock.calls.at(-1)?.[0].title).toBe(`Delete “${component['event']()?.name}”?`);
      await loadNext(Promise.resolve({ ...component['event'](), id: '2' }));
      expect(component['event']()?.id).toBe('2');
      answer(true);
      await deleting;
      expect(mockEventsFrontendSvc.delete.mock.calls).toEqual([['1']]);
    });

    it('takes the previous event off the screen when the next one cannot be loaded', async () => {
      await fixture.whenStable();
      await loadNext(Promise.reject(new Error('network')));
      expect(component['event']()).toBeNull();
      await component['deleteEvent']();
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
      expect(mockEventsFrontendSvc.delete).not.toHaveBeenCalled();
    });

    it('registers a person for the event on screen while the next one loads', async () => {
      await fixture.whenStable();
      mockEventsFrontendSvc.getById.mockReturnValueOnce(new Promise(() => undefined));
      fixture.componentRef.setInput('id', '2');
      fixture.detectChanges();
      component['selectedPerson'].set({ id: 'p9', name: 'Pat Nine' });
      await component['addRegistration']();
      expect(mockEventsSvc.addRegistration).toHaveBeenCalledWith(expect.objectContaining({ event_id: '1' }));
    });

    // The server does not check that the ticket type belongs to the event.
    it('does not carry the person and ticket type chosen for one event over to the next', async () => {
      await fixture.whenStable();
      component['selectedPerson'].set({ id: 'p9', name: 'Pat Nine' });
      component['selectedTicketTypeId'].set('t1');
      await loadNext(Promise.resolve({ ...component['event'](), id: '2' }));
      expect(component['event']()?.id).toBe('2');
      await component['addRegistration']();
      expect(mockEventsSvc.addRegistration).not.toHaveBeenCalled();
      expect(component['selectedPerson']()).toBeNull();
      expect(component['selectedTicketTypeId']()).toBeNull();
    });

    it('leaves the form of the next event alone when a registration for the previous one ends late', async () => {
      await fixture.whenStable();
      let finish: () => void = () => undefined;
      mockEventsSvc.addRegistration.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
      component['selectedPerson'].set({ id: 'p9', name: 'Pat Nine' });
      const adding = component['addRegistration']();
      await loadNext(Promise.resolve({ ...component['event'](), id: '2' }));
      component['selectedPerson'].set({ id: 'p7', name: 'Sam Seven' });
      finish();
      await adding;
      expect(component['selectedPerson']()?.id).toBe('p7');
    });

    // F2:OPS-8
    describe('and the guest list is read again', () => {
      const guest = (id: string, status = 'registered') => ({
        id,
        person_id: id,
        first_name: id,
        last_name: '',
        status,
      });
      const lateAnswers = () => {
        const answers: ((rows: unknown[]) => void)[] = [];
        mockEventsSvc.getRegistrations.mockImplementation(
          () => new Promise((resolve) => answers.push((rows) => resolve(rows))),
        );
        return answers;
      };
      const shown = () => component['registrations']().map((r: { id: string; status: string }) => [r.id, r.status]);

      it('keeps the guests of the next event when the list of the previous one arrives late', async () => {
        await fixture.whenStable();
        const answers = lateAnswers();
        const checkingIn = component['checkIn'](guest('one'));
        await vi.waitFor(() => expect(answers).toHaveLength(1));
        const loading = loadNext(Promise.resolve({ ...component['event'](), id: '2' }));
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        answers[1]?.([guest('two')]);
        await loading;
        await vi.waitFor(() => expect(component['event']()?.id).toBe('2'));
        answers[0]?.([guest('one')]);
        await checkingIn;
        expect(shown()).toEqual([['two', 'registered']]);
      });

      it('keeps the newest list when two changes are answered in the other order', async () => {
        await fixture.whenStable();
        const answers = lateAnswers();
        const first = component['checkIn'](guest('one'));
        await vi.waitFor(() => expect(answers).toHaveLength(1));
        const second = component['updateStatus'](guest('two'), 'no_show');
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        answers[1]?.([guest('one', 'attended'), guest('two', 'no_show')]);
        await second;
        answers[0]?.([guest('one', 'attended'), guest('two')]);
        await first;
        expect(shown()).toEqual([
          ['one', 'attended'],
          ['two', 'no_show'],
        ]);
      });

      it('keeps a change made while the same event was loading again', async () => {
        await fixture.whenStable();
        const answers = lateAnswers();
        const reloading = component['loadAllData']('1');
        await vi.waitFor(() => expect(answers).toHaveLength(1));
        const checkingIn = component['checkIn'](guest('one'));
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        answers[1]?.([guest('one', 'attended')]);
        await checkingIn;
        answers[0]?.([guest('one')]);
        await reloading;
        expect(shown()).toEqual([['one', 'attended']]);
      });
    });

    it('shows the history of the event on screen while the next one loads', async () => {
      await fixture.whenStable();
      component['tabs'].open('activity');
      fixture.detectChanges();
      mockActivitySvc.getActivities.mockClear();
      await loadNext(new Promise(() => undefined));
      expect(mockActivitySvc.getActivities).not.toHaveBeenCalled();
    });
  });

  describe('at the door', () => {
    const guests = [
      { id: 'r1', person_id: 'p1', first_name: 'Jane', last_name: 'Doe', email: 'jd@x.org', status: 'registered' },
      {
        id: 'r2',
        person_id: 'p2',
        first_name: 'Omar',
        last_name: 'Haddad',
        mobile: '6135550142',
        status: 'registered',
      },
    ];
    const el = () => fixture.nativeElement as HTMLElement;
    const buttons = (text: string) =>
      [...el().querySelectorAll('button')].filter((b) => b.textContent?.trim().startsWith(text));

    async function open(startsInHours: number): Promise<void> {
      mockEventsFrontendSvc.getById.mockResolvedValue({
        ...mockEventData,
        start_time: new Date(Date.now() + startsInHours * 3_600_000).toISOString(),
      });
      mockEventsSvc.getRegistrations.mockResolvedValue(guests);
      await component['loadAllData']('1');
      fixture.detectChanges();
    }

    function find(text: string): void {
      const field = el().querySelector<HTMLInputElement>('input[aria-label="Find an attendee"]')!;
      field.value = text;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    }

    it('finds a guest by three letters, and by mobile number', async () => {
      await open(1);
      find('had');
      expect(component['shownRegistrations']().map((r) => r.id)).toEqual(['r2']);
      find('0142');
      expect(component['shownRegistrations']().map((r) => r.id)).toEqual(['r2']);
      expect(el().textContent).toContain('1 of 2 shown');
    });

    it('checks the found guest in with one button, and can take that back', async () => {
      await open(1);
      find('had');
      mockEventsSvc.checkIn.mockResolvedValue({});
      buttons('Check in')[0]!.click();
      await vi.waitFor(() => expect(mockEventsSvc.checkIn).toHaveBeenCalledWith('r2'));
      await vi.waitFor(() => expect(mockAlertSvc.showSuccess).toHaveBeenCalled());

      mockAlertSvc.showSuccess.mock.calls[0][1].run();
      await vi.waitFor(() =>
        expect(mockEventsSvc.updateRegistration).toHaveBeenCalledWith('r2', { status: 'registered' }),
      );
    });

    it('looks up somebody who is not on the list among the people of the workspace', async () => {
      await open(1);
      find('Priya');
      buttons('Look in People')[0]!.click();
      await vi.waitFor(() =>
        expect(mockPersonsSvc.getAll).toHaveBeenCalledWith(expect.objectContaining({ searchStr: 'Priya' })),
      );
      expect(component['attendeeFilter']()).toBe('');
    });

    it('stores a walk-in who is not in the workspace, registers them and checks them in', async () => {
      await open(1);
      mockPersonsSvc.add = vi.fn().mockResolvedValue({ id: '77' });
      mockPersonsSvc.triggerRefresh = vi.fn();
      mockEventsSvc.addRegistration.mockResolvedValue({ id: 'r3' });
      mockEventsSvc.checkIn.mockResolvedValue({});
      await searchPeople('Priya Sharma');
      buttons('Add Priya Sharma as a new person')[0]!.click();
      fixture.detectChanges();
      buttons('Add and check in')[0]!.click();

      await vi.waitFor(() => expect(mockEventsSvc.checkIn).toHaveBeenCalledWith('r3'));
      expect(mockPersonsSvc.add).toHaveBeenCalledWith(
        { first_name: 'Priya', last_name: 'Sharma', email: null, mobile: null },
        expect.anything(),
      );
      expect(mockEventsSvc.addRegistration).toHaveBeenCalledWith(expect.objectContaining({ person_id: '77' }));
    });

    it('does not offer to check in while adding somebody days before the event', async () => {
      await open(72);
      expect(buttons('Register and check in')).toHaveLength(0);
      await open(1);
      expect(buttons('Register and check in')).toHaveLength(1);
    });
  });

  it('publishes a draft from the notice that says it is not published', async () => {
    mockEventsFrontendSvc.getById.mockResolvedValue({ ...mockEventData, is_published: false });
    mockEventsFrontendSvc.update = vi.fn().mockResolvedValue({});
    await component['loadAllData']('1');
    fixture.detectChanges();
    const publish = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Publish',
    )!;
    publish.click();
    await vi.waitFor(() => expect(mockAlertSvc.showSuccess).toHaveBeenCalled());
    fixture.detectChanges();

    expect(mockEventsFrontendSvc.update).toHaveBeenCalledWith('1', { is_published: true });
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('not published yet');
  });
});
