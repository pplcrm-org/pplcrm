import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { PersonsService } from '../../persons/services/persons-service';
import { TeamsService } from '../../teams/services/teams-service';
import { TasksService } from '../services/tasks-service';
import { dateKeyInDays } from '../services/task-due-date';
import { TaskAddComponent } from './task-add';

describe('TaskAddComponent leaving with an unsaved task', () => {
  let fixture: ComponentFixture<TaskAddComponent>;
  let component: TaskAddComponent;
  const tasks = { add: vi.fn(), triggerRefresh: vi.fn() };
  const dialogs = { choose: vi.fn(), confirm: vi.fn() };
  const router = { navigate: vi.fn() };
  const persons = { getAll: vi.fn(), getById: vi.fn() };
  let address: Record<string, string>;

  beforeEach(() => {
    vi.resetAllMocks();
    tasks.add.mockResolvedValue({ id: '9' });
    router.navigate.mockResolvedValue(true);
    persons.getAll.mockResolvedValue({
      rows: [{ id: '44', first_name: 'Jo', last_name: 'Park', email: '' }],
      count: 1,
    });
    persons.getById.mockResolvedValue({ id: '44', first_name: 'Jo', last_name: 'Park' });
    address = {};
    TestBed.configureTestingModule({
      providers: [
        { provide: TasksService, useValue: tasks },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        { provide: TeamsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: Router, useValue: router },
        { provide: PersonsService, useValue: persons },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: { get: (key: string) => address[key] ?? null } } },
        },
      ],
    });
    open();
  });

  function open(): void {
    fixture = TestBed.createComponent(TaskAddComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  const page = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const button = (text: string): HTMLButtonElement | undefined =>
    Array.from(page().querySelectorAll('button')).find((b) => b.textContent.includes(text));

  function typeName(name: string): void {
    const input: HTMLInputElement = fixture.nativeElement.querySelector('#task_name input');
    input.value = name;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('does not ask when nothing was entered', async () => {
    await expect(component.canDeactivate()).resolves.toBe(true);
    expect(dialogs.choose).not.toHaveBeenCalled();
  });

  it('asks after typing or picking a due date, and stays when the person keeps editing', async () => {
    dialogs.choose.mockResolvedValue(null);
    typeName('Call donor');
    button('Today')?.click();

    await expect(component.canDeactivate()).resolves.toBe(false);
    expect(dialogs.choose.mock.calls[0]?.[0].message).toContain('name and due date');
  });

  it('creates the task from the prompt without a second navigation', async () => {
    dialogs.choose.mockResolvedValue('save');
    typeName('Call donor');

    await expect(component.canDeactivate()).resolves.toBe(true);
    expect(tasks.add).toHaveBeenCalledTimes(1);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('creates one task on a double click, and keeps what was typed when the server refuses it', async () => {
    tasks.add.mockRejectedValue(new Error('The team was deleted.'));
    typeName('Call donor');
    await Promise.all([component['submit'](), component['submit']()]);

    expect(tasks.add).toHaveBeenCalledTimes(1);
    expect((fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('#task_name input')?.value).toBe(
      'Call donor',
    );
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('does not ask once the task was created', async () => {
    typeName('Call donor');
    button('Today')?.click();
    await component['submit']();

    await expect(component.canDeactivate()).resolves.toBe(true);
    expect(dialogs.choose).not.toHaveBeenCalled();
  });

  it('saves the date picked in the date field, and marks the button of the same day', async () => {
    typeName('Call donor');
    const field = page().querySelector<HTMLInputElement>('#task_due input');
    if (!field) throw new Error('no date field');
    field.value = '2031-04-05';
    field.dispatchEvent(new Event('input'));
    await component['submit']();
    expect(tasks.add).toHaveBeenCalledWith(
      expect.objectContaining({ due_at: new Date('2031-04-05T00:00:00.000Z'), person_id: null }),
    );

    field.value = dateKeyInDays(1);
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(button('Tomorrow')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('Today')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('links the task to the person found by the search', async () => {
    typeName('Call back');
    const search = page().querySelector<HTMLInputElement>('#task_person');
    if (!search) throw new Error('no person search');
    search.value = 'jo';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(button('Jo Park')).toBeDefined();
    });
    button('Jo Park')?.click();
    fixture.detectChanges();
    await component['submit']();
    expect(tasks.add).toHaveBeenCalledWith(expect.objectContaining({ person_id: '44' }));
  });

  it('starts with the person in the address, which is not a change to ask about', async () => {
    address = { person_id: '44' };
    open();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page().textContent).toContain('Jo Park');
    });
    await expect(component.canDeactivate()).resolves.toBe(true);

    button('Remove')?.click();
    dialogs.choose.mockResolvedValue(null);
    await expect(component.canDeactivate()).resolves.toBe(false);
    expect(dialogs.choose.mock.calls[0]?.[0].message).toContain('person');
  });
});
