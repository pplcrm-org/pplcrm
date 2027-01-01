import type { CustomField } from '@common';
import { signal } from '@angular/core';
import { CustomFieldsService } from '../../../services/custom-fields.service';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { FormsService } from '@experiences/forms/services/forms-service';
import { ListsService } from '@experiences/lists/services/lists-service';
import { TagsService } from '@experiences/tags/services/tags-service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { stubDialogMethods } from '@uxcommon/components/modal-shell/modal-dialog.testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { NewsletterImageUploadService } from '../../newsletters/services/newsletter-image-upload.service';
import { VisualNewsletterEditorComponent } from '../../newsletters/ui/visual-newsletter-editor';
import { ShiftsService } from '../../shifts/services/shifts-service';
import { TRIGGER_CARDS } from '../models/automations.model';
import { WorkflowsService } from '../services/workflows-service';
import { WorkflowFormComponent } from './workflow-form';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';
import { typedInto } from '@frontend/testing/typed-into';

interface EnrollmentStub {
  id: string;
  status: string;
  current_step_number: number;
  person_first_name: string;
}

const LISTS = [
  { id: '1', name: 'Static people', object: 'people', is_dynamic: false },
  { id: '2', name: 'Smart people', object: 'people', is_dynamic: true },
  { id: '3', name: 'Static households', object: 'households', is_dynamic: false },
];

