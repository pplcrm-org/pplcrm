import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { TaskView } from './task-view';
import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { TeamsService } from '../../teams/services/teams-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const MICROTASK_FLUSH_PASSES = 10;

describe('TaskView', () => {
  let component: TaskView;
  let fixture: ComponentFixture<TaskView>;
  let mockAuth: any;
  let mockUserService: any;
  let mockTasks: any;
  let mockTeams: any;
  let mockDialogs: any;
  let mockAlert: any;

  beforeEach(async () => {
    mockAuth = {
      getUser: vi.fn().mockReturnValue({ id: 'u1' }),
    };

    mockUserService = {
      getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'User 1' }]),
      resolveAvatarUrl: vi.fn().mockReturnValue(null),
    };

    mockTasks = {
      getById: vi.fn().mockResolvedValue({
        id: 't1',
        name: 'Task 1',
        status: 'todo',
        priority: 'medium',
        assigned_to: 'u1',
        due_at: null,
        details: null,
      }),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue(true),
      reorderSubtasks: vi.fn().mockResolvedValue({ ok: true }),
      triggerRefresh: vi.fn(),
      api: {
        tasks: {
          getComments: { query: vi.fn().mockResolvedValue([]) },
          getAttachments: { query: vi.fn().mockResolvedValue([]) },
          getSubtasks: { query: vi.fn().mockResolvedValue([]) },
        },
      },
    };

    mockTeams = {
      getAll: vi.fn().mockResolvedValue({ rows: [] }),
    };

    mockDialogs = {
      confirm: vi.fn().mockResolvedValue(true),
      prompt: vi.fn().mockResolvedValue(null),
    };

    mockAlert = {
      showError: vi.fn(),
      showSuccess: vi.fn(),
    };

    const mockRoute = {
      snapshot: {
        paramMap: {
          get: vi.fn().mockReturnValue('t1'),
        },
      },
    };

    await TestBed.configureTestingModule({
      imports: [TaskView],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: mockAuth },
        { provide: UserService, useValue: mockUserService },
        { provide: TasksService, useValue: mockTasks },
        { provide: TeamsService, useValue: mockTeams },
        { provide: ConfirmDialogService, useValue: mockDialogs },
        { provide: AlertService, useValue: mockAlert },
        { provide: ActivatedRoute, useValue: mockRoute },
        // The mounted <pc-record-activities> child fires a real tRPC call without this stub,
        // which intermittently escapes as an unhandled rejection and fails the whole run.
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskView);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', 't1');
    fixture.detectChanges();
  });

  /**
   * Waits until load(id) has finished: the task landed, the child lists were requested, and the
   * already-resolved mocked promises have run their continuations (comments/attachments/subtasks set).
   */
  async function taskLoaded(id: string): Promise<void> {
    await vi.waitFor(() => expect(component['task']()?.id).toBe(id));
    await vi.waitFor(() => expect(mockTasks.api.tasks.getSubtasks.query).toHaveBeenCalledWith(id, expect.anything()));
    for (let i = 0; i < MICROTASK_FLUSH_PASSES; i++) {
      await Promise.resolve();
    }
  }

  it('should load task details on init', async () => {
    await taskLoaded('t1');

    expect(mockTasks.getById).toHaveBeenCalledWith('t1');
    expect(component['task']()).toBeDefined();
    expect(component['task']().id).toBe('t1');
  });

  it('shows the time of the change that was just saved', async () => {
    await taskLoaded('t1');
    const updated_at = '2026-12-27T15:00:00.000Z';
    mockTasks.update.mockResolvedValue({ id: 't1', updated_at });

    await component['update']({ priority: 'urgent' });

    expect(component['task']()).toMatchObject({ priority: 'urgent', updated_at });
  });

  // UX-18. A click on another page lost a typed comment or description without a question.
  describe('leaving with typed text', () => {
    it('leaves without a question when nothing was typed', async () => {
      await taskLoaded('t1');
      component['startEditingDetails']();
      expect(component.canDeactivate()).toBe(true);
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
    });

    it('names what would be lost, and stays when the user keeps editing', async () => {
      await taskLoaded('t1');
      mockDialogs.confirm.mockResolvedValue(false);
      component['startEditingDetails']();
      component['tempDetails'].set('<p>Call back</p>');
      component['newComment'].set('Left a message');

      expect(await component.canDeactivate()).toBe(false);
      expect(mockDialogs.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'The description and comment you typed for Task 1 will be lost.' }),
      );
    });

    it('does not ask about the text of a task that was just deleted', async () => {
      await taskLoaded('t1');
      vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      component['newComment'].set('Left a message');
      await component['deleteTask']();
      expect(component.canDeactivate()).toBe(true);
    });
  });

  it('should reload the task when the id input changes (record navigation reuses the component)', async () => {
    await taskLoaded('t1');
    expect(mockTasks.getById).toHaveBeenCalledWith('t1');

    mockTasks.getById.mockResolvedValue({
      id: 't2',
      name: 'Task 2',
      status: 'todo',
      priority: 'low',
      assigned_to: null,
      due_at: null,
      details: null,
    });

    fixture.componentRef.setInput('id', 't2');
    fixture.detectChanges();
    await taskLoaded('t2');

    expect(mockTasks.getById).toHaveBeenCalledWith('t2');
    expect(component['task']().id).toBe('t2');
    // Children reload for the new id too, so mutations hit the displayed task.
    expect(mockTasks.api.tasks.getSubtasks.query).toHaveBeenCalledWith('t2', expect.anything());
  });

  it('does not refetch users or teams when navigating between tasks (reference data is kept)', async () => {
    await taskLoaded('t1');
    expect(mockUserService.getUsers).toHaveBeenCalledTimes(1);
    expect(mockTeams.getAll).toHaveBeenCalledTimes(1);
    // The default teams mock returns no rows, and an empty list is legitimately re-asked (a
    // workspace with zero teams). Hold a team so the skip path is exercised for both signals.
    component['teamsList'].set([{ id: 'tm1', name: 'Team 1' }]);

    mockTasks.getById.mockResolvedValue({
      id: 't2',
      name: 'Task 2',
      status: 'todo',
      priority: 'low',
      assigned_to: null,
      due_at: null,
      details: null,
    });
    fixture.componentRef.setInput('id', 't2');
    fixture.detectChanges();
    await taskLoaded('t2');

    expect(component['task']().id).toBe('t2');
    expect(mockUserService.getUsers).toHaveBeenCalledTimes(1);
    expect(mockTeams.getAll).toHaveBeenCalledTimes(1);
  });

  it('should update task and trigger refresh', async () => {
    await taskLoaded('t1');

    await component['update']({ name: 'Updated Task Name' });

    expect(mockTasks.update).toHaveBeenCalledWith('t1', { name: 'Updated Task Name' });
    expect(mockTasks.triggerRefresh).toHaveBeenCalled();
    expect(mockAlert.showSuccess).toHaveBeenCalledWith('Saved');
  });

  describe('when a change cannot be saved', () => {
    beforeEach(async () => {
      await taskLoaded('t1');
      mockTasks.update.mockRejectedValue(new Error('offline'));
    });

    /** The sidebar dropdown that offers the given option value. */
    function selectOffering(value: string): HTMLSelectElement {
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const select = Array.from(root.querySelectorAll('select')).find((el) =>
        Array.from(el.options).some((o) => o.value === value),
      );
      if (!select) throw new Error(`No dropdown offers ${value}`);
      return select;
    }

    it('keeps the description editor open with the typed text', async () => {
      component['startEditingDetails']();
      component['tempDetails'].set('<p>Bring the clipboards</p>');

      await component['saveDetails']();

      expect(component['isEditingDetails']()).toBe(true);
      expect(component['tempDetails']()).toBe('<p>Bring the clipboards</p>');
      expect(component['isSavingDetails']()).toBe(false);
      expect(mockAlert.showError).toHaveBeenCalledTimes(1);

      mockTasks.update.mockResolvedValue({});
      await component['saveDetails']();

      expect(component['isEditingDetails']()).toBe(false);
      expect(component['task']().details).toBe('<p>Bring the clipboards</p>');
    });

    it('opens the rename dialog again with the typed name', async () => {
      mockDialogs.prompt.mockResolvedValueOnce('New name').mockResolvedValueOnce(null);

      await component['renameTask']();

      expect(mockDialogs.prompt).toHaveBeenCalledTimes(2);
      expect(mockDialogs.prompt.mock.calls[1][0]).toMatchObject({ defaultValue: 'New name' });
      expect(component['task']().name).toBe('Task 1');
    });

    it.each([
      ['status', 'in_progress', 'todo'],
      ['priority', 'urgent', 'medium'],
    ])('puts the %s dropdown back to the saved value', async (_field, chosen, saved) => {
      const select = selectOffering(chosen);
      select.value = chosen;
      select.dispatchEvent(new Event('change'));

      await vi.waitFor(() => expect(select.value).toBe(saved));
      expect(mockAlert.showError).toHaveBeenCalled();
    });

    it('puts the assignee dropdown back to the saved person', async () => {
      const select = selectOffering('u1');
      select.value = '';
      select.dispatchEvent(new Event('change'));

      await vi.waitFor(() => expect(select.value).toBe('u1'));
      expect(component['assignedTo']()).toBe('u1');
    });

    it('unticks a subtask that was not marked done, and says so', async () => {
      mockTasks.api.tasks.updateSubtask = { mutate: vi.fn().mockRejectedValue(new Error('offline')) };
      const checkbox = { checked: true };

      await component['toggleSubtask']({ id: 's1', status: 'todo' }, checkbox);

      expect(checkbox.checked).toBe(false);
      expect(mockAlert.showError).toHaveBeenCalledTimes(1);
      expect(component['_loading'].visible()).toBe(false);
    });
  });

  it('closes an open description editor when moving to another task', async () => {
    await taskLoaded('t1');
    component['startEditingDetails']();

    fixture.componentRef.setInput('id', 't2');
    fixture.detectChanges();

    expect(component['isEditingDetails']()).toBe(false);
  });

  // frontend-b-12: the page component is reused, so text typed for one task was added to the next.
  describe('unposted text when moving to another task', () => {
    function goTo(id: string): void {
      fixture.componentRef.setInput('id', id);
      fixture.detectChanges();
    }

    it('is cleared', async () => {
      await taskLoaded('t1');
      component['newComment'].set('for task 1 @us');
      component['subtaskName'].set('subtask for task 1');
      component['attName'].set('file for task 1');
      component['attUrl'].set('https://example.org/1');

      goTo('t2');

      expect(component['newComment']()).toBe('');
      expect(component['subtaskName']()).toBe('');
      expect(component['attName']()).toBe('');
      expect(component['attUrl']()).toBe('');
    });

    it.each([
      ['addComment', 'addComment', 'newComment', 'getComments'],
      ['addSubtask', 'addSubtask', 'subtaskName', 'getSubtasks'],
      ['addAttachment', 'addAttachment', 'attName', 'getAttachments'],
    ] as const)(
      'is kept on the new task when a slow %s from the previous one finishes',
      async (method, call, box, get) => {
        await taskLoaded('t1');
        let finish: () => void = () => undefined;
        const mutate = vi.fn().mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
        mockTasks.api.tasks[call] = { mutate };
        component['attUrl'].set('https://example.org/1');
        component[box].set('for task 1');
        const adding = component[method]();
        expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ task_id: 't1' }), expect.anything());

        mockTasks.getById.mockResolvedValue({ id: 't2', name: 'Task 2', status: 'todo' });
        goTo('t2');
        await taskLoaded('t2');
        component[box].set('for task 2');
        mockTasks.api.tasks[get].query.mockClear();
        finish();
        await adding;

        expect(component[box]()).toBe('for task 2');
        expect(mockTasks.api.tasks[get].query).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['addComment', 'newComment', 'getComments', 'comments'],
      ['addSubtask', 'subtaskName', 'getSubtasks', 'subtasks'],
      ['addAttachment', 'attName', 'getAttachments', 'attachments'],
    ] as const)('a list that %s reloads late does not replace the new task’s list', async (method, box, get, list) => {
      await taskLoaded('t1');
      mockTasks.api.tasks[method] = { mutate: vi.fn().mockResolvedValue(undefined) };
      let answer: (rows: unknown[]) => void = () => undefined;
      const query = mockTasks.api.tasks[get].query;
      query.mockClear();
      query.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      component['attUrl'].set('https://example.org/1');
      component[box].set('for task 1');
      const adding = component[method]();
      await vi.waitFor(() => expect(query).toHaveBeenCalledWith('t1', expect.anything()));

      mockTasks.getById.mockResolvedValue({ id: 't2', name: 'Task 2', status: 'todo' });
      query.mockResolvedValue([{ id: 'row-of-t2' }]);
      goTo('t2');
      await vi.waitFor(() => expect(component[list]()).toEqual([{ id: 'row-of-t2' }]));
      answer([{ id: 'row-of-t1' }]);
      await adding;

      expect(component[list]()).toEqual([{ id: 'row-of-t2' }]);
    });
  });

  it('should reorder subtasks optimistically and persist the new order', async () => {
    await taskLoaded('t1');

    component['subtasks'].set([
      { id: 's1', name: 'A', status: 'todo', position: 0 },
      { id: 's2', name: 'B', status: 'todo', position: 1 },
      { id: 's3', name: 'C', status: 'todo', position: 2 },
    ]);

    // Move the first subtask to the last slot.
    await component['onSubtaskDrop']({ previousIndex: 0, currentIndex: 2 } as any);

    expect(component['subtasks']().map((s: any) => s.id)).toEqual(['s2', 's3', 's1']);
    expect(mockTasks.reorderSubtasks).toHaveBeenCalledWith('t1', ['s2', 's3', 's1']);
  });

  it('should roll back the subtask order when persistence fails', async () => {
    await taskLoaded('t1');

    const original = [
      { id: 's1', name: 'A', status: 'todo', position: 0 },
      { id: 's2', name: 'B', status: 'todo', position: 1 },
    ];
    component['subtasks'].set(original);
    mockTasks.reorderSubtasks.mockRejectedValueOnce(new Error('nope'));

    await component['onSubtaskDrop']({ previousIndex: 0, currentIndex: 1 } as any);

    expect(component['subtasks']().map((s: any) => s.id)).toEqual(['s1', 's2']);
    expect(mockAlert.showError).toHaveBeenCalled();
  });

  it('moves a subtask with its Move down button and saves the new order', async () => {
    await taskLoaded('t1');
    component['subtasks'].set([
      { id: 's1', name: 'Book the hall', status: 'todo' },
      { id: 's2', name: 'Print flyers', status: 'todo' },
    ]);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    page.querySelector<HTMLButtonElement>('button[aria-label="Move Book the hall down"]')?.click();
    await vi.waitFor(() => expect(mockTasks.reorderSubtasks).toHaveBeenCalledExactlyOnceWith('t1', ['s2', 's1']));
  });

  it('should no-op a subtask drop that lands in the same slot', async () => {
    await taskLoaded('t1');

    component['subtasks'].set([{ id: 's1', name: 'A', status: 'todo', position: 0 }]);
    await component['onSubtaskDrop']({ previousIndex: 0, currentIndex: 0 } as any);

    expect(mockTasks.reorderSubtasks).not.toHaveBeenCalled();
  });

  it('should delete task and trigger refresh', async () => {
    await taskLoaded('t1');

    const mockRouter = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(mockRouter, 'navigate').mockResolvedValue(true);

    await component['deleteTask']();

    expect(mockDialogs.confirm).toHaveBeenCalled();
    expect(mockTasks.delete).toHaveBeenCalledWith('t1');
    expect(mockTasks.triggerRefresh).toHaveBeenCalled();
    expect(mockAlert.showSuccess).toHaveBeenCalledWith('Task deleted.');
    expect(navigateSpy).toHaveBeenCalledWith(['/tasks']);
  });

  it('adds one subtask when Add is clicked twice quickly', async () => {
    const mutate = vi.fn().mockResolvedValue({});
    mockTasks.api.tasks.addSubtask = { mutate };
    component['subtaskName'].set('Call the venue');

    await Promise.all([component['addSubtask'](), component['addSubtask']()]);
    expect(mutate).toHaveBeenCalledTimes(1);

    // The guard is released, so the next subtask can be added.
    component['subtaskName'].set('Book the hall');
    await component['addSubtask']();
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  // F3:INB-1: the address names the next task while the previous one is still on screen.
  describe('when the record changes', () => {
    const NEXT = { id: 't2', name: 'Task 2', status: 'todo', priority: 'low' };
    const page = () => fixture.nativeElement as HTMLElement;

    async function moveOn(load: Promise<unknown>): Promise<void> {
      mockTasks.getById.mockReturnValueOnce(load);
      fixture.componentRef.setInput('id', 't2');
      fixture.detectChanges();
      for (let i = 0; i < MICROTASK_FLUSH_PASSES; i++) await Promise.resolve();
      fixture.detectChanges();
    }

    beforeEach(async () => {
      await taskLoaded('t1');
      vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    });

    it('saves a change to the task on screen while the next one loads', async () => {
      await moveOn(new Promise(() => undefined));
      expect(component['task']().id).toBe('t1');
      await component['update']({ status: 'done' });
      expect(mockTasks.update.mock.calls).toEqual([['t1', { status: 'done' }]]);
      expect(component['task']().status).toBe('done');
    });

    it('deletes the task the question names while the next one loads', async () => {
      await moveOn(new Promise(() => undefined));
      await component['deleteTask']();
      expect(mockDialogs.confirm.mock.calls[0][0].title).toBe('Delete “Task 1”?');
      expect(mockTasks.delete.mock.calls).toEqual([['t1']]);
    });

    it('deletes the task the question names when the page moves on before the answer', async () => {
      let answer: (yes: boolean) => void = () => undefined;
      mockDialogs.confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const deleting = component['deleteTask']();
      await moveOn(Promise.resolve(NEXT));
      expect(component['task']().id).toBe('t2');
      answer(true);
      await deleting;
      expect(mockTasks.delete.mock.calls).toEqual([['t1']]);
    });

    it.each([
      ['cannot be loaded', () => Promise.reject(new TypeError('offline'))],
      ['does not exist', () => Promise.resolve(null)],
    ])('takes the previous task off the screen when the next one %s', async (why, load) => {
      await moveOn(load());
      const failed = why === 'cannot be loaded';
      expect(String(page().textContent).includes('We couldn’t load this task.')).toBe(failed);
      expect(String(page().textContent).includes('It may have been deleted')).toBe(!failed);
      expect(component['task']()).toBeNull();
      expect(page().querySelector('select')).toBeNull();
      expect(mockAlert.showError).not.toHaveBeenCalled(); // the page itself says it
      await component['update']({ status: 'done' });
      await component['deleteTask']();
      expect(mockTasks.update).not.toHaveBeenCalled();
      expect(mockDialogs.confirm).not.toHaveBeenCalled();
      expect(mockTasks.delete).not.toHaveBeenCalled();
    });

    it('says nothing about a task that was left when its load fails late', async () => {
      let fail: (e: unknown) => void = () => undefined;
      await moveOn(new Promise((_resolve, reject) => (fail = reject)));
      mockTasks.getById.mockResolvedValue({ ...NEXT, id: 't3' });
      fixture.componentRef.setInput('id', 't3');
      fixture.detectChanges();
      await taskLoaded('t3');
      fail(new Error('offline'));
      for (let i = 0; i < MICROTASK_FLUSH_PASSES; i++) await Promise.resolve();
      expect(mockAlert.showError).not.toHaveBeenCalled();
      expect(component['task']().id).toBe('t3');
    });

    it('does not carry text typed while the next task loads over to that task', async () => {
      let land: (row: unknown) => void = () => undefined;
      await moveOn(new Promise((resolve) => (land = resolve)));
      component['newComment'].set('about task 1');
      component['startEditingDetails']();
      land(NEXT);
      await taskLoaded('t2');
      expect(component['newComment']()).toBe('');
      expect(component['isEditingDetails']()).toBe(false);
    });

    it('does not keep the subtasks of the previous task when those of the next one fail to load', async () => {
      component['subtasks'].set([{ id: 's1', name: 'of task 1' }]);
      mockTasks.api.tasks.getSubtasks.query.mockRejectedValueOnce(new Error('offline'));
      await moveOn(Promise.resolve(NEXT));
      expect(component['task']().id).toBe('t2');
      expect(component['subtasks']()).toEqual([]);
    });

    // F3:INB-14
    it('does not put the subtasks of the previous task on the next one when their reorder fails late', async () => {
      const ofTask2 = [{ id: 's9', name: 'of task 2' }];
      component['subtasks'].set([{ id: 's1' }, { id: 's2' }]);
      let fail: (e: unknown) => void = () => undefined;
      mockTasks.reorderSubtasks.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
      const drop = { previousIndex: 0, currentIndex: 1 } as Parameters<TaskView['onSubtaskDrop']>[0];
      const dropping = component['onSubtaskDrop'](drop);
      mockTasks.api.tasks.getSubtasks.query.mockResolvedValue(ofTask2);
      await moveOn(Promise.resolve(NEXT));
      expect(component['subtasks']()).toEqual(ofTask2);
      fail(new Error('offline'));
      await dropping;
      expect(component['subtasks']()).toEqual(ofTask2);
    });
  });

  describe('the links of a task', () => {
    const text = (): string => String((fixture.nativeElement as HTMLElement).textContent).replace(/\s+/g, ' ');

    it.each(['', 'example.org', 'ftp://example.org/a', 'javascript:alert(1)'])(
      'says what is wrong with the address "%s" and sends nothing',
      async (url) => {
        await taskLoaded('t1');
        const mutate = vi.fn();
        mockTasks.api.tasks.addAttachment = { mutate };
        component['attName'].set('Flyer');
        component['attUrl'].set(url);
        await component['addAttachment']();
        fixture.detectChanges();
        expect(mutate).not.toHaveBeenCalled();
        expect(text()).toContain('Enter an address that starts with http:// or https://.');
        expect(component['attName']()).toBe('Flyer');
      },
    );

    it('shows the site of a link, and only the name of an old entry without an address', async () => {
      await taskLoaded('t1');
      component['attachments'].set([
        { id: 'a1', filename: 'Flyer', url: 'https://www.example.org/flyer.pdf' },
        { id: 'a2', filename: 'report.pdf', url: null, content_type: null, size_bytes: null },
      ]);
      fixture.detectChanges();
      const page = fixture.nativeElement as HTMLElement;
      const link = page.querySelector<HTMLAnchorElement>('a[href="https://www.example.org/flyer.pdf"]');
      expect(link?.textContent).toContain('Flyer');
      expect(link?.textContent).toContain('example.org');
      expect(text()).toContain('report.pdf');
      expect(text()).not.toContain('Unknown type');
      expect(text()).not.toContain('bytes');
    });
  });

  describe('a list of the task that cannot be read', () => {
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;

    it.each([
      ['getSubtasks', 'We couldn’t load the subtasks.', 'No subtasks yet'],
      ['getComments', 'We couldn’t load the comments.', 'No comments yet'],
      ['getAttachments', 'We couldn’t load the links.', 'No links yet'],
    ] as const)('%s: says so with a retry, and keeps the task', async (get, failure, empty) => {
      await taskLoaded('t1');
      mockTasks.api.tasks[get].query.mockRejectedValueOnce(new TypeError('offline'));
      fixture.componentRef.setInput('id', 't2');
      mockTasks.getById.mockResolvedValue({ id: 't2', name: 'Task 2', status: 'todo' });
      fixture.detectChanges();
      await taskLoaded('t2');
      fixture.detectChanges();
      expect(page().textContent).toContain('Task 2');
      expect(page().textContent).toContain(failure);
      expect(page().textContent).not.toContain(empty);
      expect(mockAlert.showError).not.toHaveBeenCalled();

      page().querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(page().textContent).toContain(empty);
      });
      expect(page().textContent).not.toContain(failure);
    });

    it.each([
      ['addComment', 'newComment', 'getComments', 'comments'],
      ['addSubtask', 'subtaskName', 'getSubtasks', 'subtasks'],
      ['addAttachment', 'attName', 'getAttachments', 'attachments'],
    ] as const)('%s does not claim that the save failed', async (method, box, get, list) => {
      await taskLoaded('t1');
      component[list].set([{ id: '1', name: 'earlier' }]);
      mockTasks.api.tasks[method] = { mutate: vi.fn().mockResolvedValue(undefined) };
      mockTasks.api.tasks[get].query.mockRejectedValueOnce(new TypeError('offline'));
      component['attUrl'].set('https://example.org/1');
      component[box].set('new');
      await component[method]();
      const messages = mockAlert.showError.mock.calls.map(([message]: [string]) => message);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('We couldn’t refresh');
      expect(component[box]()).toBe('');
      expect(component[list]()).toEqual([{ id: '1', name: 'earlier' }]);
    });
  });

  // F3:INB-6
  describe('text typed while an earlier save is running', () => {
    let finish: () => void;

    beforeEach(async () => {
      await taskLoaded('t1');
      finish = () => undefined;
    });

    const slowSave = () => vi.fn().mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));

    it.each([
      ['addComment', 'newComment'],
      ['addSubtask', 'subtaskName'],
      ['addAttachment', 'attName'],
      ['addAttachment', 'attUrl'],
    ] as const)('%s keeps the new text in %s', async (method, box) => {
      mockTasks.api.tasks[method] = { mutate: slowSave() };
      component['attUrl'].set('https://example.org/1');
      component[box].set('https://example.org/2');
      const adding = component[method]();
      component[box].set('second');
      finish();
      await adding;
      expect(component[box]()).toBe('second');
    });

    it.each([
      ['addComment', 'newComment'],
      ['addSubtask', 'subtaskName'],
      ['addAttachment', 'attName'],
    ] as const)('control: %s empties %s when nothing else was typed', async (method, box) => {
      mockTasks.api.tasks[method] = { mutate: slowSave() };
      component['attUrl'].set('https://example.org/1');
      component[box].set(' first ');
      const adding = component[method]();
      finish();
      await adding;
      expect(component[box]()).toBe('');
    });

    it.each([
      ['its name', ' Flyer ', 'Flyer'],
      ['the name of the site when it has none', '  ', 'example.org'],
    ])('a link is sent with its address, without spaces around it, and %s', async (_case, typed, filename) => {
      const mutate = vi.fn().mockResolvedValue(undefined);
      mockTasks.api.tasks.addAttachment = { mutate };
      component['attName'].set(typed);
      component['attUrl'].set(' https://www.example.org/a.pdf ');
      await component['addAttachment']();
      expect(mutate.mock.calls.map(([sent]) => sent)).toEqual([
        { task_id: component['recordId'](), filename, url: 'https://www.example.org/a.pdf' },
      ]);
      expect(component['attName']()).toBe('');
      expect(component['attUrl']()).toBe('');
    });

    it('keeps the description editor open with the longer text, and saves it next', async () => {
      mockTasks.update.mockImplementationOnce(slowSave());
      component['startEditingDetails']();
      component['tempDetails'].set('<p>first</p>');
      const saving = component['saveDetails']();
      component['tempDetails'].set('<p>first and more</p>');
      finish();
      await saving;
      expect(component['isEditingDetails']()).toBe(true);
      expect(component['tempDetails']()).toBe('<p>first and more</p>');

      await component['saveDetails']();
      expect(mockTasks.update).toHaveBeenLastCalledWith('t1', { details: '<p>first and more</p>' });
      expect(component['isEditingDetails']()).toBe(false);
    });
  });
});
