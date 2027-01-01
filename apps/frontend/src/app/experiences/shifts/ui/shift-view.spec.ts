import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { vi, describe, beforeEach, it, expect } from 'vitest';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ShiftViewComponent } from './shift-view';
import { ShiftsService } from '../services/shifts-service';
import type { RosterRow } from './shift-roster';
import { PersonsService } from '../../persons/services/persons-service';
import { VolunteerService } from '../../../services/api/volunteer-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

const mockShiftData = {
  id: '1',
  name: 'Weekend Canvass',
  slug: 'weekend-canvass',
  location_address: 'Central Park',
  start_time: '2026-08-01T09:00:00Z',
  end_time: '2026-08-01T12:00:00Z',
  capacity: 5,
};

const row = (id: string): RosterRow => ({
  id,
  person_id: `p-${id}`,
  status: 'attended',
  hours_worked: null,
  notes: null,
  first_name: 'Jane',
  last_name: null,
  email: null,
});

let component: ShiftViewComponent;
let fixture: ComponentFixture<ShiftViewComponent>;
let mockShiftsSvc: any;
let mockVolunteerSvc: any;
let mockAlertSvc: any;
let mockActivatedRoute: any;
let mockActivitySvc: any;
let mockDialogSvc: any;
let mockRouter: any;

