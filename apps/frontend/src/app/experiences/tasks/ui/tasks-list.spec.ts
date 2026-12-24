import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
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
  let mockRouter: any;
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
      getSummaryCounts: vi.fn().mockResolvedValue({ openTotal: 2, slaBreaches: 0, assignedToMe: 1, unassigned: 1 }),
      update: vi.fn().mockResolvedValue({}),
      triggerRefresh: vi.fn(),
      refreshCount: signal(0),
      import: vi.fn(),
    };
    mockRouter = { navigate: vi.fn() };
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
        { provide: Router, useValue: mockRouter },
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

  it('should load tasks, users, and summary counts on init', async () => {
    await runInit();
    expect(mockTasksSvc.getAll).toHaveBeenCalled();
    expect(mockTasksSvc.getSummaryCounts).toHaveBeenCalled();
    expect(component['tasks']()).toHaveLength(3);
    expect(component['countSentence']()).toContain('2 open tasks');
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
    expect(text).toContain('Only the first 1 of 4200 tasks');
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
