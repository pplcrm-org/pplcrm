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
    await vi.waitFor(() => expect(mockTasks.api.tasks.getSubtasks.query).toHaveBeenCalledWith(id));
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
    expect(mockTasks.api.tasks.getSubtasks.query).toHaveBeenCalledWith('t2');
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
    expect(mockAlert.showSuccess).toHaveBeenCalledWith('Task updated.');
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
      component['mc'].updateFromInput('for task 1 @us', 14);
      component['subtaskName'].set('subtask for task 1');
      component['attName'].set('file for task 1');
      component['attUrl'].set('https://example.org/1');

      goTo('t2');

      expect(component['newComment']()).toBe('');
      expect(component['subtaskName']()).toBe('');
      expect(component['attName']()).toBe('');
      expect(component['attUrl']()).toBe('');
      expect(component['mc'].open()).toBe(false);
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
        component[box].set('for task 1');
        const adding = component[method]();
        expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ task_id: 't1' }));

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
      component[box].set('for task 1');
      const adding = component[method]();
      await vi.waitFor(() => expect(query).toHaveBeenCalledWith('t1'));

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
});
