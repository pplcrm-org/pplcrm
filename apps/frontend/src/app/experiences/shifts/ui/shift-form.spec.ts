import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ShiftFormComponent } from './shift-form';
import { ShiftsService } from '../services/shifts-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { PersonsService } from '../../persons/services/persons-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';

const validPayload = {
  name: 'Weekend Canvass',
  slug: 'weekend-canvass',
  description: '',
  location_address: '',
  start_time: '2026-08-01T09:00',
  end_time: '2026-08-01T12:00',
  capacity: null as number | null,
  contact_email: '',
  contact_phone: '',
  is_private: false,
  send_reminder: true,
  send_signup_confirmation: true,
  send_volunteer_alert: true,
};

describe('ShiftFormComponent', () => {
  let component: ShiftFormComponent;
  let fixture: ComponentFixture<ShiftFormComponent>;
  let mockShiftsSvc: any;
  let mockVolunteerSvc: any;
  let mockPersonsSvc: any;
  let mockAlertSvc: any;
  let mockRouter: any;
  let mockConfirmDialogSvc: any;

  beforeEach(() => {
    mockShiftsSvc = {
      getById: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      triggerRefresh: vi.fn(),
      checkSlugUnique: vi.fn().mockResolvedValue({ unique: true }),
    };

    mockVolunteerSvc = {
      getShiftsForEvent: vi.fn().mockResolvedValue([]),
      signupVolunteer: vi.fn(),
      updateShift: vi.fn(),
      deleteShift: vi.fn(),
    };

    mockPersonsSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
    };

    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
    mockRouter = { navigate: vi.fn() };
    mockConfirmDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
  });

  async function createComponent(id?: string) {
    await TestBed.configureTestingModule({
      imports: [ShiftFormComponent],
      providers: [
        { provide: ShiftsService, useValue: mockShiftsSvc },
        { provide: VolunteerService, useValue: mockVolunteerSvc },
        { provide: PersonsService, useValue: mockPersonsSvc },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: {} },
        { provide: ConfirmDialogService, useValue: mockConfirmDialogSvc },
        {
          provide: SettingsService,
          useValue: {
            snapshotSignal: signal<Record<string, unknown>>({ 'organization.timezone': 'America/Toronto' }),
            load: vi.fn().mockResolvedValue({}),
          },
        },
      ],
    })
      .overrideComponent(ShiftFormComponent, {
        set: { providers: [{ provide: VolunteerService, useValue: mockVolunteerSvc }] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(ShiftFormComponent);
    component = fixture.componentInstance;
    if (id) fixture.componentRef.setInput('id', id);
    fixture.detectChanges();
  }

  it('should initialize an empty form in new mode WITHOUT fetching any volunteer list up front', async () => {
    // Regression guard: the form used to load up to 1000 full person rows on open just to
    // search them client-side. Volunteer matches are now fetched per search keystroke.
    await createComponent();
    await fixture.whenStable();

    expect(component['isNew']()).toBe(true);
    expect(mockShiftsSvc.getById).not.toHaveBeenCalled();
    expect(mockPersonsSvc.getAll).not.toHaveBeenCalled();
  });

  it('should load an existing volunteer event and its roster in edit mode', async () => {
    const mockEvent = {
      id: 'v-1',
      name: 'Weekend Canvass',
      slug: 'weekend-canvass',
      description: 'Door knocking',
      location_address: 'Central Park',
      start_time: '2026-08-01T09:00:00Z',
      end_time: '2026-08-01T12:00:00Z',
      capacity: 20,
      is_private: false,
    };
    mockShiftsSvc.getById.mockResolvedValue(mockEvent);
    mockVolunteerSvc.getShiftsForEvent.mockResolvedValue([{ id: 's1', person_id: 'p1', first_name: 'Jane' }]);

    await createComponent('v-1');
    await fixture.whenStable();
    await component['loadRoster']();

    expect(mockShiftsSvc.getById).toHaveBeenCalledWith('v-1');
    expect(component['payload']().name).toBe('Weekend Canvass');
    expect(component['payload']().capacity).toBe(20);
    expect(component['roster']()).toEqual([{ id: 's1', person_id: 'p1', first_name: 'Jane' }]);
  });

  it('should not save when the form is invalid', async () => {
    await createComponent();
    await fixture.whenStable();

    expect(component['form']().invalid()).toBe(true);

    await component['save']();

    expect(mockShiftsSvc.add).not.toHaveBeenCalled();
  });

  it('should block saving when the end time is before the start time', async () => {
    await createComponent();
    await fixture.whenStable();

    component['payload'].set({ ...validPayload, start_time: '2026-08-01T12:00', end_time: '2026-08-01T09:00' });

    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      'The event cannot end before it starts, please check the dates and times again.',
    );
    expect(mockShiftsSvc.add).not.toHaveBeenCalled();
  });

  it('should block saving when the slug is already in use', async () => {
    await createComponent();
    await fixture.whenStable();

    component['payload'].set(validPayload);
    component['slugUnique'].set(false);

    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith(
      'This URL slug is already in use. Please choose a different one.',
    );
    expect(mockShiftsSvc.add).not.toHaveBeenCalled();
  });

  it('should add a new volunteer event and navigate to it on success', async () => {
    mockShiftsSvc.add.mockResolvedValue({ id: 'new-event-id' });

    await createComponent();
    await fixture.whenStable();

    component['payload'].set(validPayload);

    await component['save']();

    expect(mockShiftsSvc.add).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Weekend Canvass', slug: 'weekend-canvass' }),
    );
    expect(mockShiftsSvc.triggerRefresh).toHaveBeenCalled();
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event created.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/events/shifts', 'new-event-id']);
  });

  it('should update an existing volunteer event and navigate back to it on success', async () => {
    mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass', slug: 'weekend-canvass' });
    mockShiftsSvc.update.mockResolvedValue(undefined);

    await createComponent('v-1');
    await fixture.whenStable();

    component['payload'].set({ ...validPayload, name: 'Weekend Canvass Updated' });

    await component['save']();

    expect(mockShiftsSvc.update).toHaveBeenCalledWith(
      'v-1',
      expect.objectContaining({ name: 'Weekend Canvass Updated' }),
    );
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event updated.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/events/shifts', 'v-1']);
  });

  describe('roster management', () => {
    it('should add a volunteer to the roster and reload it', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockVolunteerSvc.signupVolunteer.mockResolvedValue({ id: 's1' });
      mockVolunteerSvc.getShiftsForEvent.mockResolvedValue([{ id: 's1', first_name: 'Vera' }]);

      await createComponent('v-1');
      await fixture.whenStable();

      await component['addVolunteer']({ id: 'v1', first_name: 'Vera' });

      expect(mockVolunteerSvc.signupVolunteer).toHaveBeenCalledWith({
        event_id: 'v-1',
        person_id: 'v1',
        status: 'signed_up',
      });
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Vera added to roster');
      expect(component['roster']()).toEqual([{ id: 's1', first_name: 'Vera' }]);
    });

    it('searches volunteers server-side and filters out those already on the roster', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockPersonsSvc.getAll.mockResolvedValue({
        rows: [
          { id: 'v1', first_name: 'Vera', last_name: 'Volunteer', email: 'vera@example.com' },
          { id: 'v2', first_name: 'Victor', last_name: 'Volunteer', email: 'victor@example.com' },
        ],
      });
      mockVolunteerSvc.getShiftsForEvent.mockResolvedValue([{ id: 's1', person_id: 'v1' }]);

      await createComponent('v-1');
      await fixture.whenStable();
      await component['loadRoster']();

      component['volunteerSearch'].set('volunteer');
      await component['fetchVolunteerMatches']();

      // The query goes to the backend, windowed to a dropdown's worth with a narrow column list, not
      // a whole-table load filtered in the browser. C5:FORMS-3: it goes by volunteer status, because
      // most volunteers do not have the old `volunteer` tag.
      expect(mockPersonsSvc.getAll).toHaveBeenCalledWith({
        searchStr: 'volunteer',
        volunteerStatus: ['prospective', 'active', 'inactive'],
        startRow: 0,
        endRow: 25,
        columns: ['id', 'first_name', 'last_name', 'email'],
      });
      // v1 is already on the roster, so only v2 is offered.
      expect(component['volunteerSearchResults']().map((v: { id: string }) => v.id)).toEqual(['v2']);
    });

    it('says who the search covers when it finds nobody', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      await createComponent('v-1');
      await fixture.whenStable();
      component['volunteerSearch'].set('nobody');
      await component['fetchVolunteerMatches']();
      fixture.detectChanges();
      const text = String((fixture.nativeElement as HTMLElement).textContent).replace(/\s+/g, ' ');
      expect(text).toContain('volunteer status of Prospective, Active or Inactive');
      expect(text).not.toContain('tagged');
    });

    it('should remove a volunteer after confirmation', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockVolunteerSvc.deleteShift.mockResolvedValue(true);

      await createComponent('v-1');
      await fixture.whenStable();

      await component['removeVolunteer']({ id: 's1' });

      expect(mockConfirmDialogSvc.confirm).toHaveBeenCalled();
      expect(mockVolunteerSvc.deleteShift).toHaveBeenCalledWith('s1');
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Volunteer removed');
    });

    it('should not remove a volunteer when the confirmation dialog is cancelled', async () => {
      mockConfirmDialogSvc.confirm.mockResolvedValue(false);

      await createComponent('v-1');
      await fixture.whenStable();

      await component['removeVolunteer']({ id: 's1' });

      expect(mockVolunteerSvc.deleteShift).not.toHaveBeenCalled();
    });

    it('should save shift details for a roster entry', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockVolunteerSvc.updateShift.mockResolvedValue(true);

      await createComponent('v-1');
      await fixture.whenStable();

      await component['saveShiftDetails']({ id: 's1', status: 'attended', hours_worked: '3', notes: 'Great job' });

      expect(mockVolunteerSvc.updateShift).toHaveBeenCalledWith('s1', {
        status: 'attended',
        hours_worked: 3,
        notes: 'Great job',
      });
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Shift details saved');
    });

    it('shows the old status again when the server refuses the new one', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockVolunteerSvc.updateShift.mockRejectedValue(new Error('This event is already at full capacity.'));
      await createComponent('v-1');
      await fixture.whenStable();
      const select = document.createElement('select');
      select.innerHTML = '<option value="signed_up"></option><option value="cancelled"></option>';

      component['onShiftStatusChange']({ id: 's1', status: 'cancelled' }, { target: select } as unknown as Event);
      await fixture.whenStable();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('This event is already at full capacity.');
      await vi.waitFor(() => expect(select.value).toBe('cancelled'));
    });

    it('should save a typed zero hours as 0, not null', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockVolunteerSvc.updateShift.mockResolvedValue(true);

      await createComponent('v-1');
      await fixture.whenStable();

      await component['saveShiftDetails']({ id: 's1', status: 'attended', hours_worked: 0, notes: '' });

      expect(mockVolunteerSvc.updateShift).toHaveBeenCalledWith('s1', {
        status: 'attended',
        hours_worked: 0,
        notes: null,
      });
    });
  });

  describe('deleteEvent', () => {
    it('should delete the volunteer event and navigate back to the list on confirm', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockShiftsSvc.delete.mockResolvedValue(true);

      await createComponent('v-1');
      await fixture.whenStable();

      await component['deleteEvent']();

      expect(mockShiftsSvc.delete).toHaveBeenCalledWith('v-1');
      expect(mockShiftsSvc.triggerRefresh).toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Event deleted');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/events/shifts']);
    });
  });

  // F2:OPS-15, the same fault on the page for shifts
  it('asks nothing about edits of an event that was just deleted', async () => {
    mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', ...validPayload, fields: ['email', 'notes'] });
    mockVolunteerSvc.getShiftsForEvent.mockResolvedValue([{ id: 's1', person_id: 'p1', first_name: 'Jane' }]);
    await createComponent('v-1');
    await vi.waitFor(() => expect(component['roster']()).toHaveLength(1));
    component['form'].name().value.set('Weekend Canvass 2');
    component['form'].name().markAsDirty();
    component['selectedFields'].set(['email']);
    component['updateShiftHours'](component['roster']()[0], 3);
    expect(component['dirtyFieldCount']()).toBe(3);
    let unsavedOnLeaving: number | undefined;
    mockRouter.navigate.mockImplementation(() => {
      unsavedOnLeaving = component['dirtyFieldCount']();
      return Promise.resolve(true);
    });
    await component['deleteEvent']();
    expect(unsavedOnLeaving).toBe(0);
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
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });

      await createComponent('v-1');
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

      expect(component['slugify']('Weekend Canvass!')).toBe('weekend-canvass');
    });
  });

  describe('typed roster hours and signup fields', () => {
    const rows = () => [
      { id: 's1', status: 'signed_up', hours_worked: null, notes: null },
      { id: 's2', status: 'signed_up', hours_worked: null, notes: null },
    ];

    it('saving one volunteer keeps the hours typed for another', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockVolunteerSvc.getShiftsForEvent.mockImplementation(() => Promise.resolve(rows()));
      await createComponent('v-1');
      await fixture.whenStable();
      await vi.waitFor(() => expect(component['roster']()).toHaveLength(2));
      const [first, second] = component['roster']();
      component['updateShiftHours'](first, 3);
      component['updateShiftHours'](second, 5);

      await component['saveShiftDetails'](first);

      expect(component['roster']()[1]).toMatchObject({ id: 's2', hours_worked: 5 });
      expect([...component['dirtyShiftIds']()]).toEqual(['s2']);
    });

    // F2:UNPROVEN-1: the answer of the save marked the row as saved and read it again.
    describe('typed while a save of the same volunteer is running', () => {
      let stored: Record<string, unknown>;
      let finish: () => void;

      beforeEach(async () => {
        stored = { id: 's1', status: 'attended', hours_worked: 1, notes: null };
        mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', ...validPayload });
        mockShiftsSvc.update.mockResolvedValue(undefined);
        mockVolunteerSvc.getShiftsForEvent.mockImplementation(() => Promise.resolve([{ ...stored }]));
        mockVolunteerSvc.updateShift.mockImplementation(
          (_id: string, row: object) =>
            new Promise<void>((resolve) => {
              finish = () => {
                Object.assign(stored, row);
                resolve();
              };
            }),
        );
        await createComponent('v-1');
        await vi.waitFor(() => expect(component['roster']()).toHaveLength(1));
        component['slugChecking'].set(false);
      });

      it.each([
        ['a status change', () => component['updateShiftStatus'](component['roster']()[0], 'no_show')],
        ['the row’s own save button', () => component['saveShiftDetails'](component['roster']()[0])],
        ['Save event', () => component['save']()],
      ])('keeps the typing and counts it as unsaved: %s', async (_what, save) => {
        component['updateShiftNotes'](component['roster']()[0], 'Van');
        const saving = save();
        await vi.waitFor(() => expect(mockVolunteerSvc.updateShift).toHaveBeenCalledTimes(1));
        component['updateShiftHours'](component['roster']()[0], 3);
        finish();
        await saving;
        expect(component['roster']()[0]).toMatchObject({ hours_worked: 3, notes: 'Van' });
        expect([...component['dirtyShiftIds']()]).toEqual(['s1']);
      });

      it('has nothing unsaved when nothing was typed meanwhile', async () => {
        component['updateShiftHours'](component['roster']()[0], 2);
        const saving = component['updateShiftStatus'](component['roster']()[0], 'attended');
        finish();
        await saving;
        expect(component['roster']()[0]).toMatchObject({ hours_worked: 2 });
        expect(component['dirtyShiftIds']().size).toBe(0);
      });
    });

    it('counts a changed signup field as unsaved', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass', fields: ['email', 'notes'] });
      await createComponent('v-1');
      await fixture.whenStable();
      expect(component['dirtyFieldCount']()).toBe(0);

      component['selectedFields'].set(['email']);
      expect(component['dirtyFieldCount']()).toBe(1);

      component['selectedFields'].set(['notes', 'email']);
      expect(component['dirtyFieldCount']()).toBe(0);
    });

    // frontend-a-4: the header counted these as unsaved, but its Save button looked only at the form.
    it('enables the header Save for a changed signup field or roster row alone', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', ...validPayload, fields: ['email', 'notes'] });
      mockShiftsSvc.update.mockResolvedValue(undefined);
      mockVolunteerSvc.getShiftsForEvent.mockResolvedValue([{ id: 's1', person_id: 'p1', first_name: 'Jane' }]);
      await createComponent('v-1');
      await vi.waitFor(() => expect(component['roster']()).toHaveLength(1));
      await fixture.whenStable();
      component['slugChecking'].set(false);
      const saveButton = (): HTMLButtonElement | undefined => {
        fixture.detectChanges();
        const buttons: HTMLButtonElement[] = [...fixture.nativeElement.querySelectorAll('pc-form-actions button')];
        return buttons.find((button) => button.textContent?.includes('Save event'));
      };
      expect(saveButton()?.disabled).toBe(true);

      component['updateShiftHours'](component['roster']()[0], 3);
      expect(saveButton()?.disabled).toBe(false);
      component['dirtyShiftIds'].set(new Set());
      expect(saveButton()?.disabled).toBe(true);

      component['selectedFields'].set(['email']);
      expect(saveButton()?.disabled).toBe(false);
      let countWhenLeaving: number | undefined;
      mockRouter.navigate.mockImplementation(() => {
        countWhenLeaving = component['dirtyFieldCount']();
        return Promise.resolve(true);
      });
      saveButton()?.click();
      await vi.waitFor(() => expect(countWhenLeaving).toBe(0));
      expect(mockShiftsSvc.update).toHaveBeenCalledWith('v-1', expect.objectContaining({ fields: ['email'] }));
    });
  });
});
