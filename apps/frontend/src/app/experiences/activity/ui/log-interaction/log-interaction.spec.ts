import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { LogInteraction } from './log-interaction';

describe('LogInteraction', () => {
  let fixture: ComponentFixture<LogInteraction>;
  let component: LogInteraction;
  let mockActivitySvc: { logInteraction: ReturnType<typeof vi.fn> };
  let mockAlertSvc: { showSuccess: ReturnType<typeof vi.fn>; showError: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    mockActivitySvc = { logInteraction: vi.fn().mockResolvedValue(undefined) };
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [LogInteraction],
      providers: [
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: AlertService, useValue: mockAlertSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LogInteraction);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('entity', 'persons');
    fixture.componentRef.setInput('entityId', 'p-1');
    fixture.detectChanges();
  });

  it('offers all four interaction types', () => {
    expect(component['options'].map((o) => o.value)).toEqual(['call', 'door_knock', 'note', 'meeting']);
  });

  it('opens the note modal when a type is chosen', () => {
    component['choose'](component['options'][0]!);
    expect(component['open']()).toBe(true);
    expect(component['selected']()?.value).toBe('call');
  });

  it('logs the chosen interaction, toasts, closes, and emits', async () => {
    const emitted = vi.fn();
    component.logged.subscribe(emitted);

    component['choose'](component['options'][1]!); // door_knock
    component['note'].set('spoke at the door');
    await component['save']();

    expect(mockActivitySvc.logInteraction).toHaveBeenCalledWith({
      entity: 'persons',
      entityId: 'p-1',
      type: 'door_knock',
      note: 'spoke at the door',
    });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalled();
    expect(component['open']()).toBe(false);
    expect(emitted).toHaveBeenCalled();
  });

  it('surfaces an error toast and stays open when logging fails', async () => {
    mockActivitySvc.logInteraction.mockRejectedValueOnce(new Error('boom'));
    component['choose'](component['options'][0]!);
    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalled();
  });

  it('logs once when Save is clicked twice quickly', async () => {
    component['choose'](component['options'][0]!);
    await Promise.all([component['save'](), component['save']()]);

    expect(mockActivitySvc.logInteraction).toHaveBeenCalledTimes(1);
  });

  // F5:REC-2: the window stays open while the page below it moves to the next record.
  it('logs to the record the window was opened for', async () => {
    component['choose'](component['options'][0]!);
    fixture.componentRef.setInput('entityId', 'p-2');
    fixture.detectChanges();
    await component['save']();
    expect(mockActivitySvc.logInteraction).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'p-1' }));
  });

  // UX-18
  it('asks before a typed note is dropped', async () => {
    stubDialogMethods();
    const confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValue(false);
    component['choose'](component['options'][0]!);
    component['note'].set('Left a voicemail');
    fixture.detectChanges();
    const closeButton = fixture.nativeElement.querySelector('dialog button[aria-label="Close"]');
    closeButton.click();
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(component['open']()).toBe(true);

    confirm.mockResolvedValue(true);
    closeButton.click();
    await vi.waitFor(() => expect(component['open']()).toBe(false));
  });
});
