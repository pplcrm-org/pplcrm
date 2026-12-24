import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { LogInteraction } from './log-interaction';
import { LogInteractionWindow } from './log-interaction-window';

describe('LogInteraction', () => {
  it('offers all four interaction types and reports the chosen one', async () => {
    await TestBed.configureTestingModule({ imports: [LogInteraction] }).compileComponents();
    const fixture = TestBed.createComponent(LogInteraction);
    const chosen = vi.fn();
    fixture.componentInstance.chosen.subscribe(chosen);
    fixture.detectChanges();
    expect(fixture.componentInstance['options'].map((o) => o.value)).toEqual(['call', 'door_knock', 'note', 'meeting']);

    fixture.nativeElement.querySelectorAll('ul button')[1].click();
    expect(chosen).toHaveBeenCalledWith('door_knock');
  });

  // On a phone this button is inside the header's menu, where a window disappears with the menu.
  it('holds no window itself', () => {
    const fixture = TestBed.createComponent(LogInteraction);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('ul button').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog')).toBeNull();
  });
});

describe('LogInteractionWindow', () => {
  let fixture: ComponentFixture<LogInteractionWindow>;
  let component: LogInteractionWindow;
  let mockActivitySvc: { logInteraction: ReturnType<typeof vi.fn> };
  let mockAlertSvc: { showSuccess: ReturnType<typeof vi.fn>; showError: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    mockActivitySvc = { logInteraction: vi.fn().mockResolvedValue(undefined) };
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [LogInteractionWindow],
      providers: [
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: AlertService, useValue: mockAlertSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LogInteractionWindow);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('entity', 'persons');
    fixture.componentRef.setInput('entityId', 'p-1');
    fixture.detectChanges();
  });

  it('opens for the chosen type', () => {
    stubDialogMethods();
    component.open('call');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog h3').textContent).toContain('Log call');
  });

  it('logs the chosen interaction, toasts, closes, and emits', async () => {
    const emitted = vi.fn();
    component.logged.subscribe(emitted);

    component.open('door_knock');
    component['note'].set('spoke at the door');
    await component['save']();

    expect(mockActivitySvc.logInteraction).toHaveBeenCalledWith({
      entity: 'persons',
      entityId: 'p-1',
      type: 'door_knock',
      note: 'spoke at the door',
    });
    expect(mockAlertSvc.showSuccess).toHaveBeenCalled();
    expect(component['selected']()).toBeNull();
    expect(emitted).toHaveBeenCalled();
  });

  it('surfaces an error toast and stays open when logging fails', async () => {
    mockActivitySvc.logInteraction.mockRejectedValueOnce(new Error('boom'));
    component.open('call');
    await component['save']();

    expect(mockAlertSvc.showError).toHaveBeenCalled();
    expect(component['selected']()).not.toBeNull();
  });

  it('logs once when Save is clicked twice quickly', async () => {
    component.open('call');
    await Promise.all([component['save'](), component['save']()]);

    expect(mockActivitySvc.logInteraction).toHaveBeenCalledTimes(1);
  });

  // F5:REC-2: the window stays open while the page below it moves to the next record.
  it('logs to the record the window was opened for', async () => {
    component.open('call');
    fixture.componentRef.setInput('entityId', 'p-2');
    fixture.detectChanges();
    await component['save']();
    expect(mockActivitySvc.logInteraction).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'p-1' }));
  });

  // UX-18
  it('asks before a typed note is dropped', async () => {
    stubDialogMethods();
    const confirm = vi.spyOn(TestBed.inject(ConfirmDialogService), 'confirm').mockResolvedValue(false);
    component.open('call');
    component['note'].set('Left a voicemail');
    fixture.detectChanges();
    const closeButton = fixture.nativeElement.querySelector('dialog button[aria-label="Close"]');
    closeButton.click();
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(component['selected']()).not.toBeNull();

    confirm.mockResolvedValue(true);
    closeButton.click();
    await vi.waitFor(() => expect(component['selected']()).toBeNull());
  });
});
