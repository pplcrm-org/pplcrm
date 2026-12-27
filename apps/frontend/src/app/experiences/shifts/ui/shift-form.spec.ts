import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ShiftFormComponent } from './shift-form';
import { ShiftsService } from '../services/shifts-service';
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

    mockAlertSvc = { showError: vi.fn(), showSuccess: vi.fn() };
    mockRouter = { navigate: vi.fn() };
    mockConfirmDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
  });

  async function createComponent(id?: string) {
    await TestBed.configureTestingModule({
      imports: [ShiftFormComponent],
      providers: [
        { provide: ShiftsService, useValue: mockShiftsSvc },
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
    }).compileComponents();

    fixture = TestBed.createComponent(ShiftFormComponent);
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

  it('should initialize an empty form in new mode', async () => {
    await createComponent();
    await fixture.whenStable();

    expect(component['isNew']()).toBe(true);
    expect(mockShiftsSvc.getById).not.toHaveBeenCalled();
  });

  it('should load an existing volunteer event in edit mode', async () => {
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

    await createComponent('v-1');
    await fixture.whenStable();

    expect(mockShiftsSvc.getById).toHaveBeenCalledWith('v-1');
    expect(component['payload']().name).toBe('Weekend Canvass');
    expect(component['payload']().capacity).toBe(20);
  });

  it('shows the public link once', async () => {
    mockShiftsSvc.getById.mockResolvedValue({ ...validPayload, id: 'v-1' });
    await createComponent('v-1');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('button[aria-label="Copy link"]')).toHaveLength(1);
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
      'The shift can’t end before it starts. Check the dates and times.',
    );
    expect(mockShiftsSvc.add).not.toHaveBeenCalled();
  });

  it('should block saving when the slug is already in use', async () => {
    await createComponent();
    await fixture.whenStable();

    component['payload'].set(validPayload);
    component['slugUnique'].set(false);

    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalledWith('That page address is already in use. Try adding the date.');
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
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Shift created.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/shifts', 'new-event-id']);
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
    expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Shift updated.');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/shifts', 'v-1']);
  });

  describe('deleteEvent', () => {
    it('should delete the volunteer event and navigate back to the list on confirm', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
      mockShiftsSvc.delete.mockResolvedValue(true);

      await createComponent('v-1');
      await fixture.whenStable();

      await component['deleteEvent']();

      const question = TestBed.inject(ConfirmDialogService).confirm;
      expect(question).toHaveBeenCalledWith(
        expect.objectContaining({ title: expect.stringContaining('Weekend Canvass') }),
      );
      expect(mockShiftsSvc.delete).toHaveBeenCalledWith('v-1');
      expect(mockShiftsSvc.triggerRefresh).toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Shift deleted');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/shifts']);
    });
  });

  it('deletes the shift the question named when the page has another address by the time of the answer', async () => {
    mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', name: 'Weekend Canvass' });
    mockShiftsSvc.delete.mockResolvedValue(true);
    mockConfirmDialogSvc.confirm.mockImplementation(() => {
      fixture.componentRef.setInput('id', 'v-2');
      fixture.detectChanges();
      return Promise.resolve(true);
    });
    await createComponent('v-1');
    await fixture.whenStable();

    await component['deleteEvent']();

    expect(mockConfirmDialogSvc.confirm.mock.calls[0]?.[0].title).toContain('Weekend Canvass');
    expect(mockShiftsSvc.delete.mock.calls).toEqual([['v-1']]);
  });

  it('deletes nothing when the user says no, and keeps the page when the server refuses', async () => {
    mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', ...validPayload });
    mockConfirmDialogSvc.confirm.mockResolvedValueOnce(false);
    await createComponent('v-1');
    await fixture.whenStable();

    await component['deleteEvent']();
    expect(mockConfirmDialogSvc.confirm).toHaveBeenCalledTimes(1);
    expect(mockShiftsSvc.delete).not.toHaveBeenCalled();

    mockShiftsSvc.delete.mockRejectedValue(new Error('This shift has already started.'));
    await component['deleteEvent']();
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('This shift has already started.');
    expect(mockAlertSvc.showSuccess).not.toHaveBeenCalled();
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  it('creates one shift on a double click, and keeps what was typed when the server refuses it', async () => {
    mockShiftsSvc.add.mockRejectedValueOnce(new Error('pplCRM did not answer.')).mockResolvedValue({ id: 'v-9' });
    await createComponent();
    await fixture.whenStable();
    component['payload'].set(validPayload);

    expect(await Promise.all([component['save'](), component['save']()])).toEqual([false, false]);
    expect(mockShiftsSvc.add).toHaveBeenCalledTimes(1);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('pplCRM did not answer.');
    expect(mockRouter.navigate).not.toHaveBeenCalled();
    expect(component['payload']()).toEqual(validPayload);

    expect(await component['save']()).toBe(true);
    expect(mockShiftsSvc.add).toHaveBeenCalledTimes(2);
  });

  it('does not turn a typed capacity of 0 into an unlimited shift', async () => {
    mockShiftsSvc.add.mockResolvedValue({ id: 'v-9' });
    await createComponent();
    await fixture.whenStable();
    component['payload'].set({ ...validPayload, capacity: 0 });
    expect(await component['save']()).toBe(false);
    expect(mockShiftsSvc.add).not.toHaveBeenCalled();

    component['payload'].set({ ...validPayload, capacity: 1 });
    expect(await component['save']()).toBe(true);
    expect(mockShiftsSvc.add.mock.calls[0]?.[0].capacity).toBe(1);
  });

  // F2:OPS-15, the same fault on the page for shifts
  it('asks nothing about edits of an event that was just deleted', async () => {
    mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', ...validPayload, fields: ['email', 'notes'] });
    await createComponent('v-1');
    await vi.waitFor(() => expect(component['payload']().name).toBe('Weekend Canvass'));
    component['form'].name().value.set('Weekend Canvass 2');
    component['form'].name().markAsDirty();
    component['selectedFields'].set(['email']);
    expect(component['dirtyFieldCount']()).toBe(2);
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

  describe('signup fields', () => {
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
    it('counts and saves a changed signup field alone', async () => {
      mockShiftsSvc.getById.mockResolvedValue({ id: 'v-1', ...validPayload, fields: ['email', 'notes'] });
      mockShiftsSvc.update.mockResolvedValue(undefined);
      await createComponent('v-1');
      await vi.waitFor(() => expect(component['payload']().name).toBe('Weekend Canvass'));
      await fixture.whenStable();
      component['slugChecking'].set(false);
      const saveButton = (): HTMLButtonElement | undefined => {
        fixture.detectChanges();
        const buttons: HTMLButtonElement[] = [...fixture.nativeElement.querySelectorAll('pc-form-actions button')];
        return buttons.find((button) => button.textContent?.includes('Save shift'));
      };
      expect(component['dirtyFieldCount']()).toBe(0);

      component['selectedFields'].set(['email']);
      expect(component['dirtyFieldCount']()).toBe(1);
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
