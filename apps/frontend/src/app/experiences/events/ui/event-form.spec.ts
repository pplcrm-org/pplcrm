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
      getRegistrations: vi.fn().mockResolvedValue([]),
      addTicketType: vi.fn(),
      updateTicketType: vi.fn().mockResolvedValue({}),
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

  it('shows the typed name in the preview of the public page', async () => {
    await createComponent();
    await fixture.whenStable();

    component['payload'].update((p) => ({ ...p, name: 'Spring picnic' }));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('pc-event-render')?.textContent).toContain('Spring picnic');
  });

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

  describe('the ticket types of a stored event', () => {
    const shown = async (): Promise<string> => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', ...validPayload });
      await createComponent('e-1');
      const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(text()).toMatch(/No ticket types yet|load the ticket types/);
      });
      return text();
    };

    it('control: says that an event without ticket types is free', async () => {
      expect(await shown()).toContain('No ticket types yet');
    });

    it('does not say that an event is free when its ticket types could not be read', async () => {
      mockEventsSvc.getTicketTypes.mockRejectedValue(new Error('Could not reach the server'));
      const text = await shown();
      expect(text).toContain('We couldn’t load the ticket types.');
      expect(text).not.toContain('No ticket types yet');
    });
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
      'The event can’t end before it starts. Check the dates and times.',
    );
    expect(mockEventsFrontendSvc.add).not.toHaveBeenCalled();
  });

  it('should block saving and show an error when the slug is already in use', async () => {
    await createComponent();
    await fixture.whenStable();

    component['payload'].set(validPayload);
    component['slugUnique'].set(false);

    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('That page address is already in use. Try adding the date.');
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

  it('creates one event on a double click, and keeps what was typed when the server refuses it', async () => {
    mockEventsFrontendSvc.add.mockRejectedValue(new Error('The plan allows no more events.'));
    await createComponent();
    await fixture.whenStable();
    component['payload'].set(validPayload);

    await Promise.all([component['save'](), component['save']()]);

    expect(mockEventsFrontendSvc.add).toHaveBeenCalledTimes(1);
    expect(component['payload']()).toEqual(validPayload);
    expect(mockRouter.navigate).not.toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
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

    component['selectedFields'].set(['email']);
    expect(count()).toBe(1);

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
    const typeTicket = (typed: Partial<{ name: string; price: string; capacity: number | null }>): void =>
      component['ticketDraft'].update((draft) => draft && { ...draft, ...typed });

    describe('prices and editing (UX-19)', () => {
      const general = { id: 't1', name: 'General', description: 'Seats at the back', price_cents: 1550, capacity: 20 };

      const el = <T extends HTMLElement>(selector: string): T => fixture.nativeElement.querySelector(selector);
      const priceField = (): HTMLInputElement => el('input[aria-label^="Price in GBP"]');
      const type = (field: HTMLInputElement, text: string): void => {
        field.value = text;
        field.dispatchEvent(new Event('input'));
        fixture.detectChanges();
      };

      beforeEach(async () => {
        mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', ...validPayload });
        mockEventsSvc.getTicketTypes.mockResolvedValue([general]);
        await createComponent('e-1');
        await vi.waitFor(() => expect(component['ticketTypes']()).toEqual([general]));
        fixture.detectChanges();
      });

      it('shows a typed 25 as 25.00 and stores 2500 cents', async () => {
        await component['startAddTicket']();
        fixture.detectChanges();
        type(el('#ticket-name'), 'VIP');
        type(priceField(), '25');
        priceField().dispatchEvent(new Event('blur'));
        fixture.detectChanges();
        expect(priceField().value).toBe('25.00');

        await component['saveTicket']();
        expect(mockEventsSvc.addTicketType).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'VIP', price_cents: 2500 }),
        );
      });

      it('refuses a price it cannot read, instead of storing a free ticket', async () => {
        await component['startAddTicket']();
        typeTicket({ name: 'VIP', price: '25,50' });
        expect(await component['saveTicket']()).toBe(false);
        expect(mockEventsSvc.addTicketType).not.toHaveBeenCalled();
        expect(component['ticketDraft']()?.price).toBe('25,50');
      });

      it('edits a ticket type in its own row and keeps what was not changed', async () => {
        el<HTMLButtonElement>('button[aria-label="Edit this ticket type"]').click();
        fixture.detectChanges();
        expect(priceField().value).toBe('15.50');
        type(priceField(), '18');
        await component['saveTicket']();

        expect(mockEventsSvc.updateTicketType).toHaveBeenCalledWith('t1', {
          name: 'General',
          description: 'Seats at the back',
          price_cents: 1800,
          capacity: 20,
        });
        expect(mockEventsSvc.addTicketType).not.toHaveBeenCalled();
        expect(component['ticketDraft']()).toBeNull();
      });

      it('counts a half-typed row as unsaved work, but not a row nothing was typed in', async () => {
        await component['startAddTicket']();
        expect(component['unsavedChanges'].dirtyCount()).toBe(0);
        typeTicket({ name: 'VI' });
        expect(component['unsavedChanges'].dirtyCount()).toBe(1);
        component['closeTicketRow']();
        expect(component['unsavedChanges'].dirtyCount()).toBe(0);
      });

      it('stores a half-typed row when the event is saved, and stays on the page when that fails', async () => {
        await component['startAddTicket']();
        typeTicket({ name: 'VIP' });
        mockEventsSvc.addTicketType.mockRejectedValueOnce(new Error('offline'));
        expect(await component['save']()).toBe(false);
        expect(mockRouter.navigate).not.toHaveBeenCalled();
        expect(component['ticketDraft']()?.name).toBe('VIP');

        expect(await component['save']()).toBe(true);
        expect(mockEventsSvc.addTicketType).toHaveBeenCalledTimes(2);
        expect(component['unsavedChanges'].dirtyCount()).toBe(0);
      });

      it('asks before a half-typed row is replaced by another one', async () => {
        await component['startAddTicket']();
        typeTicket({ name: 'VIP' });
        mockConfirmDialogSvc.confirm.mockResolvedValue(false);
        await component['editTicket'](general);
        expect(component['ticketDraft']()?.name).toBe('VIP');

        mockConfirmDialogSvc.confirm.mockResolvedValue(true);
        await component['editTicket'](general);
        expect(component['ticketDraft']()?.name).toBe('General');
      });
    });

    // frontend-a-9
    it('creates one ticket type on a double click, and can be tried again after a failure', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      let fail: (reason: Error) => void = () => undefined;
      mockEventsSvc.addTicketType.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
      await createComponent('e-1');
      await vi.waitFor(() => expect(component['detail']()).not.toBeNull());
      await component['startAddTicket']();
      typeTicket({ name: 'VIP' });
      fixture.detectChanges();
      const button = (label: string): HTMLButtonElement =>
        fixture.nativeElement.querySelector(`button[aria-label="${label}"]`);

      button('Save this ticket type').click();
      const second = component['saveTicket']();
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
      await component['saveTicket']();
      expect(mockEventsSvc.addTicketType).toHaveBeenCalledTimes(2);
    });

    // F2:OPS-15: a typed 0 was sent as "no limit".
    it.each([0, -1, 2.5])('refuses a ticket capacity of %s, and keeps the typed row', async (capacity) => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', ...validPayload });
      await createComponent('e-1');
      await fixture.whenStable();
      await component['startAddTicket']();
      typeTicket({ name: 'VIP' });
      const input = document.createElement('input');
      input.value = String(capacity);
      component['setTicketCapacity']({ target: input } as unknown as Event);
      await component['saveTicket']();
      expect(mockEventsSvc.addTicketType).not.toHaveBeenCalled();
      expect(mockAlertSvc.showError).toHaveBeenCalledWith(
        'Enter a whole number of 1 or more as the ticket capacity, or leave it blank for unlimited.',
      );
      expect(component['addingTicket']()).toBe(true);

      input.value = '';
      component['setTicketCapacity']({ target: input } as unknown as Event);
      await component['saveTicket']();
      expect(mockEventsSvc.addTicketType).toHaveBeenCalledWith(expect.objectContaining({ capacity: null }));
    });

    it('should show an error when adding a ticket type without a name', async () => {
      await createComponent('e-1');
      await fixture.whenStable();

      await component['startAddTicket']();
      typeTicket({ name: '   ' });
      await component['saveTicket']();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('Enter a name for the ticket type.');
      expect(mockEventsSvc.addTicketType).not.toHaveBeenCalled();
    });

    it('should add a ticket type and reload the list', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockEventsSvc.addTicketType.mockResolvedValue({ id: 't2' });
      mockEventsSvc.getTicketTypes.mockResolvedValue([{ id: 't2', name: 'VIP' }]);

      await createComponent('e-1');
      await fixture.whenStable();

      await component['startAddTicket']();
      typeTicket({ name: 'VIP', price: '50', capacity: 10 });
      await component['saveTicket']();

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

      component['ticketTypes'].set([{ id: 't1', name: 'VIP' }]);
      await component['deleteTicketType']('t1');

      expect(mockConfirmDialogSvc.confirm.mock.calls[0]?.[0].title).toBe('Delete “VIP”?');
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

    it('moves a ticket type with its Move up button and saves the new order', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockEventsSvc.getTicketTypes.mockResolvedValue([
        { id: 't1', name: 'Regular' },
        { id: 't2', name: 'Student' },
      ]);
      await createComponent('e-1');
      await fixture.whenStable();
      await component['loadTicketTypes']();
      fixture.detectChanges();

      const page: HTMLElement = fixture.nativeElement;
      page.querySelector<HTMLButtonElement>('button[aria-label="Move Student up"]')?.click();
      await vi.waitFor(() =>
        expect(mockEventsSvc.reorderTicketTypes).toHaveBeenCalledExactlyOnceWith('e-1', ['t2', 't1']),
      );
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

  it('says that the ticket types could not be loaded, not that there are none, and tries again', async () => {
    mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
    mockEventsSvc.getTicketTypes.mockRejectedValueOnce(new TypeError('offline'));
    await createComponent('e-1');
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.textContent).toContain('We couldn’t load the ticket types.');
    });
    expect(page.textContent).not.toContain('No ticket types yet');

    page.querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.textContent).toContain('No ticket types yet');
    });
  });

  describe('deleteEvent', () => {
    it.each([
      [[{ id: 'r1' }], 'Its 1 registration is deleted too.'],
      [[{ id: 'r1' }, { id: 'r2' }], 'Its 2 registrations are deleted too.'],
      [null, 'Its registrations are deleted too.'],
    ])('says how many registrations are deleted with it', async (rows, text) => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      if (rows) mockEventsSvc.getRegistrations.mockResolvedValue(rows);
      else mockEventsSvc.getRegistrations.mockRejectedValue(new TypeError('offline'));
      mockConfirmDialogSvc.confirm.mockResolvedValue(false);
      await createComponent('e-1');
      await fixture.whenStable();
      await component['deleteEvent']();
      expect(mockConfirmDialogSvc.confirm.mock.calls[0]?.[0].message).toContain(text);
    });

    it('should delete the event and navigate back to the list on confirm', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockEventsFrontendSvc.delete.mockResolvedValue(true);

      await createComponent('e-1');
      await fixture.whenStable();

      await component['deleteEvent']();

      const question = mockConfirmDialogSvc.confirm.mock.calls[0]?.[0];
      expect(question.title).toBe('Delete “Town Hall”?');
      expect(question.message).toBe('Nobody has registered for it. You can’t undo this.');
      expect(mockEventsFrontendSvc.delete).toHaveBeenCalledWith('e-1');
      expect(mockEventsFrontendSvc.triggerRefresh).toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event deleted');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/events']);
    });

    it('keeps the event and its registrations when the user says no', async () => {
      mockEventsFrontendSvc.getById.mockResolvedValue({ id: 'e-1', name: 'Town Hall' });
      mockConfirmDialogSvc.confirm.mockResolvedValue(false);
      await createComponent('e-1');
      await fixture.whenStable();

      await component['deleteEvent']();

      expect(mockConfirmDialogSvc.confirm).toHaveBeenCalledTimes(1);
      expect(mockEventsFrontendSvc.delete).not.toHaveBeenCalled();
      expect(mockRouter.navigate).not.toHaveBeenCalled();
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