describe('ShiftViewComponent', () => {
  beforeEach(async () => {
    mockShiftsSvc = {
      getById: vi.fn().mockResolvedValue(mockShiftData),
      delete: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
    };

    mockVolunteerSvc = {
      getShiftsForEvent: vi
        .fn()
        .mockResolvedValue([{ id: 's1', person_id: 'p1', first_name: 'Jane', status: 'signed_up' }]),
      updateShift: vi.fn(),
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
    mockRouter = { navigate: vi.fn(), url: '/shifts/1' };

    await TestBed.configureTestingModule({
      imports: [ShiftViewComponent],
      providers: [
        provideRouter([]),
        { provide: Router, useValue: mockRouter },
        { provide: ShiftsService, useValue: mockShiftsSvc },
        { provide: VolunteerService, useValue: mockVolunteerSvc },
        { provide: PersonsService, useValue: { getAll: vi.fn() } },
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: AuthService, useValue: { getUser: vi.fn().mockReturnValue({ tenant_slug: 'testorg' }) } },
      ],
    })
      .overrideComponent(ShiftViewComponent, {
        set: { providers: [{ provide: VolunteerService, useValue: mockVolunteerSvc }] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(ShiftViewComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', '1');
    fixture.detectChanges();
  });

  it('should load event details and the volunteer roster', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    // F5:REC-15: the page reports a failure itself, and only while this record is still wanted.
    expect(mockShiftsSvc.getById).toHaveBeenCalledWith('1', { skipErrorHandler: true });
    expect(mockVolunteerSvc.getShiftsForEvent).toHaveBeenCalledWith('1', { skipErrorHandler: true });
    expect(component['event']()).toEqual(mockShiftData);
    expect(component['roster']()).toHaveLength(1);
  });

  const page = (): string => String((fixture.nativeElement as HTMLElement).textContent);

  it('keeps the shift and claims no numbers when only its volunteers cannot be loaded', async () => {
    await fixture.whenStable();
    mockVolunteerSvc.getShiftsForEvent.mockRejectedValueOnce(new TypeError('offline'));
    mockShiftsSvc.getById.mockResolvedValue({ ...mockShiftData, id: '2' });
    fixture.componentRef.setInput('id', '2');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page()).toContain('We couldn’t load the volunteers of this shift.');
    });
    expect(page()).toContain('Weekend Canvass');
    expect(page()).not.toContain('No volunteers have signed up yet');
    expect(component['eventTabs']()[0]?.badge).toBeUndefined();
    expect(component['remainingCapacity']()).toBe('—');
    expect(mockAlertSvc.showError).not.toHaveBeenCalled();

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page()).toContain('Jane');
    expect(component['remainingCapacity']()).toBe(4);
  });

  it('says that the shift could not be loaded, not that it was deleted', async () => {
    await fixture.whenStable();
    mockShiftsSvc.getById.mockRejectedValueOnce(new TypeError('offline'));
    fixture.componentRef.setInput('id', '2');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page()).toContain('We couldn’t load this shift.');
    expect(page()).not.toContain('It may have been deleted');
  });

  it('should compute remaining capacity from the roster size', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['event'].set({ ...mockShiftData, capacity: 5 });
    component['roster'].set([row('s1'), row('s2')]);

    expect(component['remainingCapacity']()).toBe(3);
  });

  it('should report unlimited capacity when the event has no capacity set', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['event'].set({ ...mockShiftData, capacity: null });
    expect(component['remainingCapacity']()).toBe('Unlimited');
  });

  it('should build the public signup url on the tenant subdomain from the event slug', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component['publicUrl']()).toBe('https://testorg.localhost/v/weekend-canvass');
    expect(component['embedCodes']()[0]?.code).toContain('<iframe src="https://testorg.localhost/v/weekend-canvass"');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Put it on your website"]'),
    ).not.toBeNull();
  });

  it('should return an empty public url when the event has no slug', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['event'].set({ ...mockShiftData, slug: null });
    expect(component['publicUrl']()).toBe('');
    expect(component['embedCodes']()).toEqual([]);
  });

  it('should detect whether the event has passed', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['event'].set({ ...mockShiftData, end_time: '2000-01-01T00:00:00Z' });
    expect(component['eventPassed']()).toBe(true);

    component['event'].set({ ...mockShiftData, end_time: '2999-01-01T00:00:00Z' });
    expect(component['eventPassed']()).toBe(false);
  });

  it('should navigate to the edit route relative to the current route', async () => {
    await fixture.whenStable();
    fixture.detectChanges();

    component['editEvent']();

    expect(mockRouter.navigate).toHaveBeenCalledWith(['edit'], { relativeTo: mockActivatedRoute });
  });

  describe('deleteEvent', () => {
    it('should do nothing when the confirmation dialog is cancelled', async () => {
      mockDialogSvc.confirm.mockResolvedValue(false);

      await component['deleteEvent']();

      expect(mockShiftsSvc.delete).not.toHaveBeenCalled();
    });

    it('should delete, refresh and navigate back to the shifts list on confirm', async () => {
      mockDialogSvc.confirm.mockResolvedValue(true);

      await component['deleteEvent']();

      expect(mockShiftsSvc.delete).toHaveBeenCalledWith('1');
      expect(mockShiftsSvc.triggerRefresh).toHaveBeenCalled();
      expect(mockAlertSvc.showSuccess).toHaveBeenCalledWith('Shift deleted');
      expect(mockRouter.navigate).toHaveBeenCalledWith(['/shifts']);
    });

    it('should show an error alert when deletion fails', async () => {
      mockDialogSvc.confirm.mockResolvedValue(true);
      mockShiftsSvc.delete.mockRejectedValue(new Error('Server exploded'));

      await component['deleteEvent']();

      expect(mockAlertSvc.showError).toHaveBeenCalledWith('Server exploded');
    });
  });

  // F4:SHR-1: J or K moved on under the open question, and the next shift was deleted.
  describe('when the record changes', () => {
    const loadNext = async (load: Promise<unknown>) => {
      mockShiftsSvc.getById.mockReturnValueOnce(load);
      fixture.componentRef.setInput('id', '2');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };

    it('deletes the shift the question was asked about', async () => {
      await fixture.whenStable();
      let answer: (yes: boolean) => void = () => undefined;
      mockDialogSvc.confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      mockShiftsSvc.delete.mockResolvedValue(true);
      const deleting = component['deleteEvent']();
      // Item 305: the next shift can be on screen behind the question, so the question names its own.
      expect(mockDialogSvc.confirm.mock.calls.at(-1)?.[0].title).toBe(`Delete “${component['event']()?.name}”?`);
      await loadNext(Promise.resolve({ ...component['event'](), id: '2' }));
      expect(component['event']()?.id).toBe('2');
      answer(true);
      await deleting;
      expect(mockShiftsSvc.delete.mock.calls).toEqual([['1']]);
    });

    it('takes the previous shift off the screen when the next one cannot be loaded', async () => {
      await fixture.whenStable();
      await loadNext(Promise.reject(new Error('network')));
      expect(component['event']()).toBeNull();
      await component['deleteEvent']();
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
      expect(mockShiftsSvc.delete).not.toHaveBeenCalled();
    });

    it('does not keep the volunteers of the previous shift when those of the next one fail to load', async () => {
      await fixture.whenStable();
      expect(component['roster']()).toHaveLength(1);
      mockVolunteerSvc.getShiftsForEvent.mockRejectedValueOnce(new Error('network'));
      await loadNext(Promise.resolve({ ...component['event'](), id: '2' }));
      expect(component['event']()?.id).toBe('2');
      expect(component['roster']()).toEqual([]);
    });
  });

  describe('leaving with typed notes', () => {
    const typeNotes = async (text: string): Promise<void> => {
      const notes = await vi.waitFor(() => {
        fixture.detectChanges();
        const page: HTMLElement = fixture.nativeElement;
        const input = page.querySelector<HTMLInputElement>('input[aria-label="Notes on Jane"]');
        if (!input) throw new Error('The roster is not shown yet');
        return input;
      });
      notes.value = text;
      notes.dispatchEvent(new Event('input'));
    };

    it('asks nothing when nothing was typed', () => {
      expect(component.canDeactivate()).toBe(true);
    });

    it('saves them first and then leaves without a question', async () => {
      mockVolunteerSvc.updateShift.mockResolvedValue({ id: 's1' });
      await typeNotes('Has a van');
      expect(await component.canDeactivate()).toBe(true);
      expect(mockVolunteerSvc.updateShift.mock.calls.map((call: unknown[]) => call.slice(0, 2))).toEqual([
        ['s1', { notes: 'Has a van' }],
      ]);
      expect(mockDialogSvc.confirm).not.toHaveBeenCalled();
    });

    it('asks when they cannot be saved', async () => {
      mockVolunteerSvc.updateShift.mockRejectedValue(new Error('Refused'));
      mockDialogSvc.confirm.mockResolvedValue(false);
      await typeNotes('Has a van');
      expect(await component.canDeactivate()).toBe(false);
      expect(mockDialogSvc.confirm.mock.calls[0][0].message).toContain('1 volunteer');
    });

    // F2:OPS-15, moved here with the roster
    it('asks nothing after the shift is deleted', async () => {
      await typeNotes('Has a van');
      let leave: unknown;
      mockRouter.navigate.mockImplementation(() => {
        leave = component.canDeactivate();
        return Promise.resolve(true);
      });
      await component['deleteEvent']();
      expect(leave).toBe(true);
      expect(mockVolunteerSvc.updateShift).not.toHaveBeenCalled();
    });
  });
});