/** Editing an existing automation: what the page shows must be what the server stores and runs. */
describe('WorkflowFormComponent, editing an existing automation', () => {
  let component: WorkflowFormComponent;
  let fixture: ComponentFixture<WorkflowFormComponent>;
  /** Untyped on purpose: only the calls this page makes are stubbed. */
  let wfSvc: any;
  let alertSvc: Record<'showSuccess' | 'showError' | 'showInfo', ReturnType<typeof vi.fn>>;
  let dialogs: { confirm: ReturnType<typeof vi.fn> };
  let router: { url: string; currentNavigation: () => null; navigate: ReturnType<typeof vi.fn> };
  let routeId: string | null;
  let customFields: CustomField[];

  beforeEach(() => {
    stubDialogMethods();
    routeId = 'wf-1';
    customFields = [];
    router = { url: '/automations/wf-1', currentNavigation: () => null, navigate: vi.fn().mockResolvedValue(true) };
    alertSvc = { showSuccess: vi.fn(), showError: vi.fn(), showInfo: vi.fn() };
    dialogs = { confirm: vi.fn().mockResolvedValue(true) };
    wfSvc = {
      getById: vi.fn().mockResolvedValue(stored({})),
      getSteps: vi.fn().mockResolvedValue([email('Hello', null)]),
      getEnrollments: vi.fn().mockResolvedValue([]),
      getEnrollmentCounts: vi.fn().mockResolvedValue({ total: 0, active: 0 }),
      getRuns: vi.fn().mockResolvedValue([]),
      addWithSteps: vi.fn().mockResolvedValue({ id: 'wf-9' }),
      updateWithSteps: vi.fn().mockResolvedValue({ success: true }),
      cancelEnrollment: vi.fn().mockResolvedValue({ success: true }),
      triggerRefresh: vi.fn(),
      sendTestEmail: vi.fn().mockResolvedValue({ to: 'me@example.com', hasFromAddress: true }),
    };
  });

  function stored(changes: Record<string, unknown>): Record<string, unknown> {
    return {
      name: 'Follow-up',
      description: '',
      trigger_type: 'manual',
      trigger_event_id: null,
      status: 'draft',
      conditions: null,
      ...changes,
    };
  }

  function email(subject: string, config: object | null): Record<string, unknown> {
    return {
      kind: 'send_email',
      config,
      delay_days: 0,
      delay_unit: 'days',
      subject,
      html_content: '<p>Written by the author</p>',
    };
  }

  async function open(): Promise<void> {
    const none = { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) };
    await TestBed.configureTestingModule({
      imports: [WorkflowFormComponent],
      providers: [
        { provide: AlertService, useValue: alertSvc },
        {
          provide: ActivityService,
          useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [], totalCount: 0 }) },
        },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        {
          provide: CustomFieldsService,
          useValue: { fields: signal(customFields), load: () => Promise.resolve([]) },
        },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: { ...NO_ADDRESS_PARAMS, snapshot: { paramMap: { get: () => routeId } } } },
      ],
    })
      .overrideComponent(WorkflowFormComponent, {
        set: {
          providers: [
            { provide: WorkflowsService, useValue: wfSvc },
            { provide: ShiftsService, useValue: none },
            { provide: TagsService, useValue: none },
            { provide: FormsService, useValue: none },
            { provide: ListsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: LISTS, count: 3 }) } },
          ],
        },
      })
      .compileComponents();
    fixture = TestBed.createComponent(WorkflowFormComponent);
    component = fixture.componentInstance;
    await settle();
  }

  /** Lets the page's own loads arrive and draws the result. */
  async function settle(): Promise<void> {
    fixture.detectChanges();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    fixture.detectChanges();
  }

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const buttonNamed = (text: string): HTMLButtonElement | undefined =>
    Array.from(page().querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(text));

  async function openEnrolledTab(): Promise<void> {
    buttonNamed('Enrolled contacts')?.click();
    await settle();
  }

  async function savedSteps(): Promise<{ subject: string; config: { send_condition?: string } | null }[]> {
    await component['save']();
    return wfSvc.updateWithSteps.mock.calls[0][2];
  }

  describe('changing the trigger', () => {
    beforeEach(() => {
      wfSvc.getById.mockResolvedValue(stored({ trigger_type: 'list_joined', trigger_event_id: '1' }));
    });

    const trigger = (): unknown[] => [component['payload']().trigger_type, component['payload']().trigger_event_id];

    it('can be left without changing anything', async () => {
      await open();
      buttonNamed('Change')?.click();
      await settle();
      expect(component['triggerSelected']()).toBe(false);

      buttonNamed('Keep current trigger')?.click();
      await settle();

      expect(component['triggerSelected']()).toBe(true);
      expect(trigger()).toEqual(['list_joined', '1']);
      expect(component['steps']().map((step) => step.subject)).toEqual(['Hello']);
    });

    it('keeps the chosen list when the same trigger is picked again', async () => {
      await open();
      component['changeTrigger']();
      component['selectTrigger']('list_joined');
      expect(trigger()).toEqual(['list_joined', '1']);
      expect(component['triggerSelected']()).toBe(true);
    });

    it('control: clears the chosen list when another trigger is picked', async () => {
      await open();
      component['changeTrigger']();
      component['selectTrigger']('web_form_submitted');
      expect(trigger()).toEqual(['web_form_submitted', '']);
    });

    it('offers no current trigger to keep while a new automation has none', async () => {
      routeId = null;
      await open();
      expect(buttonNamed('Keep current trigger')).toBeUndefined();
    });
  });

  describe('removing a step', () => {
    const subjects = (): unknown[] => component['steps']().map((s) => s.subject);
    const undo = (): void => alertSvc.showSuccess.mock.calls[0][1].run();

    beforeEach(() => {
      wfSvc.getSteps.mockResolvedValue([
        email('One', null),
        email('Two', { body_html: '<p>Second</p>' }),
        email('Three', null),
      ]);
    });

    it('offers Undo, which puts the step back at its place with its content', async () => {
      await open();
      const before = component['steps']();
      component['removeStep'](1);
      expect(subjects()).toEqual(['One', 'Three']);
      expect(alertSvc.showSuccess).toHaveBeenCalledWith('Step removed', expect.objectContaining({ label: 'Undo' }));

      undo();
      expect(component['steps']()).toEqual(before);
    });

    it('puts the first step back in front', async () => {
      await open();
      component['removeStep'](0);
      undo();
      expect(subjects()).toEqual(['One', 'Two', 'Three']);
    });

    it('puts the step back after the one it followed when the order has changed since', async () => {
      await open();
      component['removeStep'](1);
      component['reorderStep']({ previousIndex: 0, currentIndex: 1 });
      undo();
      expect(subjects()).toEqual(['Three', 'One', 'Two']);
    });

    it('puts the step back only once', async () => {
      await open();
      component['removeStep'](1);
      undo();
      undo();
      expect(subjects()).toEqual(['One', 'Two', 'Three']);
    });

    it('keeps the open email editor on its own step', async () => {
      await open();
      component['removeStep'](0);
      component['editingEmailStepIndex'].set(1);
      undo();
      expect(component['editingEmailStepIndex']()).toBe(2);
      component['editingEmailStepIndex'].set(null);
    });

    it('says so when the automation was closed before Undo', async () => {
      await open();
      component['removeStep'](1);
      fixture.destroy();
      undo();
      expect(alertSvc.showInfo).toHaveBeenCalledTimes(1);
    });
  });

  describe('when a part could not be read', () => {
    it('says so for the enrolled contacts, and shows them after Try again', async () => {
      wfSvc.getEnrollments.mockRejectedValueOnce(new Error('network down'));
      wfSvc.getEnrollmentCounts.mockRejectedValueOnce(new Error('network down'));
      await open();
      expect(component['tabs']().find((t) => t.id === 'enrolled')?.badge).toBeUndefined();

      wfSvc.getEnrollments.mockRejectedValueOnce(new Error('network down'));
      wfSvc.getEnrollmentCounts.mockRejectedValueOnce(new Error('network down'));
      await openEnrolledTab();
      expect(page().textContent).toContain('We couldn’t load the enrolled contacts');
      expect(page().textContent).not.toContain('No one enrolled');

      wfSvc.getEnrollments.mockResolvedValue([
        { id: '1', status: 'active', current_step_number: 1, person_first_name: 'Sam' },
      ]);
      wfSvc.getEnrollmentCounts.mockResolvedValue({ total: 1, active: 1 });
      buttonNamed('Try again')?.click();
      await settle();
      expect(page().textContent).not.toContain('We couldn’t load the enrolled contacts');
      expect(page().textContent).toContain('Sam');
    });

    it('says so for the recent runs instead of saying there were none', async () => {
      wfSvc.getRuns.mockRejectedValue(new Error('network down'));
      await open();
      expect(page().textContent).toContain('We couldn’t load the recent runs');
      expect(page().textContent).not.toContain('No runs yet');
    });

    it('says an automation that is gone could not be opened, without offering to try again', async () => {
      wfSvc.getById.mockResolvedValue(null);
      await open();
      expect(page().textContent).toContain('We couldn’t open this automation');
      expect(buttonNamed('Try again')).toBeUndefined();
      expect(buttonNamed('Save')).toBeUndefined();
    });
  });

  // F6:OUT-8. The page hides the condition of an email with no email before it, but still saved it,
  // so "Only if they opened the previous email" skipped everyone.
  describe('the condition of a follow-up email with no email before it', () => {
    beforeEach(() => {
      wfSvc.getSteps.mockResolvedValue([
        email('First', null),
        email('Follow-up', { send_condition: 'previous_opened' }),
      ]);
    });

    it('control: is shown and saved while there is an earlier email', async () => {
      await open();
      expect(page().textContent).toContain('Checked when this step runs');
      expect((await savedSteps())[1]?.config).toEqual({ send_condition: 'previous_opened' });
    });

    it('is not saved after the earlier email is removed', async () => {
      await open();
      component['removeStep'](0);
      await settle();
      expect(page().textContent).not.toContain('Checked when this step runs');

      expect((await savedSteps()).map((s) => s.config?.send_condition ?? null)).toEqual([null]);
    });

    it('is not saved after the email is dragged to the front', async () => {
      await open();
      // The rest of the drag event is not read.
      component['reorderStep']({ previousIndex: 1, currentIndex: 0 } as any);

      const steps = await savedSteps();
      expect(steps.map((s) => s.subject)).toEqual(['Follow-up', 'First']);
      expect(steps[0]?.config?.send_condition ?? null).toBeNull();
    });

    it('is removed by the next save when it was stored by an older version', async () => {
      wfSvc.getSteps.mockResolvedValue([email('Follow-up', { send_condition: 'previous_opened' })]);
      await open();
      expect((await savedSteps())[0]?.config?.send_condition ?? null).toBeNull();
    });
  });

  // P1:FE-3 and F6:OUT-13.
  describe('the enrolled contacts', () => {
    /** Answers as the server does: one page of rows, and the totals separately. */
    function enrol(count: number, active = count): EnrollmentStub[] {
      const all = Array.from({ length: count }, (_, i) => ({
        id: String(i + 1),
        status: i < active ? 'active' : 'completed',
        current_step_number: 1,
        person_first_name: `Contact ${i + 1}`,
      }));
      wfSvc.getEnrollments.mockImplementation(
        (_id: string, { startRow = 0, endRow = 50 }: { startRow?: number; endRow?: number } = {}) =>
          Promise.resolve(all.slice(startRow, endRow)),
      );
      wfSvc.getEnrollmentCounts.mockImplementation(() =>
        Promise.resolve({ total: all.length, active: all.filter((e) => e.status === 'active').length }),
      );
      return all;
    }

    const names = (): string[] =>
      Array.from(page().querySelectorAll('pc-tab-panel table tbody tr')).map(
        (row) => row.querySelector('td')?.textContent?.trim() ?? '',
      );

    it('are counted from the server totals, not from the rows on the page', async () => {
      enrol(5000, 4000);
      await open();

      expect(component['tabs']().find((t) => t.id === 'enrolled')?.badge).toBe('5,000');
      expect(component['activeEnrollmentCount']()).toBe(4000);
      const overview = Array.from(page().querySelectorAll('section')).find((s) =>
        s.textContent?.includes('Sequence overview'),
      );
      expect(overview?.textContent).toContain('5,000');
    });

    it('control: show one page without page buttons when they fit on it', async () => {
      enrol(40);
      await open();
      await openEnrolledTab();

      expect(names()).toHaveLength(40);
      expect(buttonNamed('Next')).toBeUndefined();
    });

    it('can all be reached, one page at a time', async () => {
      enrol(120);
      await open();
      await openEnrolledTab();
      expect(names()).toHaveLength(50);
      expect(page().textContent).toContain('1–50 of 120');
      expect(buttonNamed('Previous')?.disabled).toBe(true);

      buttonNamed('Next')?.click();
      await settle();
      expect(names()[0]).toBe('Contact 51');

      buttonNamed('Next')?.click();
      await settle();
      expect(names()).toHaveLength(20);
      expect(page().textContent).toContain('101–120 of 120');
      expect(buttonNamed('Next')?.disabled).toBe(true);

      buttonNamed('Previous')?.click();
      await settle();
      expect(names()[0]).toBe('Contact 51');
    });

    it('go back to the last page that exists when the open page has become empty', async () => {
      const all = enrol(51);
      await open();
      await openEnrolledTab();
      buttonNamed('Next')?.click();
      await settle();
      expect(names()).toEqual(['Contact 51']);

      all.pop();
      await component['cancelEnrollment']('51');
      await settle();
      expect(names()).toHaveLength(50);
    });

    it('show the page asked for last when an earlier answer arrives late', async () => {
      const all = enrol(120);
      await open();
      await openEnrolledTab();

      let answerFirst: (rows: EnrollmentStub[]) => void = () => undefined;
      wfSvc.getEnrollments.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
      buttonNamed('Next')?.click();
      void component['showEnrollmentPage'](2);
      await settle();
      answerFirst(all.slice(50, 100));
      await settle();

      expect(names()[0]).toBe('Contact 101');
    });

    it('are read again when the tab is opened', async () => {
      const all = enrol(1);
      await open();
      all.push({ id: '2', status: 'active', current_step_number: 1, person_first_name: 'Contact 2' });

      await openEnrolledTab();

      expect(component['activeTab']()).toBe('enrolled');
      expect(names()).toEqual(['Contact 1', 'Contact 2']);
    });
  });

  // C4:MAIL-7. Joining a smart list or a household list never starts an automation.
  it('offers only static lists of people for the List joined trigger', async () => {
    await open();
    component['selectTrigger']('list_joined');
    expect(component['triggerTargetOptions']().map((o) => o.name)).toEqual(['Static people']);
  });

  // C4:MAIL-8. A sign-up starts the separate volunteer sign-up trigger, and a cancellation was not named.
  it('describes the shift trigger by the statuses that start it', async () => {
    await open();
    component['selectTrigger']('volunteer_shift_status');
    expect(component['triggerTargetOptions']().map((o) => o.name)).toEqual(['Attended', 'No-show', 'Cancelled']);

    const description = TRIGGER_CARDS.find((c) => c.type === 'volunteer_shift_status')?.description ?? '';
    expect(description).not.toContain('signed up');
    for (const status of ['attended', 'no-show', 'cancelled']) expect(description).toContain(status);
  });

  // C4:MAIL-6. The page kept 3 or 0 although the daily check used 7 and 90 days.
  describe('the number of days of "Supporter goes quiet"', () => {
    const daysInput = (): HTMLInputElement => {
      const input = page().querySelector<HTMLInputElement>('[data-testid="lapsed-days"]');
      if (!input) throw new Error('The number of days is not on the page.');
      return input;
    };

    async function openLapsed(days: string | null): Promise<void> {
      wfSvc.getById.mockResolvedValue(stored({ trigger_type: 'supporter_lapsed', trigger_event_id: days }));
      await open();
    }

    it.each([
      ['3', '7'],
      ['0', '7'],
      ['-5', '7'],
      ['5000', '730'],
      ['30.7', '30'],
      ['', '90'],
      ['45', '45'],
    ])('typing "%s" shows and saves %s', async (typed, used) => {
      await openLapsed('7');
      const input = daysInput();
      input.value = typed;
      input.dispatchEvent(new Event('change'));
      await settle();

      expect(daysInput().value).toBe(used);
      expect(component['payload']().trigger_event_id).toBe(used);
    });

    it.each([
      ['3', '7'],
      ['0', '90'],
      [null, '90'],
      ['60', '60'],
    ])('a stored %s is shown as %s, the number that runs', async (value, shown) => {
      await openLapsed(value);
      expect(daysInput().value).toBe(shown);
      await component['save']();
      expect(wfSvc.updateWithSteps.mock.calls[0][1].trigger_event_id).toBe(shown);
    });
  });

  /** Whether the browser would warn before the tab is closed. */
  function tabCloseIsHeld(): boolean {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  // F6:OUT-5. The email designer is the same editor, so closing it during an upload lost the image.
  it('keeps the email designer open until the image in it has finished uploading', async () => {
    const block = { id: 'img-1', type: 'image', content: '', imageUrl: 'https://example.com/old.png' };
    const html = `<html><body><!-- PPLCRM_VISUAL_BLOCKS_DATA: ${encodeURIComponent(JSON.stringify([block]))} --></body></html>`;
    wfSvc.getSteps.mockResolvedValue([{ ...email('Hello', null), html_content: html }]);
    let finish: (value: { ok: true; url: string }) => void = () => undefined;
    await open();
    vi.spyOn(TestBed.inject(NewsletterImageUploadService), 'upload').mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );
    component['openEmailDesigner'](0);
    await settle();
    const editor: VisualNewsletterEditorComponent = fixture.debugElement.query(
      By.directive(VisualNewsletterEditorComponent),
    ).componentInstance;
    const input = document.createElement('input');
    input.type = 'file';
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'photo.png')] });
    const image = editor['blocks']()[0];
    if (!image) throw new Error('The editor has no image block.');
    const upload = editor['onImageFileSelected'](image, { target: input } as unknown as Event);

    buttonNamed('Done')?.click();
    expect(component['editingEmailStepIndex']()).toBe(0);
    expect(alertSvc.showInfo).toHaveBeenCalledWith(expect.stringContaining('still uploading'));
    dialogs.confirm.mockResolvedValueOnce(false);
    expect(await component.canDeactivate()).toBe(false);
    // Nothing in the form has changed yet, so only the upload can make the browser warn.
    expect(tabCloseIsHeld()).toBe(true);

    finish({ ok: true, url: 'https://example.com/new.png' });
    await upload;
    buttonNamed('Done')?.click();
    expect(component['editingEmailStepIndex']()).toBeNull();
    expect(component['steps']()[0]?.html_content).toContain('https://example.com/new.png');
  });

  describe('the email designer', () => {
    const designer = (): HTMLDialogElement | null => page().querySelector('dialog');

    async function openDesigner(): Promise<void> {
      wfSvc.getSteps.mockResolvedValue([{ ...email('Hello', null), html_content: '<p>Hello there</p>' }]);
      await open();
      const opener = buttonNamed('Design email');
      opener?.focus();
      opener?.click();
      await settle();
    }

    /** What the browser does when Escape is pressed: the key, and the dialog's own event unless the page stops it. */
    async function pressEscape(): Promise<void> {
      const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      designer()?.dispatchEvent(key);
      if (!key.defaultPrevented) designer()?.dispatchEvent(new Event('cancel', { cancelable: true }));
      // The dialog closes one turn after the answer to its question.
      for (let i = 0; i < 2; i++) await new Promise((resolve) => setTimeout(resolve));
      await settle();
    }

    it('is a dialog with a name', async () => {
      await openDesigner();
      const title = document.getElementById(designer()?.getAttribute('aria-labelledby') ?? '');
      expect(designer()?.open).toBe(true);
      expect(title?.textContent).toContain('Email designer');
    });

    it('closes with Escape when nothing was changed', async () => {
      await openDesigner();
      await pressEscape();
      expect(dialogs.confirm).not.toHaveBeenCalled();
      expect(designer()).toBeNull();
    });

    it('asks before Escape drops a change, and keeps it when the author goes on editing', async () => {
      await openDesigner();
      component['onEmailHtmlChange']('<p>Better text</p>');
      dialogs.confirm.mockResolvedValueOnce(false);
      await pressEscape();
      expect(dialogs.confirm).toHaveBeenCalledTimes(1);
      expect(designer()).not.toBeNull();
      expect(component['steps']()[0]?.html_content).toBe('<p>Better text</p>');
    });

    it('puts the email back as it was when the author discards the change', async () => {
      await openDesigner();
      component['onEmailHtmlChange']('<p>Better text</p>');
      await pressEscape();
      expect(designer()).toBeNull();
      expect(component['steps']()[0]?.html_content).toBe('<p>Hello there</p>');
    });

    it('keeps the change when the author presses Done', async () => {
      await openDesigner();
      component['onEmailHtmlChange']('<p>Better text</p>');
      buttonNamed('Done')?.click();
      await settle();
      expect(dialogs.confirm).not.toHaveBeenCalled();
      expect(designer()).toBeNull();
      expect(component['steps']()[0]?.html_content).toBe('<p>Better text</p>');
    });
  });

  describe('choosing what starts a new automation', () => {
    beforeEach(async () => {
      routeId = null;
      await open();
    });

    it('lists every trigger that can run once', () => {
      const offered = component['triggerGroups'].flatMap((group) => group.triggers.map((card) => card.type));
      const runnable = TRIGGER_CARDS.filter((card) => card.type !== 'manual').map((card) => card.type);
      expect([...offered].sort()).toEqual([...runnable].sort());
    });

    it('opens the sequence for the trigger that was pressed, with what the author must know about it', async () => {
      buttonNamed('New unsubscriber')?.click();
      await settle();
      expect(component['payload']().trigger_type).toBe('new_unsubscriber');
      expect(page().textContent).toContain('only once');
      expect(buttonNamed('Save draft')).toBeDefined();
    });
  });

  // F6:OUT-10, the same fault on this page: the answer to a save moved a user who had already left.
  it('does not open the new automation when the page was left while it was being created', async () => {
    routeId = null;
    await open();
    component['selectTrigger']('manual');
    let created: (row: { id: string }) => void = () => undefined;
    wfSvc.addWithSteps.mockReturnValue(new Promise((resolve) => (created = resolve)));
    const save = component['save']();
    await settle();
    fixture.destroy();
    created({ id: 'wf-9' });
    await save;

    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('does not open the list of automations when the page was left while one was being deleted', async () => {
    await open();
    let deleted: (value: boolean) => void = () => undefined;
    wfSvc.delete = vi.fn().mockReturnValue(new Promise((resolve) => (deleted = resolve)));
    const deletion = component['deleteWorkflow']();
    await vi.waitFor(() => expect(wfSvc.delete).toHaveBeenCalledWith('wf-1'));
    fixture.destroy();
    deleted(true);
    await deletion;

    expect(router.navigate).not.toHaveBeenCalled();
  });

  describe('deleting it, or stopping it for one person', () => {
    beforeEach(() => {
      wfSvc.delete = vi.fn().mockResolvedValue(true);
    });

    it('changes nothing when the user says no', async () => {
      dialogs.confirm.mockResolvedValue(false);
      await open();
      await component['deleteWorkflow']();
      await component['cancelEnrollment']('51');
      expect(dialogs.confirm).toHaveBeenCalledTimes(2);
      expect(wfSvc.delete).not.toHaveBeenCalled();
      expect(wfSvc.cancelEnrollment).not.toHaveBeenCalled();
    });

    it('does not say that it was done when the server refuses', async () => {
      wfSvc.delete.mockRejectedValue(new Error('Please wait a moment.'));
      wfSvc.cancelEnrollment.mockRejectedValue(new Error('offline'));
      await open();
      await component['deleteWorkflow']();
      await component['cancelEnrollment']('51');
      expect(alertSvc.showError.mock.calls).toEqual([
        ['Please wait a moment.'],
        ['We couldn’t stop the automation for this person.'],
      ]);
      expect(alertSvc.showSuccess).not.toHaveBeenCalled();
      expect(router.navigate).not.toHaveBeenCalled();
    });
  });

  describe('who gets the emails, and when it stops', () => {
    const conditions = {
      kind: 'group',
      id: 'g',
      conjunction: 'AND',
      rules: [{ kind: 'rule', id: 'r', field: 'city', op: 'contains', value: 'Ottawa' }],
    };
    const settings = () => wfSvc.updateWithSteps.mock.calls.at(-1)?.[1];

    it('stays as stored when something else is changed', async () => {
      const exit_conditions = ['donated', 'opened_any_email'];
      wfSvc.getById.mockResolvedValue(stored({ conditions, exit_conditions, message_class: 'relationship' }));
      await open();
      component['payload'].update((payload) => ({ ...payload, name: 'Follow-up 2' }));
      expect(await component['save']()).toBe(true);
      expect(settings()).toMatchObject({
        name: 'Follow-up 2',
        conditions,
        exit_conditions,
        message_class: 'relationship',
      });
    });

    it('starts so many days before the end of a campaign, for a list, once all three are chosen', async () => {
      wfSvc.getById.mockResolvedValue(stored({ trigger_type: 'date_arrives', trigger_event_id: null }));
      await open();
      component['setDateArrivesDays'](typedInto('400'));
      component['setDateArrivesCampaign']('3');
      await component['save']();
      expect(settings().trigger_event_id).toBeNull();
      component['setDateArrivesList']('1');
      await component['save']();
      expect(JSON.parse(settings().trigger_event_id)).toEqual({ days_before: 365, campaign_id: '3', list_id: '1' });
      component['setDateArrivesDays'](typedInto('5'));
      await component['save']();
      expect(JSON.parse(settings().trigger_event_id)).toEqual({ days_before: 5, campaign_id: '3', list_id: '1' });
    });
  });

  it('keeps a wait within a year, also when the unit is changed', async () => {
    wfSvc.getSteps.mockResolvedValue([{ kind: 'wait', config: null, delay_days: 1, delay_unit: 'hours' }]);
    await open();
    component['setStepDelay'](0, typedInto('9000'));
    expect(component['steps']()[0]?.delay_days).toBe(8760);
    component['setStepDelayUnit'](0, 'days');
    expect(component['steps']()[0]?.delay_days).toBe(365);
  });

  describe('sending a test of an email', () => {
    async function pressSendTest(): Promise<void> {
      buttonNamed('Send test email')?.click();
      await settle();
    }

    it('sends what is on the page, without saving the automation', async () => {
      await open();
      component['setStepEmailSubject'](0, 'Not saved yet');
      await settle();
      await pressSendTest();
      expect(wfSvc.sendTestEmail).toHaveBeenCalledWith(
        expect.objectContaining({ subject: 'Not saved yet', html_content: '<p>Written by the author</p>' }),
      );
      expect(alertSvc.showSuccess).toHaveBeenCalledWith('Sent a test to me@example.com');
      expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
    });

    it('says what is missing instead of sending an unfinished email', async () => {
      wfSvc.getSteps.mockResolvedValue([email('', null)]);
      await open();
      await pressSendTest();
      expect(alertSvc.showError).toHaveBeenCalledWith('This email is not finished. Enter a subject for the email.');
      expect(wfSvc.sendTestEmail).not.toHaveBeenCalled();
    });

    it('says when the real email could not be sent, because there is no From address', async () => {
      wfSvc.sendTestEmail.mockResolvedValue({ to: 'me@example.com', hasFromAddress: false });
      await open();
      await pressSendTest();
      expect(alertSvc.showSuccess).toHaveBeenCalledWith(expect.stringContaining('Workspace → Communications'));
    });

    it('can be tried again after a failure', async () => {
      wfSvc.sendTestEmail.mockRejectedValueOnce(new Error('no answer'));
      await open();
      await pressSendTest();
      expect(alertSvc.showError).toHaveBeenCalledTimes(1);
      await pressSendTest();
      expect(alertSvc.showSuccess).toHaveBeenCalledTimes(1);
    });
  });

  it('saves who gets a task, when it is due, and what a notification says', async () => {
    wfSvc.getSteps.mockResolvedValue([
      { kind: 'create_task', config: { task_title: 'Call' }, delay_days: 0, delay_unit: 'days' },
      { kind: 'notify_team', config: { notify_message: 'Old text' }, delay_days: 0, delay_unit: 'days' },
    ]);
    await open();
    component['teamMembers'].set([{ id: '8', name: 'Sam Staff' }]);
    await settle();
    expect(page().querySelector('textarea[aria-label="Message"]')).toHaveProperty('value', 'Old text');

    component['setStepTaskAssignee'](0, '8');
    component['setStepTaskDueDays'](0, typedInto('900'));
    component['setStepNotifyMessage'](1, 'Say hello');
    const [task, notification] = await savedSteps();
    expect(task?.config).toEqual({
      task_title: 'Call',
      task_assignee_id: '8',
      task_assignee_name: 'Sam Staff',
      task_due_days: 365,
    });
    expect(notification?.config).toEqual({ notify_message: 'Say hello' });
  });

  /** "Is at least" compares numbers, so the server counts it as not met for a name or an email. */
  describe('the comparisons of an "Only enroll if" condition', () => {
    const atLeast = (op: string) => ({
      kind: 'group',
      id: 'g',
      conjunction: 'AND',
      rules: [{ kind: 'rule', id: 'r', field: 'last_name', op, value: 'Price' }],
    });
    const selects = (label: string): HTMLSelectElement[] =>
      Array.from(page().querySelectorAll<HTMLSelectElement>(`select[aria-label="${label}"]`));
    const offered = (select: HTMLSelectElement | undefined): string[] =>
      Array.from(select?.options ?? []).map((option) => `${option.value}: ${option.textContent?.trim()}`);
    const choose = async (select: HTMLSelectElement | undefined, value: string): Promise<void> => {
      if (!select) throw new Error('no such select');
      select.value = value;
      select.dispatchEvent(new Event('change'));
      await settle();
    };
    const FIRST_COMPARISONS = ['is', 'is_not', 'at_least', 'gte'];
    const values = (select: HTMLSelectElement | undefined): string[] =>
      Array.from(select?.options ?? []).map((option) => option.value);

    it('are those of a smart list, for the fields of a smart list', async () => {
      await open();
      buttonNamed('Add condition')?.click();
      await settle();

      expect(values(selects('Field')[0])).toEqual(expect.arrayContaining(['tags', 'support_level', 'last_name']));
      await choose(selects('Field')[0], 'last_name');
      const offeredNow = values(selects('Condition')[0]);
      expect(offeredNow).toEqual(expect.arrayContaining(['contains', 'equals', 'isEmpty']));
      expect(offeredNow.filter((op) => FIRST_COMPARISONS.includes(op))).toEqual([]);
    });

    it('include the custom fields of the organization', async () => {
      customFields = [{ id: '9', name: 'Shirt size', field_type: 'choice', choices: ['S', 'M'] }];
      await open();
      buttonNamed('Add condition')?.click();
      await settle();
      expect(offered(selects('Field')[0])).toContain('custom_field_9: Shirt size');
    });

    it('that need no value are saved, and a rule without its value is not', async () => {
      const rule = (id: string, op: string) => ({ kind: 'rule', id, field: 'last_donation_days', op, value: '' });
      const conditions = {
        kind: 'group',
        id: 'g',
        conjunction: 'AND',
        rules: [rule('a', 'isEmpty'), rule('b', 'lte')],
      };
      wfSvc.getById.mockResolvedValue(stored({ conditions, conditions_campaign_id: '9' }));
      await open();
      component['payload'].update((payload) => ({ ...payload, name: 'Follow-up 2' }));
      expect(await component['save']()).toBe(true);
      const saved = wfSvc.updateWithSteps.mock.calls.at(-1)?.[1];
      expect(saved.conditions.rules).toEqual([rule('a', 'isEmpty')]);
      expect(saved.conditions_campaign_id).toBe('9');
    });

    it.each(['at_least', 'gte'])('still show the stored "is at least" (%s), and save it unchanged', async (op) => {
      wfSvc.getById.mockResolvedValue(stored({ conditions: atLeast(op) }));
      await open();

      const comparison = selects('Condition')[0];
      expect(offered(comparison)).toContain(`${op}: is at least`);
      expect(comparison?.value).toBe(op);
      expect(comparison?.selectedOptions[0]?.textContent?.trim()).toBe('is at least');

      component['payload'].update((payload) => ({ ...payload, name: 'Follow-up 2' }));
      expect(await component['save']()).toBe(true);
      expect(wfSvc.updateWithSteps.mock.calls.at(-1)?.[1].conditions).toEqual(atLeast(op));
    });

    it('do not offer the stored "is at least" for a second condition, or again once it was changed', async () => {
      wfSvc.getById.mockResolvedValue(stored({ conditions: atLeast('at_least') }));
      await open();
      buttonNamed('Add condition')?.click();
      await settle();
      await choose(selects('Field')[1], 'last_name');
      expect(values(selects('Condition')[1])).not.toContain('at_least');

      await choose(selects('Condition')[0], 'contains');
      expect(values(selects('Condition')[0])).not.toContain('at_least');
      expect(await component['save']()).toBe(true);
      const saved = wfSvc.updateWithSteps.mock.calls.at(-1)?.[1].conditions;
      expect(saved.rules[0]).toEqual({ kind: 'rule', id: 'r', field: 'last_name', op: 'contains', value: 'Price' });
    });
  });

  // A05-2: every save sent the status as it was when the page opened.
  describe('when the status was changed elsewhere while the page is open', () => {
    /** The status the server holds. It stores the one it is sent and keeps its own when none is sent. */
    let onServer: string;

    beforeEach(() => {
      onServer = 'active';
      wfSvc.getById.mockImplementation(() => Promise.resolve(stored({ status: onServer })));
      wfSvc.updateWithSteps.mockImplementation((_id: string, row: { status?: string }) => {
        onServer = row.status ?? onServer;
        return Promise.resolve({ success: true });
      });
    });

    async function saveNewSubject(): Promise<void> {
      component['steps'].update((steps) => steps.map((s) => ({ ...s, subject: 'Hello again' })));
      await component['save']();
      await settle();
    }

    it.each([
      ['active', 'paused'],
      ['paused', 'active'],
    ])('a page opened while it was %s leaves it %s, and shows that', async (opened, now) => {
      onServer = opened;
      await open();
      onServer = now;

      await saveNewSubject();

      expect(onServer).toBe(now);
      expect(component['payload']().status).toBe(now);
      expect(component['unsavedChanges'].dirtyCount()).toBe(0);
      expect(alertSvc.showInfo).toHaveBeenCalledWith(expect.stringContaining(now === 'active' ? 'is on' : 'is paused'));
    });

    it('can be paused here when a save is refused because the automation was switched on elsewhere', async () => {
      // The server refuses unfinished emails while the automation is on.
      wfSvc.updateWithSteps.mockImplementation((_id: string, row: { status?: string }) => {
        const status = row.status ?? onServer;
        if (status === 'active') return Promise.reject(new Error('Step 1 cannot be used while this automation is on.'));
        onServer = status;
        return Promise.resolve({ success: true });
      });
      onServer = 'paused';
      await open();
      onServer = 'active';

      await saveNewSubject();
      expect(alertSvc.showError).toHaveBeenCalledWith(expect.stringContaining('cannot be used'));
      expect(component['payload']().status).toBe('active');
      expect(component['unsavedChanges'].dirtyCount()).toBeGreaterThan(0);

      component['setStatus']('paused');
      await saveNewSubject();
      expect(onServer).toBe('paused');
      expect(alertSvc.showSuccess).toHaveBeenCalled();
    });

    it('keeps the status chosen on this page when the save is refused', async () => {
      onServer = 'paused';
      await open();
      wfSvc.updateWithSteps.mockRejectedValue(new Error('Step 1 cannot be used while this automation is on.'));
      component['setStatus']('active');
      await saveNewSubject();
      expect(component['payload']().status).toBe('active');
    });

    it('says nothing about the status when nobody changed it', async () => {
      await open();
      await saveNewSubject();
      expect(alertSvc.showInfo).not.toHaveBeenCalled();
    });

    it('stores the status chosen on this page', async () => {
      await open();
      component['setStatus']('paused');
      await saveNewSubject();
      expect(onServer).toBe('paused');
      onServer = 'active';
      await saveNewSubject();
      expect(onServer).toBe('active');
    });
  });

  // UX-55. The only button was Save, and a new automation that never ran was called "Paused".
  describe('saving a draft and activating it', () => {
    const runState = () => page().querySelector('[data-testid="run-state"]')?.textContent?.trim();
    const statusSent = () => wfSvc.updateWithSteps.mock.lastCall?.[1].status;

    async function press(text: string): Promise<void> {
      const button = buttonNamed(text);
      if (!button) throw new Error(`No button "${text}"`);
      button.click();
      await settle();
    }

    it.each([
      ['draft', 'Draft, not running yet', true],
      ['paused', 'Paused', true],
      ['active', 'Running', false],
    ])('a stored %s automation says "%s"', async (status, words, canActivate) => {
      wfSvc.getById.mockResolvedValue(stored({ status }));
      await open();
      expect(runState()).toBe(words);
      expect(buttonNamed('Save and activate') !== undefined).toBe(canActivate);
    });

    it.each([
      ['Save draft', 'draft'],
      ['Save and activate', 'active'],
    ])('%s stores a new automation as %s and opens it', async (button, status) => {
      routeId = null;
      await open();
      component['selectTrigger']('contact_created');
      component['steps'].set([{ ...component['makeStep']('wait') }]);
      await settle();
      await press(button);
      expect(wfSvc.addWithSteps.mock.calls[0][0].status).toBe(status);
      expect(router.navigate).toHaveBeenCalledExactlyOnceWith(['/automations', 'wf-9']);
    });

    it('activates a stored draft with one click, and then says that it runs', async () => {
      await open();
      await press('Save and activate');
      expect(statusSent()).toBe('active');
      expect(runState()).toBe('Running');
      expect(component['unsavedChanges'].dirtyCount()).toBe(0);
    });

    it('stays a draft when the activation is refused, and Save draft then does not activate it', async () => {
      await open();
      wfSvc.updateWithSteps.mockRejectedValueOnce(new Error('This automation needs a campaign.'));
      await press('Save and activate');
      expect(alertSvc.showError).toHaveBeenCalledWith('This automation needs a campaign.');
      expect(runState()).toBe('Draft, not running yet');

      await press('Save draft');
      expect(statusSent()).toBeUndefined();
      expect(runState()).toBe('Draft, not running yet');
    });

    it.each([
      ['without steps', [], 'Add at least one step before you activate the automation.'],
      [
        'with a tag step that has no tag',
        [{ kind: 'add_tag', config: null, delay_days: 0, delay_unit: 'days' }],
        'Step 1 is not finished. Choose the tag to add.',
      ],
    ])('does not send an automation %s to be activated', async (_what, steps, message) => {
      wfSvc.getSteps.mockResolvedValue(steps);
      await open();
      await press('Save and activate');
      expect(alertSvc.showError).toHaveBeenCalledWith(message);
      expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
      expect(component['payload']().status).toBe('draft');
    });

    it('says on the step what is missing, until it is filled in', async () => {
      wfSvc.getSteps.mockResolvedValue([]);
      await open();
      component['steps'].set([component['makeStep']('send_email')]);
      const problem = () => page().querySelector('[data-testid="step-problem"]')?.textContent;
      await settle();
      expect(problem()).toContain('Enter a subject');
      component['setStepEmailSubject'](0, 'Welcome');
      await settle();
      expect(problem()).toContain('Write the message');
      component['updateStep'](0, { html_content: '<p>Thank you for joining.</p>' });
      await settle();
      expect(problem()).toBeUndefined();
    });

    it('does not activate an automation without a name', async () => {
      await open();
      component['payload'].update((p) => ({ ...p, name: '' }));
      await press('Save and activate');
      expect(wfSvc.updateWithSteps).not.toHaveBeenCalled();
      expect(component['payload']().status).toBe('draft');
    });

    it('says that it still runs until the pause is saved', async () => {
      wfSvc.getById.mockResolvedValue(stored({ status: 'active' }));
      await open();
      component['setStatus']('paused');
      await settle();
      expect(runState()).toBe('Running');
      await press('Save automation');
      expect(statusSent()).toBe('paused');
      expect(runState()).toBe('Paused');
    });
  });

  it('moves a step with its Move up button', async () => {
    wfSvc.getSteps.mockResolvedValue([email('First', null), email('Second', null)]);
    await open();
    page().querySelector<HTMLButtonElement>('button[aria-label="Move step 2, Send email up"]')?.click();
    expect((await savedSteps()).map((step) => step.subject)).toEqual(['Second', 'First']);
  });
});
