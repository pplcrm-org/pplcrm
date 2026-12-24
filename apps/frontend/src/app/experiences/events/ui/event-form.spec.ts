import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { EventFormComponent } from './event-form';
import { EventsFrontendService } from '../services/events-frontend-service';
import { EventsService } from '../../../services/api/events-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { signal } from '@angular/core';
import { SettingsService } from '@experiences/settings/services/settings-service';

const validPayload = {
  name: 'Town Hall',
  slug: 'town-hall',
  description: '',
  location_address: '',
  start_time: '2026-08-01T18:00',
  end_time: '2026-08-01T20:00',
  capacity: null as number | null,
  contact_email: '',
  contact_phone: '',
  is_published: false,
  send_reminder: true,
  send_registration_confirmation: true,
};

describe('EventFormComponent', () => {
  let component: EventFormComponent;
  let fixture: ComponentFixture<EventFormComponent>;
  let mockEventsFrontendSvc: any;
  let mockEventsSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let mockConfirmDialogSvc: any;

  beforeEach(() => {
    mockEventsFrontendSvc = {
      getById: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      triggerRefresh: vi.fn(),
      checkSlugUnique: vi.fn().mockResolvedValue({ unique: true }),
    };

    mockEventsSvc = {
      getTicketTypes: vi.fn().mockResolvedValue([]),
      addTicketType: vi.fn(),
      deleteTicketType: vi.fn(),
      reorderTicketTypes: vi.fn().mockResolvedValue({ reordered: 0 }),
    };

    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
    mockRouter = { navigate: vi.fn() };
    mockConfirmDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
  });

  async function createComponent(id?: string) {
    await TestBed.configureTestingModule({
      imports: [EventFormComponent],
      providers: [
        { provide: EventsFrontendService, useValue: mockEventsFrontendSvc },
        { provide: EventsService, useValue: mockEventsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: {} },
        { provide: ConfirmDialogService, useValue: mockConfirmDialogSvc },
        {
          provide: SettingsService,
          useValue: {
            snapshotSignal: signal<Record<string, unknown>>({ 'organization.currency': 'GBP' }),
            load: vi.fn().mockResolvedValue({}),
          },
        },
      ],
    })
      .overrideComponent(EventFormComponent, {
        set: { providers: [{ provide: EventsService, useValue: mockEventsSvc }] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(EventFormComponent);
    component = fixture.componentInstance;
    if (id) fixture.componentRef.setInput('id', id);
    fixture.detectChanges();
  }

  it('should initialize an empty form in new mode without loading an event', async () => {
    await createComponent();
    await fixture.whenStable();

    expect(component['isNew']()).toBe(true);
    expect(mockEventsFrontendSvc.getById).not.toHaveBeenCalled();
    expect(component['payload']().name).toBe('');
  });

  it("shows ticket prices in the workspace's currency", async () => {
    await createComponent();

    expect(component['formatPrice'](2500)).toBe('£25.00');
    expect(component['formatPrice'](0)).toBe('Free');
  });

  it('should load an existing event and its ticket types in edit mode', async () => {
    const mockEvent = {
      id: 'e-1',
      name: 'Town Hall',
      slug: 'town-hall',
      description: 'A meeting',
      location_address: '123 Main St',
      start_time: '2026-08-01T18:00:00Z',
      end_time: '2026-08-01T20:00:00Z',
      capacity: 50,
      contact_email: 'organizer@example.com',
      contact_phone: '555-0100',
      is_published: true,
    };
    mockEventsFrontendSvc.getById.mockResolvedValue(mockEvent);
    mockEventsSvc.getTicketTypes.mockResolvedValue([{ id: 't1', name: 'General', price_cents: 1500 }]);

    await createComponent('e-1');
    await fixture.whenStable();
    await component['loadTicketTypes']();

    expect(mockEventsFrontendSvc.getById).toHaveBeenCalledWith('e-1');
    expect(component['payload']().name).toBe('Town Hall');
    expect(component['payload']().capacity).toBe(50);
    expect(component['ticketTypes']()).toEqual([{ id: 't1', name: 'General', price_cents: 1500 }]);
  });

  it('should not save when the form is invalid', async () => {
    await createComponent();
    await fixture.whenStable();

    expect(component['form']().invalid()).toBe(true);

    await component['save']();

    expect(mockEventsFrontendSvc.add).not.toHaveBeenCalled();
  });

  it('should block saving and show an error when the end time is before the start time', async () => {
    await createComponent();
    await fixture.whenStable();

    component['payload'].set({ ...validPayload, start_time: '2026-08-01T20:00', end_time: '2026-08-01T18:00' });

    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      'The event cannot end before it starts, please check the dates and times again.',
    );
    expect(mockEventsFrontendSvc.add).not.toHaveBeenCalled();
  });

  it('should block saving and show an error when the slug is already in use', async () => {
    await createComponent();
    await fixture.whenStable();

    component['payload'].set(validPayload);
    component['slugUnique'].set(false);

    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      'This URL slug is already in use. Please choose a different one.',
    );
    expect(mockEventsFrontendSvc.add).not.toHaveBeenCalled();
  });

  it('should add a new event and navigate to it on success', async () => {
    mockEventsFrontendSvc.add.mockResolvedValue({ id: 'new-event-id' });

    await createComponent();
    await fixture.whenStable();

    component['payload'].set(validPayload);

    await component['save']();

    expect(mockEventsFrontendSvc.add).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Town Hall', slug: 'town-hall' }),
    );
    expect(mockEventsFrontendSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event created.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/events/pages', 'new-event-id']);
  });

  it('should update an existing event and navigate back to it on success', async () => {
    mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall', slug: 'town-hall' });
    mockEventsFrontendSvc.update.mockResolvedValue(undefined);

    await createComponent('e-1');
    await fixture.whenStable();

    component['payload'].set({ ...validPayload, name: 'Town Hall Updated' });

    await component['save']();

    expect(mockEventsFrontendSvc.update).toHaveBeenCalledWith(
      'e-1',
      expect.objectContaining({ name: 'Town Hall Updated' }),
    );
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event updated.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/events/pages', 'e-1']);
  });

  // frontend-a-4: the collected fields are ticked in a picker, not in the form.
  // G3-3: the start, the capacity and "published" went back to what they were when the page was opened.
  it.each([
    ['a cleared description only', { description: '' }, { description: null }],
    [
      'the start and the end together',
      { start_time: '2026-08-01T19:00' },
      { start_time: new Date('2026-08-01T23:00:00Z'), end_time: new Date('2026-08-02T00:00:00Z') },
    ],
  ])('sends %s when that was changed', async (_what, change, sent) => {
    mockEventsFrontendSvc.getById.mockResolvedValue({
      id: 'e-1',
      ...validPayload,
      description: 'Bring a friend',
      start_time: '2026-08-01T22:00:00Z',
      end_time: '2026-08-02T00:00:00Z',
    });
    mockEventsFrontendSvc.update.mockResolvedValue({});
    await createComponent('e-1');
    await fixture.whenStable();
    component['payload'].update((p) => ({ ...p, ...change }));
    await component['save']();
    expect(mockEventsFrontendSvc.update).toHaveBeenCalledExactlyOnceWith('e-1', sent);
  });

  it('lets a change to only the collected fields be saved, and has nothing unsaved after that', async () => {
    mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', ...validPayload, fields: ['email', 'notes'] });
    mockEventsFrontendSvc.update.mockResolvedValue(undefined);
    await createComponent('e-1');
    await vi.waitFor(() => expect(component['detail']()).not.toBeNull());
    await fixture.whenStable();
    component['slugChecking'].set(false);
    const count = () => component['unsavedChanges'].dirtyCount();
    const saveButton = (): HTMLButtonElement | undefined => {
      fixture.detectChanges();
      const buttons: HTMLButtonElement[] = [...fixture.nativeElement.querySelectorAll('pc-form-actions button')];
      return buttons.find((button) => button.textContent?.includes('Save event'));
    };
    expect(count()).toBe(0);
    expect(saveButton()?.disabled).toBe(true);

    component['selectedFields'].set(['email']);
    expect(count()).toBe(1);
    expect(saveButton()?.disabled).toBe(false);

    let countWhenLeaving: number | undefined;
    mockRouter.navigate.mockImplementation(() => {
      countWhenLeaving = count();
      return Promise.resolve(true);
    });
    saveButton()?.click();
    await vi.waitFor(() => expect(countWhenLeaving).toBe(0));
    expect(mockEventsFrontendSvc.update).toHaveBeenCalledWith('e-1', expect.objectContaining({ fields: ['email'] }));
  });

  it('has nothing unsaved after creating an event with other collected fields', async () => {
    mockEventsFrontendSvc.add.mockResolvedValue({ id: 'e-2' });
    await createComponent();
    component['payload'].set(validPayload);
    component['selectedFields'].set(['email']);
    expect(component['unsavedChanges'].dirtyCount()).toBe(1);
    mockRouter.navigate.mockImplementation(() => {
      expect(component['unsavedChanges'].dirtyCount()).toBe(0);
      return Promise.resolve(true);
    });
    expect(await component['save']()).toBe(true);
    expect(mockRouter.navigate).toHaveBeenCalledOnce();
  });

  describe('ticket types', () => {
    // frontend-a-9
    it('creates one ticket type on a double click, and can be tried again after a failure', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      let fail: (reason: Error) => void = () => undefined;
      mockEventsSvc.addTicketType.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
      await createComponent('e-1');
      await vi.waitFor(() => expect(component['detail']()).not.toBeNull());
      component['startAddTicket']();
      component['newTicket'].set({ name: 'VIP', description: '', price_cents: 0, capacity: null });
      fixture.detectChanges();
      const button = (label: string): HTMLButtonElement =>
        fixture.nativeElement.querySelector(`button[aria-label="${label}"]`);

      button('Save this ticket type').click();
      const second = component['saveNewTicket']();
      fixture.detectChanges();
      expect(mockEventsSvc.addTicketType).toHaveBeenCalledOnce();
      expect(button('Save this ticket type').disabled).toBe(true);
      expect(button('Cancel adding a ticket type').disabled).toBe(true);

      fail(new Error('offline'));
      await second;
      await vi.waitFor(() => expect(mockAlertSvc.showError).toHaveBeenCalledWith('offline'));
      fixture.detectChanges();
      expect(button('Save this ticket type').disabled).toBe(false);
      mockEventsSvc.addTicketType.mockResolvedValue({ id: 't1' });
      await component['saveNewTicket']();
      expect(mockEventsSvc.addTicketType).toHaveBeenCalledTimes(2);
    });

    // F2:OPS-15: a typed 0 was sent as "no limit".
    it.each([0, -1, 2.5])('refuses a ticket capacity of %s, and keeps the typed row', async (capacity) => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', ...validPayload });
      await createComponent('e-1');
      await fixture.whenStable();
      component['startAddTicket']();
      component['newTicket'].update((t) => ({ ...t, name: 'VIP' }));
      const input = document.createElement('input');
      input.value = String(capacity);
      component['setNewTicketCapacity']({ target: input } as unknown as Event);
      await component['saveNewTicket']();
      expect(mockEventsSvc.addTicketType).not.toHaveBeenCalled();
      expect(mockAlertSvc.showError).toHaveBeenCalledWith(
        'Enter a whole number of 1 or more as the ticket capacity, or leave it blank for unlimited.',
      );
      expect(component['addingTicket']()).toBe(true);

      input.value = '';
      component['setNewTicketCapacity']({ target: input } as unknown as Event);
      await component['saveNewTicket']();
      expect(mockEventsSvc.addTicketType).toHaveBeenCalledWith(expect.objectContaining({ capacity: null }));
    });

    it('should show an error when adding a ticket type without a name', async () => {
      await createComponent('e-1');
      await fixture.whenStable();

      component['newTicket'].set({ name: '   ', description: '', price_cents: 0, capacity: null });
      await component['saveNewTicket']();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('Ticket type name is required');
      expect(mockEventsSvc.addTicketType).not.toHaveBeenCalled();
    });

    it('should add a ticket type and reload the list', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockEventsSvc.addTicketType.mockResolvedValue({ id: 't2' });
      mockEventsSvc.getTicketTypes.mockResolvedValue([{ id: 't2', name: 'VIP' }]);

      await createComponent('e-1');
      await fixture.whenStable();

      component['newTicket'].set({ name: 'VIP', description: '', price_cents: 5000, capacity: 10 });
      await component['saveNewTicket']();

      expect(mockEventsSvc.addTicketType).toHaveBeenCalledWith({
        event_id: 'e-1',
        name: 'VIP',
        description: null,
        price_cents: 5000,
        capacity: 10,
      });
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Ticket type added');
      expect(component['ticketTypes']()).toEqual([{ id: 't2', name: 'VIP' }]);
    });

    it('should delete a ticket type after confirmation', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockEventsSvc.deleteTicketType.mockResolvedValue(true);

      await createComponent('e-1');
      await fixture.whenStable();

      await component['deleteTicketType']('t1');

      expect(mockConfirmDialogSvc.confirm).toHaveBeenCalled();
      expect(mockEventsSvc.deleteTicketType).toHaveBeenCalledWith('t1');
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Ticket type deleted');
    });

    it('should not delete a ticket type when the confirmation dialog is cancelled', async () => {
      mockConfirmDialogSvc.confirm.mockResolvedValue(false);

      await createComponent('e-1');
      await fixture.whenStable();

      await component['deleteTicketType']('t1');

      expect(mockEventsSvc.deleteTicketType).not.toHaveBeenCalled();
    });

    it('should optimistically reorder ticket types and persist the new order', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      const initial = [
        { id: 't1', name: 'A' },
        { id: 't2', name: 'B' },
        { id: 't3', name: 'C' },
      ];
      mockEventsSvc.getTicketTypes.mockResolvedValue(initial);

      await createComponent('e-1');
      await fixture.whenStable();
      await component['loadTicketTypes']();

      // The reload after a successful persist returns the server's authoritative new order.
      mockEventsSvc.getTicketTypes.mockResolvedValue([
        { id: 't2', name: 'B' },
        { id: 't3', name: 'C' },
        { id: 't1', name: 'A' },
      ]);

      // Drag the first ticket to the end: A,B,C -> B,C,A.
      await component['onTicketDrop']({ previousIndex: 0, currentIndex: 2 } as any);

      expect(mockEventsSvc.reorderTicketTypes).toHaveBeenCalledWith('e-1', ['t2', 't3', 't1']);
      expect(component['ticketTypes']().map((t: any) => t.id)).toEqual(['t2', 't3', 't1']);
    });

    it('should ignore a no-op ticket drop', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockEventsSvc.getTicketTypes.mockResolvedValue([{ id: 't1', name: 'A' }]);

      await createComponent('e-1');
      await fixture.whenStable();
      await component['loadTicketTypes']();

      await component['onTicketDrop']({ previousIndex: 0, currentIndex: 0 } as any);

      expect(mockEventsSvc.reorderTicketTypes).not.toHaveBeenCalled();
    });

    it('should roll back the ticket order and show an error when persistence fails', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      const initial = [
        { id: 't1', name: 'A' },
        { id: 't2', name: 'B' },
      ];
      mockEventsSvc.getTicketTypes.mockResolvedValue(initial);
      mockEventsSvc.reorderTicketTypes.mockRejectedValue(new Error('nope'));

      await createComponent('e-1');
      await fixture.whenStable();
      await component['loadTicketTypes']();

      await component['onTicketDrop']({ previousIndex: 0, currentIndex: 1 } as any);

      expect(mockAlertSvc.showError).toHaveBeenCalled();
      expect(component['ticketTypes']().map((t: any) => t.id)).toEqual(['t1', 't2']);
    });
  });

  describe('deleteEvent', () => {
    it('should delete the event and navigate back to the list on confirm', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockEventsFrontendSvc.delete.mockResolvedValue(true);

      await createComponent('e-1');
      await fixture.whenStable();

      await component['deleteEvent']();

      expect(mockEventsFrontendSvc.delete).toHaveBeenCalledWith('e-1');
      expect(mockEventsFrontendSvc.triggerRefresh).toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event deleted');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/events']);
    });
  });

  // F2:OPS-15
  describe('leaving after the event was deleted', () => {
    it('asks nothing about edits of the event that is gone', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', ...validPayload, fields: ['email', 'notes'] });
      await createComponent('e-1');
      await fixture.whenStable();
      component['form'].name().value.set('Town Hall 2');
      component['form'].name().markAsDirty();
      component['selectedFields'].set(['email']);
      expect(component['unsavedChanges'].dirtyCount()).toBe(2);
      let unsavedOnLeaving: number | undefined;
      mockRouter.navigate.mockImplementation(() => {
        unsavedOnLeaving = component['unsavedChanges'].dirtyCount();
        return Promise.resolve(true);
      });

      await component['deleteEvent']();
      expect(mockEventsFrontendSvc.delete).toHaveBeenCalledWith('e-1');
      expect(unsavedOnLeaving).toBe(0);
    });

    it('keeps the edits when the event could not be deleted', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', ...validPayload });
      mockEventsFrontendSvc.delete.mockRejectedValue(new Error('offline'));
      await createComponent('e-1');
      await fixture.whenStable();
      component['form'].name().value.set('Town Hall 2');
      component['form'].name().markAsDirty();
      await component['deleteEvent']();
      expect(component['unsavedChanges'].dirtyCount()).toBe(1);
    });
  });

  // X1:FE-05
  it('says in which time zone the times are typed', async () => {
    await createComponent();
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toMatch(
      /Both times are in your workspace’s time zone, America\/Toronto \(E[DS]T\)/,
    );
  });

  describe('canDeactivate', () => {
    it('should allow navigation without prompting when nothing has changed', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });

      await createComponent('e-1');
      await fixture.whenStable();

      const result = await component['canDeactivate']();

      expect(result).toBe(true);
      expect(mockConfirmDialogSvc.confirm).not.toHaveBeenCalled();
    });
  });

  describe('utility helpers', () => {
    it('should slugify event names', async () => {
      await createComponent();
      await fixture.whenStable();

      expect(component['slugify']('Weekend Door Knocking!')).toBe('weekend-door-knocking');
    });
  });

  // Item 323 of the browser test: the field started with /events/, an address with no page.
  it('shows the start of the address that the public event page has', async () => {
    mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall', slug: 'town-hall' });
    await createComponent('e-1');
    await fixture.whenStable();

    fixture.detectChanges();

    const prefix = (fixture.nativeElement as HTMLElement).querySelector('#event-slug [pc-prefix]')?.textContent?.trim();
    expect(prefix).toBe('/e/');
    expect(component['publicUrl']()).toContain(`${prefix}town-hall`);
  });
});
