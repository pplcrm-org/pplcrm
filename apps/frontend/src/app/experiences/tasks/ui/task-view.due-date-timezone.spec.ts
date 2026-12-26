const previousTz = process.env['TZ'];
process.env['TZ'] = 'America/Toronto';

import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { TasksService } from '@experiences/tasks/services/tasks-service';
import { TaskView } from './task-view';
import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { TeamsService } from '../../teams/services/teams-service';

afterAll(() => {
  if (previousTz === undefined) delete process.env['TZ'];
  else process.env['TZ'] = previousTz;
});

describe('TaskView due date in a time zone west of UTC (America/Toronto)', () => {
  let fixture: ComponentFixture<TaskView>;
  let tasksSvc: any;

  async function openTask(due_at: string | null): Promise<void> {
    tasksSvc = {
      getById: vi.fn().mockResolvedValue({
        id: 't1',
        name: 'Task 1',
        status: 'todo',
        priority: 'medium',
        assigned_to: 'u1',
        due_at,
        details: null,
      }),
      update: vi.fn().mockResolvedValue({}),
      triggerRefresh: vi.fn(),
      api: {
        tasks: {
          getComments: { query: vi.fn().mockResolvedValue([]) },
          getAttachments: { query: vi.fn().mockResolvedValue([]) },
          getSubtasks: { query: vi.fn().mockResolvedValue([]) },
        },
      },
    };
    await TestBed.configureTestingModule({
      imports: [TaskView],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: { getUser: vi.fn().mockReturnValue({ id: 'u1' }) } },
        {
          provide: UserService,
          useValue: {
            getUsers: vi.fn().mockResolvedValue([{ id: 'u1', first_name: 'User 1' }]),
            resolveAvatarUrl: vi.fn().mockReturnValue(null),
          },
        },
        { provide: TasksService, useValue: tasksSvc },
        { provide: TeamsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
        { provide: AlertService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: vi.fn().mockReturnValue('t1') } } } },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(TaskView);
    fixture.componentRef.setInput('id', 't1');
    fixture.detectChanges();
    await vi.waitFor(() => expect(tasksSvc.getById).toHaveBeenCalled());
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    process.env['TZ'] = 'America/Toronto';
  });

  it('the time zone pin took effect (Toronto winter offset is 300 minutes)', () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(300);
  });

  it('control: a due date with a midday time shows that calendar day', async () => {
    await openTask('2026-12-31T17:00:00.000Z');

    expect(fixture.nativeElement.textContent).toContain('Dec 31, 2026');
  });

  it('control: a task with no due date says so', async () => {
    await openTask(null);

    expect(fixture.nativeElement.textContent).toContain('No due date');
  });

  it('control: choosing a date in the picker saves exactly the chosen date-only text', async () => {
    await openTask('2026-12-31');

    (fixture.componentInstance as any).onDueDateChange({ target: { value: '2027-01-15' } });

    expect(tasksSvc.update).toHaveBeenCalledWith('t1', { due_at: '2027-01-15' });
  });

  // Regression: FLD-2 (REVIEW8.md / REVIEW10.md).
  it('shows a date-only due date (2026-12-31) as Dec 31, 2026', async () => {
    await openTask('2026-12-31');

    expect(fixture.nativeElement.textContent).toContain('Dec 31, 2026');
  });

  // Regression: FLD-2 (REVIEW8.md / REVIEW10.md).
  it('shows a UTC-midnight due date (2026-12-31T00:00:00.000Z) as Dec 31, 2026', async () => {
    await openTask('2026-12-31T00:00:00.000Z');

    expect(fixture.nativeElement.textContent).toContain('Dec 31, 2026');
  });

  const button = (text: string) =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent?.includes(text));

  // C6:CORE-1: the page had no control for this.
  it('removes the due date from the date picker, and closes the picker', async () => {
    await openTask('2026-12-31');
    button('Dec 31, 2026')?.click();
    fixture.detectChanges();
    button('Remove due date')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(tasksSvc.update).toHaveBeenCalledWith('t1', { due_at: null });
    expect(button('No due date')).toBeDefined();
  });

  it('keeps the date and the picker when the removal was not saved', async () => {
    await openTask('2026-12-31');
    tasksSvc.update.mockRejectedValue(new Error('offline'));
    button('Dec 31, 2026')?.click();
    fixture.detectChanges();
    button('Remove due date')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('calendar-date')).not.toBeNull();
    button('Close')?.click();
    fixture.detectChanges();
    expect(button('Dec 31, 2026')).toBeDefined();
  });

  it('offers no removal when there is no due date', async () => {
    await openTask(null);
    button('No due date')?.click();
    fixture.detectChanges();
    expect(button('Remove due date')).toBeUndefined();
  });
});
