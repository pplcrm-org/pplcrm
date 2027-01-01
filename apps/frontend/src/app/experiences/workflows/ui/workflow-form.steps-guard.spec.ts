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
import { typedInto } from '@frontend/testing/typed-into';

// Audit finding COM-3 (REVIEW8.md / REVIEW10.md). A save used to send whatever step list the page
// held, including the empty list it holds before the step read returns and after the read fails.
// The server took the empty list as "remove every step" and ended every contact part-way through
// the sequence. Steps are now written back only after they were read.
describe('WorkflowFormComponent save guard for unloaded steps', () => {
  let component: WorkflowFormComponent;
  let fixture: ComponentFixture<WorkflowFormComponent>;
  let wfSvc: any;
  let alertSvc: any;
  let dialogSvc: any;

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
      getEnrollmentCounts: vi.fn().mockResolvedValue({ total: 0, active: 0 }),
      getRuns: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({ id: 'wf-1' }),
      updateWithSteps: vi.fn().mockResolvedValue({ success: true }),
      triggerRefresh: vi.fn(),
    };
    alertSvc = { showSuccess: vi.fn(), showError: vi.fn() };
    dialogSvc = { confirm: vi.fn().mockResolvedValue(true), choose: vi.fn().mockResolvedValue('save') };
  });

  /**
   * @param render draw the template. The first change detection runs `ngOnInit` itself, so the
   * rendered case must not also call it by hand: that would read the steps twice.
   */
  async function openExisting(render = false): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [WorkflowFormComponent],
      providers: [
        { provide: AlertService, useValue: alertSvc },
        {
          provide: ActivityService,
          useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) },
        },
        { provide: ConfirmDialogService, useValue: dialogSvc },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        {
          provide: CustomFieldsService,
          useValue: { fields: signal([]), load: () => Promise.resolve([]) },
        },
        { provide: Router, useValue: { navigate: vi.fn().mockResolvedValue(true) } },
        {
          provide: ActivatedRoute,
          useValue: { ...NO_ADDRESS_PARAMS, snapshot: { paramMap: { get: vi.fn().mockReturnValue('wf-1') } } },
        },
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
          ],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(WorkflowFormComponent);
    component = fixture.componentInstance;
    if (render) fixture.detectChanges();
    else component.ngOnInit();
  }

  // Lets the fire-and-forget loaders settle.
  async function settle(): Promise<void> {
    await vi.waitFor(() => expect(wfSvc.getById).toHaveBeenCalled());
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  /** Leaves the page with one changed field and picks "Save changes" in the leave prompt. */
  async function leaveAndSave(): Promise<boolean> {
    component['form'].name().markAsDirty();
    return component.canDeactivate();
  }

  it('after the steps load, an edit and a save sends the edited steps', async () => {
    await openExisting();
    await settle();
    expect(component['stepsState']()).toEqual({ status: 'loaded', storedStepCount: 1 });
    expect(component['steps']()).toHaveLength(1);

    component['setStepDelay'](0, typedInto('5'));
    component['addStepAt'](1, 'add_tag');
    await component['save']();

    expect(wfSvc.updateWithSteps).toHaveBeenCalledTimes(1);
    const [id, , steps, options] = wfSvc.updateWithSteps.mock.calls[0];
    expect(wfSvc.update).not.toHaveBeenCalled();
    expect(id).toBe('wf-1');
    expect(steps).toEqual([
      expect.objectContaining({ kind: 'wait', delay_days: 5, delay_unit: 'days' }),
      expect.objectContaining({ kind: 'add_tag' }),
    ]);
    expect(options).toEqual({ confirmRemoveAll: false });
    expect(component['stepsState']()).toEqual({ status: 'loaded', storedStepCount: 2 });
  });

  it('does not send the steps when the step load failed, and says the load failed', async () => {
    wfSvc.getSteps.mockRejectedValue(new Error('network down'));
    await openExisting();
    await settle();
    expect(component['stepsState']()).toEqual({ status: 'error' });
    expect(component['steps']()).toHaveLength(0);
    // The page says it in place of the steps, so there is no message on top of it.
    expect(alertSvc.showError).not.toHaveBeenCalled();

    await expect(component['save']()).resolves.toBe(true);

    // The other fields are still saved; that the save ran is the positive signal.
    expect(wfSvc.update).toHaveBeenCalledTimes(1);
    expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
    expect(alertSvc.showSuccess).toHaveBeenCalledWith(
      'Automation settings saved. The steps were left unchanged because they could not be loaded.',
    );
  });

  it('does not send the steps from the leave prompt when the step load failed', async () => {
    wfSvc.getSteps.mockRejectedValue(new Error('network down'));
    await openExisting();
    await settle();

    await expect(leaveAndSave()).resolves.toBe(true);

    expect(dialogSvc.choose).toHaveBeenCalledTimes(1);
    expect(wfSvc.update).toHaveBeenCalledTimes(1);
    expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
  });

  it('loads the steps on retry after a failed load, and the next save sends them', async () => {
    wfSvc.getSteps.mockRejectedValueOnce(new Error('network down'));
    await openExisting();
    await settle();
    expect(component['stepsState']()).toEqual({ status: 'error' });

    component['retryLoadSteps']();
    expect(component['stepsState']()).toEqual({ status: 'loading' });
    await vi.waitFor(() => expect(component['stepsState']()).toEqual({ status: 'loaded', storedStepCount: 1 }));
    expect(component['steps']()).toHaveLength(1);

    await component['save']();

    expect(wfSvc.updateWithSteps).toHaveBeenCalledTimes(1);
    expect(wfSvc.updateWithSteps.mock.calls[0][2]).toEqual([expect.objectContaining({ kind: 'wait', delay_days: 2 })]);
  });

  it('does not send the steps while the steps are still loading', async () => {
    wfSvc.getSteps.mockReturnValue(new Promise(() => undefined));
    await openExisting();
    await settle();
    expect(component['stepsState']()).toEqual({ status: 'loading' });

    await expect(component['save']()).resolves.toBe(true);

    expect(wfSvc.update).toHaveBeenCalledTimes(1);
    expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
  });

  it('does not send the steps from the leave prompt while the steps are still loading', async () => {
    wfSvc.getSteps.mockReturnValue(new Promise(() => undefined));
    await openExisting();
    await settle();

    await expect(leaveAndSave()).resolves.toBe(true);

    expect(wfSvc.update).toHaveBeenCalledTimes(1);
    expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
  });

  it('does not send steps that finish loading while the save is already running', async () => {
    let deliverSteps: (rows: unknown[]) => void = () => undefined;
    wfSvc.getSteps.mockReturnValue(
      new Promise<unknown[]>((resolve) => {
        deliverSteps = resolve;
      }),
    );
    // The step read returns while the automation itself is being written.
    wfSvc.update.mockImplementation(async () => {
      deliverSteps([storedStep]);
      await vi.waitFor(() => expect(component['stepsState']().status).toBe('loaded'));
      return { id: 'wf-1' };
    });
    await openExisting();
    await settle();

    await expect(component['save']()).resolves.toBe(true);

    expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
    expect(component['steps']()).toHaveLength(1);
  });

  it('does not seed a starter step into an unread step list when the trigger is changed', async () => {
    wfSvc.getSteps.mockRejectedValue(new Error('network down'));
    await openExisting();
    await settle();

    component['selectTrigger']('tag_added');

    expect(component['steps']()).toHaveLength(0);
  });

  it('confirms removing every step only when stored steps were loaded and the user removed them all', async () => {
    await openExisting();
    await settle();

    component['removeStep'](0);
    await component['save']();

    expect(wfSvc.updateWithSteps).toHaveBeenCalledWith('wf-1', expect.anything(), [], { confirmRemoveAll: true });
  });

  it('does not confirm removing every step for an automation that had none', async () => {
    wfSvc.getSteps.mockResolvedValue([]);
    await openExisting();
    await settle();
    expect(component['stepsState']()).toEqual({ status: 'loaded', storedStepCount: 0 });

    await component['save']();

    expect(wfSvc.updateWithSteps).toHaveBeenCalledWith('wf-1', expect.anything(), [], { confirmRemoveAll: false });
  });

  it('shows the failure with a Try again button in place of the step editor, and the editor after a retry', async () => {
    wfSvc.getSteps.mockRejectedValueOnce(new Error('network down'));
    await openExisting(true);
    await settle();
    expect(wfSvc.getSteps).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;

    expect(page.textContent).toContain('We couldn’t load the steps of this automation');
    // The step editor is withheld: no "Add a step" control and no "No steps yet" empty state.
    expect(page.querySelector('[title="Add a step"]')).toBeNull();
    expect(page.textContent).not.toContain('No steps yet');

    const retry = Array.from(page.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Try again');
    expect(retry).toBeDefined();
    retry?.click();
    await vi.waitFor(() => expect(component['stepsState']().status).toBe('loaded'));
    expect(wfSvc.getSteps).toHaveBeenCalledTimes(2);
    fixture.detectChanges();

    expect(page.textContent).not.toContain('We couldn’t load the steps of this automation');
    expect(page.querySelectorAll('[title="Add a step"]').length).toBe(2);
  });

  it('treats a step read that returns no list as a failed load', async () => {
    wfSvc.getSteps.mockResolvedValue(undefined);
    await openExisting();
    await settle();

    expect(component['stepsState']()).toEqual({ status: 'error' });
    await component['save']();
    expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
  });

  // The leave prompt used to watch the name and description only (COM-7).
  describe('leaving with changes made outside the form fields', () => {
    it('does not ask when nothing changed since the automation loaded', async () => {
      await openExisting();
      await settle();

      await expect(component.canDeactivate()).resolves.toBe(true);
      expect(dialogSvc.choose).not.toHaveBeenCalled();
    });

    it('asks, and names the parts, when a step, the status or an exit condition changed', async () => {
      await openExisting();
      await settle();
      dialogSvc.choose.mockResolvedValue(null);

      component['setStepDelay'](0, typedInto('9'));
      component['setStatus']('paused');

      await expect(component.canDeactivate()).resolves.toBe(false);
      expect(dialogSvc.choose.mock.calls[0][0].message).toContain('status and steps');
    });

    it('does not ask again after the changes were saved', async () => {
      await openExisting();
      await settle();
      component['setStepDelay'](0, typedInto('9'));
      component['form'].name().markAsDirty();
      await component['save']();

      await expect(component.canDeactivate()).resolves.toBe(true);
      expect(dialogSvc.choose).not.toHaveBeenCalled();
    });

    it('does not count the steps while they are unread', async () => {
      wfSvc.getSteps.mockRejectedValue(new Error('network down'));
      await openExisting();
      await settle();

      await expect(component.canDeactivate()).resolves.toBe(true);
    });
  });

  // Sweep finding frontend-a-8: a save then sent the blank form's defaults, which turned a live
  // automation into a manual draft without conditions.
  describe('when the automation itself was not read', () => {
    async function nameAndSave(): Promise<boolean> {
      component['payload'].update((p) => ({ ...p, name: 'Typed name' }));
      return component['save']();
    }

    it.each([
      ['the read failed', () => Promise.reject(new Error('network down'))],
      ['the read has not returned', () => new Promise(() => undefined)],
      ['the read returned no automation', () => Promise.resolve(null)],
    ])('refuses to save when %s', async (_name, read) => {
      wfSvc.getById.mockImplementation(read);
      await openExisting();
      await settle();

      await expect(nameAndSave()).resolves.toBe(false);

      expect(wfSvc.update).not.toHaveBeenCalled();
      expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
      expect(alertSvc.showError).toHaveBeenCalled();
    });

    it('offers Try again in place of the form, and saves the stored settings after it worked', async () => {
      wfSvc.getById.mockRejectedValueOnce(new Error('network down'));
      await openExisting(true);
      await settle();
      fixture.detectChanges();
      const page: HTMLElement = fixture.nativeElement;
      expect(page.textContent).toContain('We couldn’t load this automation');
      expect(page.querySelector('pc-form-actions')).toBeNull();
      expect(page.querySelector('pc-tabs')).toBeNull();

      const retry = Array.from(page.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Try again');
      retry?.click();
      await vi.waitFor(() => expect(component['payload']().name).toBe('Volunteer follow-up'));
      fixture.detectChanges();
      expect(page.querySelector('pc-form-actions')).not.toBeNull();

      await expect(component['save']()).resolves.toBe(true);
      expect(wfSvc.updateWithSteps.mock.calls[0][1]).toMatchObject({ trigger_type: 'manual' });
      // The status was not changed here, so it is not sent and the server keeps its own.
      expect(wfSvc.updateWithSteps.mock.calls[0][1]).not.toHaveProperty('status');
      expect(component['payload']().status).toBe('active');
    });
  });
});
