import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TeamsService } from '@experiences/teams/services/teams-service';
import { WorkflowFormComponent } from './workflow-form';
import { WorkflowsService } from '../services/workflows-service';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';

// These tests drive component logic through its signals/methods (no template render) so they stay
// fast and don't need the deep DI of the query-builder / rich-email editor.
describe('WorkflowFormComponent', () => {
  let component: WorkflowFormComponent;
  let fixture: ComponentFixture<WorkflowFormComponent>;

  let mockWorkflowsSvc: any;
  let mockShiftsSvc: any;
  let mockTagsSvc: any;
  let mockFormsSvc: any;
  let mockListsSvc: any;
  let mockTeamsSvc: any;
  let mockAlertSvc: any;
  let mockActivitySvc: any;
  let mockDialogSvc: any;
  let mockRouter: any;
  let mockActivatedRoute: any;

  const emptyList = { rows: [], count: 0 };

  beforeEach(() => {
    mockWorkflowsSvc = {
      getById: vi.fn().mockResolvedValue(null),
      getSteps: vi.fn().mockResolvedValue([]),
      getEnrollments: vi.fn().mockResolvedValue([]),
      getRuns: vi.fn().mockResolvedValue([]),
      list: vi.fn().mockResolvedValue({ rows: [], summary: { total: 0, active: 0, runs30d: 0 } }),
      addWithSteps: vi.fn().mockResolvedValue({ id: 'new-1' }),
      updateWithSteps: vi.fn().mockResolvedValue({ success: true }),
      update: vi.fn().mockResolvedValue({ id: 'wf-1' }),
      delete: vi.fn().mockResolvedValue(true),
      setStatus: vi.fn().mockResolvedValue({ success: true }),
      cancelEnrollment: vi.fn(),
      triggerRefresh: vi.fn(),
    };
    mockShiftsSvc = { getAll: vi.fn().mockResolvedValue(emptyList) };
    mockTagsSvc = { getAll: vi.fn().mockResolvedValue({ rows: [{ id: 't1', name: 'volunteer' }], count: 1 }) };
    mockFormsSvc = { getAll: vi.fn().mockResolvedValue(emptyList) };
    mockListsSvc = { getAll: vi.fn().mockResolvedValue(emptyList) };
    mockTeamsSvc = { getAll: vi.fn().mockResolvedValue(emptyList) };
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
    mockActivitySvc = { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) };
    mockDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
    mockRouter = { navigate: vi.fn().mockResolvedValue(true) };
    mockActivatedRoute = { snapshot: { paramMap: { get: vi.fn().mockReturnValue(null) } } };
  });

  async function createComponent(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [WorkflowFormComponent],
      providers: [
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: Router, useValue: mockRouter },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
      ],
    })
      .overrideComponent(WorkflowFormComponent, {
        set: {
          providers: [
            { provide: WorkflowsService, useValue: mockWorkflowsSvc },
            { provide: ShiftsService, useValue: mockShiftsSvc },
            { provide: TagsService, useValue: mockTagsSvc },
            { provide: FormsService, useValue: mockFormsSvc },
            { provide: ListsService, useValue: mockListsSvc },
            { provide: TeamsService, useValue: mockTeamsSvc },
          ],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(WorkflowFormComponent);
    component = fixture.componentInstance;
  }

  it('should start in new mode with the trigger picker showing', async () => {
    await createComponent();
    component.ngOnInit();
    expect(component['isNew']()).toBe(true);
    expect(component['triggerSelected']()).toBe(false);
    expect(mockWorkflowsSvc.getById).not.toHaveBeenCalled();
  });

  it('should select a trigger, default the name, seed a step, and reveal the sequence', async () => {
    await createComponent();
    component.ngOnInit();

    component['selectTrigger']('web_form_submitted');

    expect(component['triggerSelected']()).toBe(true);
    expect(component['payload']().trigger_type).toBe('web_form_submitted');
    expect(component['payload']().name).toBe('Form submitted automation');
    expect(component['steps']().length).toBe(1);
    expect(component['steps']()[0].kind).toBe('send_email');
  });

  it('should insert and remove steps at a given position', async () => {
    await createComponent();
    component.ngOnInit();
    component['selectTrigger']('manual');

    component['addStepAt'](0, 'wait');
    expect(component['steps']()[0].kind).toBe('wait');
    expect(component['steps']().length).toBe(2);

    component['removeStep'](0);
    expect(component['steps']()[0].kind).toBe('send_email');
    expect(component['steps']().length).toBe(1);
  });

  it('should reorder steps by drag, moving an item within the sequence', async () => {
    await createComponent();
    component.ngOnInit();
    component['selectTrigger']('manual');
    component['steps'].set([]);
    component['addStepAt'](0, 'send_email');
    component['addStepAt'](1, 'wait');
    component['addStepAt'](2, 'add_tag');

    // Drag the add_tag step (index 2) up to the top.
    component['reorderStep']({ previousIndex: 2, currentIndex: 0 } as any);

    expect(component['steps']().map((s) => s.kind)).toEqual(['add_tag', 'send_email', 'wait']);
  });

  it('should reflect the dragged order in the save payload, so derived step_number follows the drag', async () => {
    await createComponent();
    component.ngOnInit();
    component['selectTrigger']('manual');
    component['steps'].set([]);
    component['addStepAt'](0, 'send_email');
    component['setStepEmailSubject'](0, 'Welcome');
    component['addStepAt'](1, 'send_email');
    component['setStepEmailSubject'](1, 'Nudge');

    component['reorderStep']({ previousIndex: 1, currentIndex: 0 } as any);

    // toStepPayload() is exactly what saveSteps persists; the backend assigns step_number = idx + 1,
    // so the new array order is the new step ordering.
    const payload = component['toStepPayload']();
    expect(payload.map((p) => p.subject)).toEqual(['Nudge', 'Welcome']);
  });

  it('should leave the sequence untouched when a step is dropped in place', async () => {
    await createComponent();
    component.ngOnInit();
    component['selectTrigger']('manual');
    component['steps'].set([]);
    component['addStepAt'](0, 'send_email');
    component['addStepAt'](1, 'wait');

    component['reorderStep']({ previousIndex: 0, currentIndex: 0 } as any);

    expect(component['steps']().map((s) => s.kind)).toEqual(['send_email', 'wait']);
  });

  it('should map steps to the kind-aware save payload (dropping the client uid)', async () => {
    await createComponent();
    component.ngOnInit();
    component['selectTrigger']('tag_added');
    component['tags'].set([{ id: 't1', name: 'volunteer' }]);
    component['steps'].set([]);
    component['addStepAt'](0, 'add_tag');
    component['setStepTag'](0, 't1');

    const payload = component['toStepPayload']();
    expect(payload).toEqual([
      expect.objectContaining({ kind: 'add_tag', config: { tag_id: 't1', tag_name: 'volunteer' } }),
    ]);
    expect((payload[0] as Record<string, unknown>)['uid']).toBeUndefined();
  });

  it('should create the automation and its steps on save', async () => {
    await createComponent();
    component.ngOnInit();
    component['selectTrigger']('manual');
    component['payload'].update((p) => ({ ...p, name: 'Welcome series' }));

    await component['save']();

    expect(mockWorkflowsSvc.addWithSteps).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: 'Welcome series' }),
      expect.any(Array),
    );
    expect(mockWorkflowsSvc.triggerRefresh).toHaveBeenCalled();
    expect(component['workflowId']()).toBe('new-1');
  });

  it('stays a new automation when the save is refused, so saving again creates it once', async () => {
    await createComponent();
    component.ngOnInit();
    component['selectTrigger']('manual');
    component['payload'].update((p) => ({ ...p, name: 'Welcome series' }));
    mockWorkflowsSvc.addWithSteps.mockRejectedValueOnce(new Error('Step 1 cannot be used'));

    await expect(component['save']()).resolves.toBe(false);
    expect(mockAlertSvc.showError).toHaveBeenCalledWith('Step 1 cannot be used');
    expect(component['isNew']()).toBe(true);

    await expect(component['save']()).resolves.toBe(true);
    expect(mockWorkflowsSvc.addWithSteps).toHaveBeenCalledTimes(2);
    expect(mockWorkflowsSvc.updateWithSteps).not.toHaveBeenCalled();
  });

  it('should load an existing automation, steps, enrollments and runs in edit mode', async () => {
    mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('wf-1');
    mockWorkflowsSvc.getById.mockResolvedValue({
      name: 'Volunteer follow-up',
      description: 'Say hi',
      trigger_type: 'web_form_submitted',
      trigger_event_id: null,
      status: 'active',
      conditions: null,
    });
    mockWorkflowsSvc.getSteps.mockResolvedValue([
      { kind: 'wait', config: null, delay_days: 2, delay_unit: 'days', subject: null },
    ]);
    mockWorkflowsSvc.getEnrollments.mockResolvedValue([{ id: 'enr-1', status: 'active', current_step_number: 1 }]);
    mockWorkflowsSvc.getRuns.mockResolvedValue([{ id: 'run-1', status: 'success' }]);

    await createComponent();
    component.ngOnInit();
    await Promise.resolve();
    await Promise.resolve();

    expect(component['isNew']()).toBe(false);
    expect(component['payload']().name).toBe('Volunteer follow-up');
    expect(component['steps']()[0].kind).toBe('wait');
    expect(component['enrollments']().length).toBe(1);
    expect(component['runs']().length).toBe(1);
  });
});
