import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import { TasksService } from '../services/tasks-service';
import { TasksList } from './tasks-list';
import { writeControls } from '../../../testing/write-controls';

const canWrite = signal(true);

describe('TasksList', () => {
  let component: TasksList;
  let fixture: ComponentFixture<TasksList>;
  let mockTasksSvc: any;
  let mockAuth: any;
  let mockUserService: any;
  let mockSettingsSvc: any;
  let mockAlerts: any;

  const rows = [
    {
      id: 't1',
      name: 'Call donor',
      status: 'todo',
      priority: 'high',
      assigned_to: 'u1',
      due_at: '2020-01-01T00:00:00.000Z', // deliberately in the past -> overdue bucket
      created_at: '2026-07-01T00:00:00.000Z',
      details: null,
      person_id: '44',
      person_name: 'Jo Park',
    },
    {
      id: 't2',
      name: 'Print signs',
      status: 'waiting',
      priority: null,
      assigned_to: null,
      due_at: null,
      created_at: '2026-07-01T00:00:00.000Z',
      details: 'Waiting on the printer quote',
    },
    {
      id: 't3',
      name: 'Book the room',
      status: 'done',
      priority: null,
      assigned_to: 'u1',
      due_at: null,
      created_at: '2026-06-01T00:00:00.000Z',
      details: null,
    },
  ];

  beforeEach(async () => {
    canWrite.set(true);
    mockTasksSvc = {
      getAll: vi.fn().mockResolvedValue({ rows, count: rows.length }),
      getSummaryCounts: vi
        .fn()
        .mockResolvedValue({ openTotal: 2, overdue: 1, slaBreaches: 2, assignedToMe: 1, unassigned: 1 }),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ updated: 2 }),
      triggerRefresh: vi.fn(),
      refreshCount: signal(0),
      import: vi.fn(),
    };
    mockAuth = { getUser: vi.fn().mockReturnValue({ id: 'u1' }) };
    mockUserService = { getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'Amira', last_name: 'Hassan' }]) };
    mockSettingsSvc = {
      loadOptional: vi.fn().mockResolvedValue(undefined),
      getValue: vi.fn((_key: string, fallback: unknown) => fallback),
    };
    mockAlerts = { showSuccess: vi.fn(), showError: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [TasksList],
      providers: [
        { provide: TasksService, useValue: mockTasksSvc },
        { provide: CAN_WRITE, useValue: canWrite },
        provideRouter([]),
        { provide: AuthService, useValue: mockAuth },
        { provide: UserService, useValue: mockUserService },
        { provide: SettingsService, useValue: mockSettingsSvc },
        { provide: AlertService, useValue: mockAlerts },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TasksList);
    component = fixture.componentInstance;
  });

  const runInit = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
  };

  /** Lets the requests and address changes just started finish, and draws the page. */
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };

  it('should load tasks, users, and summary counts on init', async () => {
    await runInit();
    expect(mockTasksSvc.getAll).toHaveBeenCalled();
    expect(mockTasksSvc.getSummaryCounts).toHaveBeenCalled();
    expect(component['tasks']()).toHaveLength(3);
    expect(component['countSentence']()).toContain('2 open tasks');
  });

  it('counts late due dates and passed response targets separately, with their own words', async () => {
    await runInit();
    fixture.detectChanges();
    expect(component['countSentence']()).toBe('2 open tasks · 1 overdue · 2 past the 24h target · 1 assigned to you');
    const text = String((fixture.nativeElement as HTMLElement).textContent);
    expect(text).toMatch(/\d+h past the 24h target/);
    expect(text).not.toContain('Due soon');
  });

  it('says that the tasks could not be loaded, not that there are none, and tries again', async () => {
    mockTasksSvc.getAll.mockRejectedValueOnce(new Error('offline'));
    await runInit();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.textContent).toContain('We couldn’t load the tasks.');
    expect(page.textContent).not.toContain('No tasks yet');
    expect(mockAlerts.showError).not.toHaveBeenCalled();

    page.querySelector<HTMLButtonElement>('pc-load-failed button')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.textContent).toContain('Call donor');
  });

  it('gives no counts on the tabs until the tasks have been read', async () => {
    fixture.detectChanges();
    expect(component['tabs']().map((tab) => tab.badge)).toEqual([undefined, undefined, undefined, undefined]);
    await runInit();
    expect(component['tabs']().map((tab) => tab.badge)).toEqual([3, 2, 1, 1]);
  });

  it('says so when the server holds more tasks than the capped load returned', async () => {
    mockTasksSvc.getAll.mockResolvedValue({
      rows: [{ id: 't9', name: 'Only loaded task', status: 'todo' }],
      count: 4200,
    });
    await runInit();
    fixture.detectChanges();

    expect(component['serverTotal']()).toBe(4200);
    const text = String((fixture.nativeElement as HTMLElement).textContent);
    expect(text).toContain('Only the first 1 of 4,200 tasks');
  });

  // P1:FE-7: the load is capped, and by id the cap left out the newest tasks.
  it('asks for the open tasks that are due first, and lists undated ones oldest first', async () => {
    mockTasksSvc.getAll.mockResolvedValue({
      rows: ['1200', '900', '1100'].map((id) => ({ id, name: `Task ${id}`, status: 'todo' })),
      count: 3,
    });
    await runInit();

    expect(mockTasksSvc.getAll.mock.calls[0][0].sortModel).toEqual([
      { colId: 'open_first', sort: 'asc' },
      { colId: 'due_at', sort: 'asc' },
      { colId: 'created_at', sort: 'desc' },
    ]);
    expect(component['tasks']().map((t) => t.id)).toEqual(['900', '1100', '1200']);
  });

  // UX-13.
  it('lists tasks by due date, then by priority, with undated ones last', async () => {
    const task = (id: string, due_at: string | null, priority: string | null) => ({
      id,
      name: `Task ${id}`,
      status: 'todo',
      due_at,
      priority,
    });
    mockTasksSvc.getAll.mockResolvedValue({
      rows: [
        task('1', null, 'urgent'),
        task('2', '2020-03-02T00:00:00.000Z', 'urgent'),
        task('3', '2020-03-01T00:00:00.000Z', null),
        task('4', '2020-03-01T00:00:00.000Z', 'low'),
        task('5', '2020-03-01T00:00:00.000Z', 'high'),
        task('6', null, null),
      ],
      count: 6,
    });
    await runInit();
    expect(component['tasks']().map((t) => t.id)).toEqual(['5', '4', '3', '2', '1', '6']);
  });

  it('should compute All/Mine/Unassigned/Done tab counts', async () => {
    await runInit();
    expect(component['tabCounts']()).toEqual({ all: 3, mine: 2, unassigned: 1, done: 1 });
  });

  it('should filter rows by the active tab', async () => {
    await runInit();
    component['setTab']('done');
    expect(component['filtered']().map((t) => t.id)).toEqual(['t3']);

    component['setTab']('unassigned');
    expect(component['filtered']().map((t) => t.id)).toEqual(['t2']);
  });

  it('should group the active tab into due buckets', async () => {
    await runInit();
    const groups = component['groups']();
    const overdue = groups.find((g) => g.key === 'overdue');
    const none = groups.find((g) => g.key === 'none');
    expect(overdue?.rows.map((t) => t.id)).toEqual(['t1']);
    const done = groups.find((g) => g.key === 'done');
    expect(none?.rows.map((t) => t.id)).toEqual(['t2']);
    expect(done?.rows.map((t) => t.id)).toEqual(['t3']);
  });

  it('should surface the waiting reason only for waiting tasks with details', async () => {
    await runInit();
    const waitingTask = component['tasks']().find((t) => t.id === 't2')!;
    const todoTask = component['tasks']().find((t) => t.id === 't1')!;
    expect(component['waitingReason'](waitingTask)).toBe('Waiting on the printer quote');
    expect(component['waitingReason'](todoTask)).toBeNull();
  });

  it('shows the waiting reason as text, without the HTML of the description', async () => {
    mockTasksSvc.getAll.mockResolvedValue({
      rows: [
        {
          id: 't9',
          name: 'Print signs',
          status: 'waiting',
          details: '<p>Waiting on the <strong>printer</strong> quote</p><p>More</p>',
        },
      ],
      count: 1,
    });
    await runInit();
    fixture.detectChanges();

    const text = String((fixture.nativeElement as HTMLElement).textContent);
    expect(text).toContain('Waiting on the printer quote');
    expect(text).not.toContain('<p>');
  });

  it('should toggle a task done and flash it, reverting on failure', async () => {
    await runInit();
    const task = component['tasks']().find((t) => t.id === 't1')!;

    await component['toggleDone'](task);
    expect(mockTasksSvc.update).toHaveBeenCalledWith('t1', { status: 'done' });
    expect(component['tasks']().find((t) => t.id === 't1')?.status).toBe('done');
    expect(component['isFlashed']('t1')).toBe(true);

    mockTasksSvc.update.mockRejectedValueOnce(new Error('nope'));
    await component['toggleDone'](task);
    expect(mockAlerts.showError).toHaveBeenCalled();
  });

  it('should assign an unassigned task to the current user via takeTask', async () => {
    await runInit();
    const task = component['tasks']().find((t) => t.id === 't2')!;

    await component['takeTask'](task);

    expect(mockTasksSvc.update).toHaveBeenCalledWith('t2', { assigned_to: 'u1' });
    expect(component['tasks']().find((t) => t.id === 't2')?.assigned_to).toBe('u1');
    expect(mockAlerts.showSuccess).toHaveBeenCalled();
  });

  it('names the person a task is about, as a link to them', async () => {
    await runInit();
    await settle();
    const link = (fixture.nativeElement as HTMLElement).querySelector<HTMLAnchorElement>('a[href="/people/44"]');
    expect(link?.textContent?.trim()).toBe('Jo Park');
    expect(mockTasksSvc.getAll.mock.calls[0][0].columns).toEqual(expect.arrayContaining(['person_id', 'person_name']));
  });

  describe('filters', () => {
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const lastOptions = (): any => mockTasksSvc.getAll.mock.calls.at(-1)[0];

    const type = (text: string): HTMLInputElement => {
      const box = page().querySelector<HTMLInputElement>('input[aria-label="Search tasks"]')!;
      box.value = text;
      box.dispatchEvent(new Event('input'));
      return box;
    };

    const choose = async (label: string, value: string): Promise<void> => {
      const select = page().querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      await settle();
    };

    it('asks the server for the tasks that match, and puts the filters in the address', async () => {
      await runInit();
      await settle();
      expect(lastOptions()).toMatchObject({ filterModel: {} });

      type('  signs ').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await settle();
      expect(lastOptions()).toMatchObject({ searchStr: 'signs', filterModel: {} });

      await choose('Assignee', 'unassigned');
      await choose('Priority', 'high');
      expect(lastOptions()).toMatchObject({
        searchStr: 'signs',
        filterModel: { assigned_to: { value: 'unassigned' }, priority: { value: 'high' } },
        limit: 1000,
      });
      expect(mockTasksSvc.getAll).toHaveBeenCalledTimes(4);
      expect(TestBed.inject(Router).url).toBe('/?q=signs&assignee=unassigned&priority=high');
    });

    it('searches after a pause in typing, and keeps a space typed at the end', async () => {
      await runInit();
      await settle();
      const box = type('call ');
      expect(mockTasksSvc.getAll).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(mockTasksSvc.getAll).toHaveBeenCalledTimes(2));
      await settle();
      expect(lastOptions().searchStr).toBe('call');
      expect(box.value).toBe('call ');
    });

    it('says that nothing matches, and offers to clear the filters', async () => {
      await runInit();
      await settle();
      mockTasksSvc.getAll.mockResolvedValue({ rows: [], count: 0 });
      await choose('Priority', 'urgent');
      expect(page().textContent).toContain('No tasks match your filters');
      expect(page().textContent).toContain('0 tasks match your filters');
      expect(page().textContent).not.toContain('No tasks yet');

      mockTasksSvc.getAll.mockResolvedValue({ rows, count: 3 });
      [...page().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Clear filters')!.click();
      await settle();
      expect(page().textContent).toContain('Call donor');
      expect(TestBed.inject(Router).url).toBe('/');
    });
  });

  describe('a change to several tasks', () => {
    const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const bar = (): HTMLElement | null => page().querySelector('pc-task-bulk-bar');
    const tick = async (label: string): Promise<void> => {
      page().querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.click();
      await settle();
    };
    const press = async (text: string): Promise<void> => {
      [...bar()!.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!.click();
      await settle();
    };

    it('assigns the ticked tasks, says so, and reads the list again', async () => {
      await runInit();
      await settle();
      expect(bar()).toBeNull();
      await tick('Select Call donor');
      await tick('Select Print signs');
      expect(bar()?.textContent).toContain('2 selected');

      const select = bar()!.querySelector<HTMLSelectElement>('select')!;
      select.value = 'u1';
      select.dispatchEvent(new Event('change'));
      await settle();

      expect(mockTasksSvc.updateMany).toHaveBeenCalledExactlyOnceWith(['t1', 't2'], { assigned_to: 'u1' });
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Assigned 2 tasks to Amira Hassan');
      expect(mockTasksSvc.getAll).toHaveBeenCalledTimes(2);
      expect(component['isFlashed']('t1')).toBe(true);
      expect(bar()).toBeNull();
    });

    it('sets and removes the due date as a calendar date', async () => {
      await runInit();
      await settle();
      await tick('Select Print signs');
      const date = bar()!.querySelector<HTMLInputElement>('input[type=date]')!;
      date.value = '2027-03-09';
      date.dispatchEvent(new Event('change'));
      await settle();
      expect(mockTasksSvc.updateMany).toHaveBeenLastCalledWith(['t2'], {
        due_at: new Date('2027-03-09T00:00:00.000Z'),
      });

      await tick('Select Print signs');
      await press('Remove due date');
      expect(mockTasksSvc.updateMany).toHaveBeenLastCalledWith(['t2'], { due_at: null });
    });

    it('selects a whole group, and leaves out ticked tasks that are not on screen', async () => {
      await runInit();
      await settle();
      await tick('Select all tasks in Done');
      await tick('Select Print signs');
      expect(bar()?.textContent).toContain('2 selected');

      component['setTab']('unassigned');
      await settle();
      expect(bar()?.textContent).toContain('1 selected');
      mockTasksSvc.updateMany.mockResolvedValue({ updated: 1 });
      await press('Mark as done');
      expect(mockTasksSvc.updateMany).toHaveBeenCalledExactlyOnceWith(['t2'], { status: 'done' });
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Marked 1 task as done');
    });

    it('says when some of the tasks were gone', async () => {
      await runInit();
      await settle();
      await tick('Select Call donor');
      await tick('Select Print signs');
      mockTasksSvc.updateMany.mockResolvedValue({ updated: 1 });
      await press('Mark as done');
      expect(mockAlerts.showSuccess).toHaveBeenCalledWith('Marked 1 task as done. 1 had been deleted or archived.');
    });

    it('keeps the selection when the change was not saved', async () => {
      await runInit();
      await settle();
      await tick('Select Print signs');
      mockTasksSvc.updateMany.mockRejectedValue(new Error('offline'));
      await press('Mark as done');
      expect(mockAlerts.showError).toHaveBeenCalledTimes(1);
      expect(mockAlerts.showSuccess).not.toHaveBeenCalled();
      expect(bar()?.textContent).toContain('1 selected');
    });
  });

  it('shows a Viewer the tasks without a control that changes something', async () => {
    await runInit();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(writeControls(page)).toEqual(expect.arrayContaining(['New task']));

    canWrite.set(false);
    fixture.detectChanges();
    expect(page.textContent).toContain('Call donor');
    expect(writeControls(page)).toEqual([]);
    expect(page.querySelector('input[type=checkbox]:not(:disabled), textarea:not(:disabled)')).toBeNull();
  });
});
