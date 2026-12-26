import type { ComponentFixture } from '@angular/core/testing';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { SettingsService } from '@experiences/settings/services/settings-service';
import { pretendTimeZone } from '../../../testing/pretend-time-zone';
import { AuthService } from '../../../auth/auth-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { EmailCreateTaskDialog } from '../../emails/ui/email-create-task-dialog/email-create-task-dialog';
import { ListsService } from '../../lists/services/lists-service';
import { PersonsService } from '../../persons/services/persons-service';
import { TeamsService } from '../../teams/services/teams-service';
import { TeamFormComponent } from '../../teams/ui/team-form';
import { TeamViewComponent } from '../../teams/ui/team-view';
import { TasksService } from '../services/tasks-service';
import { TaskAddComponent } from './task-add';
import { NewTaskDialog } from './new-task-dialog';
import { TaskView } from './task-view';
import { TasksBoard } from './tasks-board';
import { TasksList } from './tasks-list';
import { NO_ADDRESS_PARAMS } from '@frontend/testing/no-address-params';

/** Midnight UTC, as the date picker's value is stored. tRPC delivers it as a Date, not as text. */
const stored = (dateKey: string): Date => new Date(`${dateKey}T00:00:00.000Z`);

/** Each moment is chosen so the UTC date is NOT the user's local date. */
const CASES = [
  { timeZone: 'America/Vancouver', moment: '2025-03-12T04:00:00.000Z' }, // 21:00 on March 11
  { timeZone: 'Asia/Tokyo', moment: '2025-03-10T23:00:00.000Z' }, // 08:00 on March 11
];

