import { signal } from '@angular/core';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { WorkflowFormComponent } from './workflow-form';
import { WorkflowsService } from '../services/workflows-service';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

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
  let mockUserSvc: any;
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
      getEnrollmentCounts: vi.fn().mockResolvedValue({ total: 0, active: 0 }),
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
    mockUserSvc = {
      getUsers: vi.fn().mockResolvedValue([
        { id: '11', email: 'jo@example.com', first_name: 'Jo', last_name: 'Smith' },
        { id: '12', email: 'sam@example.com', first_name: '', last_name: null },
        { id: '13', email: 'gone@example.com', first_name: 'Gone', last_name: null, deactivated_at: new Date() },
      ]),
    };
    mockAlertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
    mockActivitySvc = { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) };
    mockDialogSvc = { confirm: vi.fn().mockResolvedValue(true) };
    mockRouter = { navigate: vi.fn().mockResolvedValue(true) };
    mockActivatedRoute = { ...NO_ADDRESS_PARAMS, snapshot: { paramMap: { get: vi.fn().mockReturnValue(null) } } };
  });

  async function createComponent(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [WorkflowFormComponent],
      providers: [
        { provide: AlertService, useValue: mockAlertSvc },
        { provide: ActivityService, useValue: mockActivitySvc },
        { provide: ConfirmDialogService, useValue: mockDialogSvc },
        { provide: UserService, useValue: mockUserSvc },
        {
          provide: CustomFieldsService,
          useValue: { fields: signal([]), load: () => Promise.resolve([]) },
        },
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

  // Sweep finding frontend-a-1: the picker offered teams, and a team id was saved as the user to notify.
  it('offers the workspace users for a Notify team step and saves the chosen user id', async () => {
    await createComponent();
    component.ngOnInit();
    await vi.waitFor(() => expect(component['teamMembers']()).not.toEqual([]));
    component['selectTrigger']('manual');
    component['steps'].set([]);
    component['addStepAt'](0, 'notify_team');

    expect(component['teamMembers']()).toEqual([
      { id: '11', name: 'Jo Smith' },
      { id: '12', name: 'sam@example.com' },
    ]);
    component['setStepNotifyMember'](0, '11');
    await component['save']();
    expect(mockWorkflowsSvc.addWithSteps.mock.calls[0][1][0].config).toEqual({
      notify_user_id: '11',
      notify_user_name: 'Jo Smith',
    });
  });

  // Sweep finding frontend-a-5: these dropdowns showed their first option instead of the stored one.
  describe('dropdowns show the stored choice after reopening', () => {
    const twoOf = (kind: string) => ({
      rows: [
        { id: '1', name: `${kind} one`, object: 'people', is_dynamic: false, enddate: '2027-01-01' },
        { id: '2', name: `${kind} two`, object: 'people', is_dynamic: false, enddate: '2027-02-01' },
      ],
      count: 2,
    });
    const step = (kind: string, config: object) => ({ kind, config, delay_days: 0, delay_unit: 'days', subject: 'Hi' });

    /** Opens the stored automation and returns what each dropdown shows, top to bottom. */
    async function shownAfter(pickersArrive: 'before' | 'after', record: object, steps: object[]): Promise<string[]> {
      let deliver: () => void = () => undefined;
      const picker = new Promise<void>((resolve) => (deliver = resolve));
      mockTagsSvc.getAll.mockImplementation(() => picker.then(() => twoOf('Tag')));
      mockListsSvc.getAll.mockImplementation(() => picker.then(() => twoOf('List')));
      let deliverRecord: () => void = () => undefined;
      const stored = new Promise<void>((resolve) => (deliverRecord = resolve));
      mockWorkflowsSvc.getById.mockImplementation(() =>
        stored.then(() => ({ name: 'Stored', status: 'active', conditions: null, ...record })),
      );
      mockWorkflowsSvc.getSteps.mockImplementation(() => stored.then(() => steps));
      mockActivatedRoute.snapshot.paramMap.get.mockReturnValue('wf-1');
      await createComponent();

      const order = pickersArrive === 'before' ? [deliver, deliverRecord] : [deliverRecord, deliver];
      fixture.detectChanges();
      for (const arrive of order) {
        arrive();
        await new Promise((resolve) => setTimeout(resolve));
        fixture.detectChanges();
      }
      const page: HTMLElement = fixture.nativeElement;
      const flow = page.querySelector('[cdkDropList], .cdk-drop-list');
      return Array.from(flow?.querySelectorAll('select') ?? []).map(
        (select) => select.selectedOptions[0]?.textContent?.trim() ?? '',
      );
    }

    it.each(['before', 'after'] as const)('when the options arrive %s the automation', async (when) => {
      const shown = await shownAfter(when, { trigger_type: 'tag_added', trigger_event_id: '2' }, [
        step('add_tag', { tag_id: '2' }),
        step('add_to_list', { list_id: '2' }),
        step('send_email', {}),
        step('send_email', { send_condition: 'previous_opened' }),
        step('notify_team', { notify_user_id: '12' }),
      ]);
      expect(shown).toEqual([
        'Tag two',
        'Tag two',
        'List two',
        'Only if they opened the previous email',
        'sam@example.com',
      ]);
    });

    it('says so when the stored choice is not among the options', async () => {
      const shown = await shownAfter('after', { trigger_type: 'tag_added', trigger_event_id: '9' }, [
        step('add_tag', { tag_id: '9' }),
        step('add_to_list', { list_id: '9' }),
        step('notify_team', { notify_user_id: '9' }),
      ]);
      expect(shown).toEqual(Array(4).fill('Saved choice not found. Choose again.'));
    });

    it('shows the first option when nothing is stored', async () => {
      const shown = await shownAfter('after', { trigger_type: 'tag_added', trigger_event_id: null }, [
        step('add_tag', {}),
        step('notify_team', {}),
      ]);
      expect(shown).toEqual(['Any', 'Choose a tag…', 'Automation owner']);
    });
  });

  it('does not offer manual enrollment, which has no screen to enroll anyone from', () => {
    expect(component['triggerCards'].length).toBeGreaterThan(0);
    expect(component['triggerCards'].map((card) => card.type)).not.toContain('manual');
  });
});
