import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { UserService } from '../../../services/user.service';
import { TeamsService } from '../../teams/services/teams-service';
import { TasksService } from '../services/tasks-service';
import { TaskAddComponent } from './task-add';

describe('TaskAddComponent leaving with an unsaved task', () => {
  let fixture: ComponentFixture<TaskAddComponent>;
  let component: TaskAddComponent;
  const tasks = { add: vi.fn(), triggerRefresh: vi.fn() };
  const dialogs = { choose: vi.fn(), confirm: vi.fn() };
  const router = { navigate: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    tasks.add.mockResolvedValue({ id: '9' });
    router.navigate.mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: TasksService, useValue: tasks },
        { provide: UserService, useValue: { getUsers: vi.fn().mockResolvedValue([]) } },
        { provide: TeamsService, useValue: { getAll: vi.fn().mockResolvedValue({ rows: [] }) } },
        { provide: AlertService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
        { provide: ConfirmDialogService, useValue: dialogs },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } },
      ],
    });
    fixture = TestBed.createComponent(TaskAddComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  function typeName(name: string): void {
    const input: HTMLInputElement = fixture.nativeElement.querySelector('#name');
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
    component['pickDue']('today');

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
    expect((fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('#name')?.value).toBe('Call donor');
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('does not ask once the task was created', async () => {
    typeName('Call donor');
    component['pickDue']('today');
    await component['submit']();

    await expect(component.canDeactivate()).resolves.toBe(true);
    expect(dialogs.choose).not.toHaveBeenCalled();
  });
});
