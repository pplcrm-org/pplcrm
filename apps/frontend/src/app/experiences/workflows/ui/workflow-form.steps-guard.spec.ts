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

describe('WorkflowFormComponent save guard for unloaded steps', () => {
  let component: WorkflowFormComponent;
  let fixture: ComponentFixture<WorkflowFormComponent>;
  let wfSvc: any;
  let alertSvc: any;

  const emptyList = { rows: [], count: 0 };
  const storedStep = { kind: 'wait', config: null, delay_days: 2, delay_unit: 'days', subject: null };

  beforeEach(() => {
    wfSvc = {
      getById: vi.fn().mockResolvedValue({
        name: 'Volunteer follow-up',
        description: '',
        trigger_type: 'manual',
        trigger_event_id: null,
        status: 'active',
        conditions: null,
      }),
      getSteps: vi.fn().mockResolvedValue([storedStep]),
      getEnrollments: vi.fn().mockResolvedValue([]),
      getRuns: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({ id: 'wf-1' }),
      saveSteps: vi.fn().mockResolvedValue(true),
      triggerRefresh: vi.fn(),
    };
    alertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
  });

  async function openExisting(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [WorkflowFormComponent],
      providers: [
        { provide: AlertService, useValue: alertSvc },
        {
          provide: ActivityService,
          useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) },
        },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        { provide: Router, useValue: { navigate: vi.fn().mockResolvedValue(true) } },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: vi.fn().mockReturnValue('wf-1') } } } },
      ],
    })
      .overrideComponent(WorkflowFormComponent, {
        set: {
          providers: [
            { provide: WorkflowsService, useValue: wfSvc },
            { provide: ShiftsService, useValue: { getAll: vi.fn().mockResolvedValue(emptyList) } },
            { provide: TagsService, useValue: { getAll: vi.fn().mockResolvedValue(emptyList) } },
            { provide: FormsService, useValue: { getAll: vi.fn().mockResolvedValue(emptyList) } },
            { provide: ListsService, useValue: { getAll: vi.fn().mockResolvedValue(emptyList) } },
            { provide: TeamsService, useValue: { getAll: vi.fn().mockResolvedValue(emptyList) } },
          ],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(WorkflowFormComponent);
    component = fixture.componentInstance;
    component.ngOnInit();
  }

  // Lets the fire-and-forget loaders settle.
  async function settle(): Promise<void> {
    await vi.waitFor(() => expect(wfSvc.getById).toHaveBeenCalled());
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  it('control: after the steps load, saving sends the loaded steps', async () => {
    await openExisting();
    await settle();
    expect(component['steps']()).toHaveLength(1);

    await component['save']();

    expect(wfSvc.saveSteps).toHaveBeenCalledTimes(1);
    expect(wfSvc.saveSteps.mock.calls[0][0]).toBe('wf-1');
    expect(wfSvc.saveSteps.mock.calls[0][1]).toHaveLength(1);
  });

  // KNOWN DEFECT COM-3 (REVIEW8.md / REVIEW10.md) — saving after the step load failed sends an empty step list, which the server treats as "delete every step".
  // Asserts the correct behaviour; expected to fail until fixed. When this starts failing because the code now passes, change it.fails to it.
  it.fails('does not call saveSteps when the step load failed', async () => {
    wfSvc.getSteps.mockRejectedValue(new Error('network down'));
    await openExisting();
    await settle();
    expect(component['steps']()).toHaveLength(0);

    await component['save']();

    expect(wfSvc.saveSteps).not.toHaveBeenCalled();
  });

  // KNOWN DEFECT COM-3 (REVIEW8.md / REVIEW10.md) — saving before the step request returns sends an empty step list, which the server treats as "delete every step".
  // Asserts the correct behaviour; expected to fail until fixed. When this starts failing because the code now passes, change it.fails to it.
  it.fails('does not call saveSteps while the steps are still loading', async () => {
    wfSvc.getSteps.mockReturnValue(new Promise(() => undefined));
    await openExisting();
    await settle();

    await component['save']();

    expect(wfSvc.saveSteps).not.toHaveBeenCalled();
  });
});