describe.each(CASES)('task due dates on a March 11 in $timeZone', ({ timeZone, moment }) => {
  let tasksSvc: any;
  let alerts: any;

  beforeEach(() => {
    pretendTimeZone(timeZone);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(moment) });

    tasksSvc = {
      getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }),
      getById: vi.fn(),
      getSummaryCounts: vi
        .fn()
        .mockResolvedValue({ openTotal: 0, overdue: 0, slaBreaches: 0, assignedToMe: 0, unassigned: 0 }),
      add: vi.fn().mockResolvedValue({ id: 'new' }),
      update: vi.fn().mockResolvedValue({}),
      triggerRefresh: vi.fn(),
      refreshCount: signal(0),
      api: {
        tasks: {
          getComments: { query: vi.fn().mockResolvedValue([]) },
          getAttachments: { query: vi.fn().mockResolvedValue([]) },
          getSubtasks: { query: vi.fn().mockResolvedValue([]) },
        },
      },
    };
    alerts = { showError: vi.fn(), showSuccess: vi.fn() };
    const paramMap = { get: (): string => 'x1' };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TasksService, useValue: tasksSvc },
        { provide: AlertService, useValue: alerts },
        { provide: AuthService, useValue: { getUser: vi.fn().mockReturnValue({ id: 'u1' }) } },
        {
          provide: UserService,
          useValue: { getUsers: vi.fn().mockResolvedValue([]), resolveAvatarUrl: vi.fn().mockReturnValue(null) },
        },
        {
          provide: SettingsService,
          useValue: {
            snapshotSignal: signal({}),
            loadOptional: vi.fn().mockResolvedValue(undefined),
            getValue: vi.fn((_k: string, fallback: unknown) => fallback),
          },
        },
        {
          provide: TeamsService,
          useValue: {
            getAll: vi.fn().mockResolvedValue({ rows: [] }),
            getById: vi.fn().mockResolvedValue({ id: 'x1', name: 'Team', volunteers: [], lists: [] }),
          },
        },
        { provide: PersonsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
        { provide: ListsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [], count: 0 }) } },
        { provide: ConfirmDialogService, useValue: { confirm: vi.fn() } },
        { provide: ActivityService, useValue: { getActivities: vi.fn().mockResolvedValue({ rows: [] }) } },
        {
          provide: ActivatedRoute,
          useValue: {
            ...NO_ADDRESS_PARAMS,
            queryParamMap: of(convertToParamMap({})),
            snapshot: { data: { mode: 'edit' }, pathFromRoot: [], paramMap, queryParamMap: { get: () => null } },
          },
        },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function render<T>(component: Type<T>, inputs: Record<string, unknown> = {}): Promise<ComponentFixture<T>> {
    const fixture = TestBed.createComponent(component);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const textOf = (fixture: ComponentFixture<unknown>): string =>
    String((fixture.nativeElement as HTMLElement).textContent).replace(/\s+/g, ' ');

  const expectText = (fixture: ComponentFixture<unknown>, text: string): Promise<void> =>
    vi.waitFor(() => {
      fixture.detectChanges();
      expect(textOf(fixture)).toContain(text);
    });

  const task = (id: string, due_at: unknown, status = 'todo'): Record<string, unknown> => ({
    id,
    name: `Task ${id}`,
    status,
    due_at,
  });

  it('the pretended zone and clock took effect', () => {
    expect(new Date().getDate()).toBe(11);
    expect(new Date().toISOString().slice(0, 10)).not.toBe('2025-03-11');
  });

  it('the list groups each task by calendar date against the local today', async () => {
    tasksSvc.getAll.mockResolvedValue({
      rows: [
        task('late', stored('2025-03-10')),
        task('now', stored('2025-03-11')),
        task('next', stored('2025-03-12')),
        task('undated', null),
      ],
      count: 4,
    });
    const fixture = await render(TasksList);
    const groups = fixture.componentInstance['groups']().map((g) => [g.key, g.rows.map((r) => r.id)]);
    expect(groups).toEqual([
      ['overdue', ['late']],
      ['today', ['now']],
      ['upcoming', ['next']],
      ['none', ['undated']],
    ]);
  });

  it('the list groups correctly when the due date arrives as text', async () => {
    tasksSvc.getAll.mockResolvedValue({ rows: [task('now', '2025-03-11T00:00:00.000Z')], count: 1 });
    const fixture = await render(TasksList);
    expect(fixture.componentInstance['groups']().map((g) => g.key)).toEqual(['today']);
  });

  it('the list puts completed tasks under Done, never under Overdue', async () => {
    tasksSvc.getAll.mockResolvedValue({
      rows: [task('finished', stored('2025-03-01'), 'done'), task('late', stored('2025-03-01'))],
      count: 2,
    });
    const fixture = await render(TasksList);
    const groups = fixture.componentInstance['groups']().map((g) => [g.key, g.rows.map((r) => r.id)]);
    expect(groups).toEqual([
      ['overdue', ['late']],
      ['done', ['finished']],
    ]);
  });

  it.each([
    ['2025-03-08', 'Due 3d ago'],
    ['2025-03-10', 'Due yesterday'],
    ['2025-03-11', 'Due today'],
    ['2025-03-12', 'Due tomorrow'],
    ['2025-03-13', 'Due Thursday'],
    ['2025-03-31', 'Due Mar 31'],
  ])('the list labels a task due %s as "%s"', async (dateKey, label) => {
    tasksSvc.getAll.mockResolvedValue({ rows: [task('t', stored(dateKey))], count: 1 });
    const fixture = await render(TasksList);
    const labels = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('span.tabular-nums'))
      .map((span) => String(span.textContent).trim())
      .filter((text) => text.startsWith('Due '));
    // Twice in the page: under the task's name on a phone, in its own column on a wider screen.
    expect(labels).toEqual([label, label]);
  });

  it.each([
    ['2025-03-09', 'Due 2d ago'],
    ['2025-03-12', 'Due tomorrow'],
    ['2025-03-31', 'Due Mar 31'],
  ])('the board labels a task due %s as "%s", as the list does', async (dateKey, label) => {
    tasksSvc.getAll.mockResolvedValue({ rows: [task('t', stored(dateKey))], count: 1 });
    expect(textOf(await render(TasksBoard))).toContain(label);
  });

  it.each([
    ['Today', '2025-03-11'],
    ['Tomorrow', '2025-03-12'],
    ['Next week', '2025-03-18'],
  ] as const)('the New task "%s" choice saves midnight UTC on %s', async (pick, dateKey) => {
    const fixture = await render(TaskAddComponent);
    const component = fixture.componentInstance;
    component['payload'].update((p) => ({ ...p, name: 'Call donor' }));
    const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    buttons.find((button) => button.textContent.trim() === pick)?.click();
    await component['submit'](() => undefined);
    expect(tasksSvc.add).toHaveBeenCalledWith(expect.objectContaining({ due_at: stored(dateKey) }));
  });

  it('the detail page shows the stored calendar date, and opens its picker on it', async () => {
    tasksSvc.getById.mockResolvedValue(task('x1', stored('2025-03-09')));
    const fixture = await render(TaskView, { id: 'x1' });
    await expectText(fixture, 'Mar 9');
    expect(fixture.componentInstance['dateOnly'](stored('2025-03-09'))).toBe('2025-03-09');
  });

  it('the team page shows the stored calendar date', async () => {
    tasksSvc.getAll.mockResolvedValue({ rows: [task('t', stored('2025-03-09'))], count: 1 });
    const fixture = await render(TeamViewComponent, { id: 'x1' });
    fixture.componentInstance['tabs'].open('tasks');
    await expectText(fixture, 'Mar 9');
  });

  it('the team edit form shows the stored calendar date', async () => {
    tasksSvc.getAll.mockResolvedValue({ rows: [task('t', stored('2025-03-09'))], count: 1 });
    await expectText(await render(TeamFormComponent, { id: 'x1' }), 'Mar 9');
  });

  it('creating a task from an email saves the picked date and repeats it in the message', async () => {
    const fixture = await render(EmailCreateTaskDialog, { email: { id: 'e1', subject: 'Signs' } });
    fixture.componentInstance.open();
    const dialog = fixture.debugElement.query(By.directive(NewTaskDialog)).componentInstance as NewTaskDialog;
    dialog['draft'].payload.update((p) => ({ ...p, name: 'Print signs', due_at: '2025-03-09' }));
    await dialog['save']();
    expect(tasksSvc.add).toHaveBeenCalledWith(expect.objectContaining({ due_at: stored('2025-03-09') }));
    expect(alerts.showSuccess).toHaveBeenCalledWith(expect.stringContaining('due 2d ago.'));
  });
});
